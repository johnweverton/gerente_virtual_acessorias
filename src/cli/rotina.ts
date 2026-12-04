/** Subcomandos `rotina` e `painel` (Story 3.1). Carregado por import dinâmico em `index.ts`. */
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { criarServidor } from '#src/painel/servidor.js';
import { ETAPAS, definirLigada, executarEtapa, horarios, lerRotina, passoDoAgendador, type ContextoRotina, type Etapa, type ResultadoRotina } from '#src/rotina/index.js';
import { ArgumentoError } from './erros.js';

export interface ContextoCliRotina extends Omit<ContextoRotina, 'dados' | 'runId'> {
  cwd: string;
  novoRunId: () => string;
  avisar: (texto: string) => void;
}

const USO = 'Use "rotina status|ligar|desligar|executar <manha|meio_dia|respostas>" ou "painel", com --dados <pasta>.';

function ler(argv: readonly string[]) {
  try {
    return parseArgs({ args: [...argv], allowPositionals: true, strict: true, options: { dados: { type: 'string' }, porta: { type: 'string' } } });
  } catch (erro) {
    throw new ArgumentoError(erro instanceof Error ? erro.message : String(erro));
  }
}

export async function executarRotinaCli(
  comando: 'rotina' | 'painel',
  argv: readonly string[],
  ctx: ContextoCliRotina,
): Promise<{ texto: string; codigo: number }> {
  const { values: v, positionals } = ler(argv);
  if (v.dados === undefined || v.dados.trim() === '') throw new ArgumentoError('--dados é obrigatório.');
  const dados = resolve(ctx.cwd, v.dados);
  if (!(await stat(dados).then((s) => s.isDirectory(), () => false))) throw new ArgumentoError(`Pasta de dados não encontrada: ${dados}.`);
  const rodar = (etapa: Etapa) => executarEtapa(etapa, { ...ctx, dados, runId: ctx.novoRunId() });

  if (comando === 'painel') {
    if (positionals.length > 0) throw new ArgumentoError(USO);
    const porta = Number(v.porta ?? 4321);
    if (!Number.isInteger(porta) || porta < 1 || porta > 65535) throw new ArgumentoError('--porta inválida.');
    await iniciarPainel(ctx, dados, porta, rodar);
    return { texto: `Painel em http://127.0.0.1:${porta} (a rotina roda enquanto esta janela estiver aberta; Ctrl+C encerra).\n`, codigo: 0 };
  }

  const [acao, etapa, ...resto] = positionals;
  if (resto.length > 0 || v.porta !== undefined || (acao !== 'executar' && etapa !== undefined)) throw new ArgumentoError(USO);
  if (acao === 'status' || acao === 'ligar' || acao === 'desligar') {
    const c = acao === 'status' ? await lerRotina(dados) : await definirLigada(dados, acao === 'ligar');
    const agenda = horarios(c).map((h) => `  ${h.hora} ${h.etapa}`).join('\n');
    return {
      texto: `Rotina automática: ${c.ligada ? 'LIGADA (envia sem aprovação)' : 'desligada'}\nLimite diário: ${c.max_mensagens_dia} mensagens\nDias úteis:\n${agenda}\n`,
      codigo: 0,
    };
  }
  const alvo = ETAPAS.find((e) => e === etapa);
  if (acao !== 'executar' || alvo === undefined) throw new ArgumentoError(USO);
  const r = await rodar(alvo);
  return { texto: `Rotina ${r.etapa}: ${r.status} — ${r.detalhe}\n`, codigo: r.status === 'falhou' ? 4 : 0 };
}

/* v8 ignore start -- processo de longa duração: servidor e relógio são testados separadamente */
async function iniciarPainel(
  ctx: ContextoCliRotina,
  dados: string,
  porta: number,
  rodar: (etapa: Etapa) => Promise<ResultadoRotina>,
): Promise<void> {
  const servidor = criarServidor({ dados, regras: ctx.regras, agora: ctx.agora, mask: ctx.mask });
  await new Promise<void>((ok, falha) => {
    servidor.once('error', falha);
    servidor.listen(porta, '127.0.0.1', ok);
  });
  let ocupado = false;
  const passo = async () => {
    if (ocupado) return;
    ocupado = true;
    try {
      await passoDoAgendador(dados, ctx.agora(), async (etapa) => {
        const r = await rodar(etapa);
        ctx.avisar(`rotina ${r.etapa}: ${r.status} — ${r.detalhe}\n`);
      });
    } catch (erro) {
      ctx.avisar(`rotina: erro: ${ctx.mask(erro instanceof Error ? erro.message : String(erro))}\n`);
    } finally {
      ocupado = false;
    }
  };
  setInterval(() => void passo(), 30_000);
  void passo();
}
/* v8 ignore stop */
