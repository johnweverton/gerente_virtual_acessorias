/**
 * Comandos da rodada assistida (Story 2.6): `cobrar`, `fila`, `enviar`, `conferir`.
 * Carregado por import dinâmico em `index.ts`. Todos os comandos que alteram dados usam a trava
 * da pasta de dados. O modo automático não existe no Épico 2 (AC 6).
 */
import { readFile, stat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ZappyChannel, type ZappyFetch } from '#src/messaging/zappy-channel.js';
import type { Mask } from '#src/privacy/index.js';
import {
  FilaError,
  abrirDiscordancias,
  aprovar,
  avisarLideres,
  cobrar,
  conferir,
  criarDevolutivas,
  decidirDiscordancias,
  descartar,
  listarDiscordancias,
  listarRespostasSemEfeito,
  renderAvisos,
  renderDiscordancias,
  editar,
  enviarAprovadas,
  listarFila,
  renderConferencia,
  renderEnvio,
  renderFila,
  type PreClassificar,
} from '#src/rodada/index.js';
import { lerFixtures } from './fixtures.js';
import { exigirHoje, type Regras } from '#src/rules/index.js';
import { CadastroTimeError, FileStore, comTrava, lerCadastroTime, type ChaveValorRepository } from '#src/store/index.js';
import { ArgumentoError } from './erros.js';

export const COMANDOS_RODADA = new Set(['cobrar', 'fila', 'enviar', 'conferir', 'discordancia']);

export interface ContextoRodada {
  cwd: string;
  env: Readonly<Record<string, string | undefined>>;
  fetch: ZappyFetch;
  agora: () => Date;
  runId: string;
  mask: Mask;
  hoje: string;
  carregarRegras: (caminho: string) => Promise<Regras>;
  regrasPadrao: string;
  /** Monta o pré-classificador LLM (só quando `--classificador llm`). */
  preClassificadorLlm: (regras: Regras, cache?: ChaveValorRepository) => Promise<PreClassificar | undefined>;
}

const DATA = /^\d{4}-\d{2}-\d{2}$/u;

function dataExiste(valor: string): boolean {
  try {
    exigirHoje(valor);
    return true;
  } catch {
    return false;
  }
}

function opcoes(argv: readonly string[]) {
  try {
    return parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        fotos: { type: 'string' },
        dados: { type: 'string' },
        data: { type: 'string' },
        regras: { type: 'string' },
        classificador: { type: 'string' },
        modo: { type: 'string' },
        usuario: { type: 'string' },
        todas: { type: 'boolean' },
        mensagem: { type: 'string' },
        motivo: { type: 'string' },
        ate: { type: 'string' },
        texto: { type: 'string' },
        confirmar: { type: 'boolean' },
        liberar: { type: 'string', multiple: true },
      },
    });
  } catch (erro) {
    throw new ArgumentoError(erro instanceof Error ? erro.message : String(erro));
  }
}

type Valores = ReturnType<typeof opcoes>['values'];

function permitir(comando: string, v: Valores, permitidas: readonly (keyof Valores)[]): void {
  const extras = (Object.keys(v) as (keyof Valores)[]).filter((k) => v[k] !== undefined && !permitidas.includes(k));
  if (extras.length > 0) throw new ArgumentoError(`"${comando}" não aceita: ${extras.map((k) => `--${k}`).join(', ')}.`);
}

async function pastaExistente(cwd: string, valor: string | undefined, nome: string): Promise<string> {
  if (valor === undefined || valor.trim() === '') throw new ArgumentoError(`--${nome} é obrigatório.`);
  const pasta = resolve(cwd, valor);
  try {
    if (!(await stat(pasta)).isDirectory()) throw new Error('não é pasta');
  } catch {
    throw new ArgumentoError(`Pasta não encontrada (--${nome}): ${pasta}.`);
  }
  return pasta;
}

function dataDaFoto(fotos: string, informada: string | undefined, hoje: string): string {
  if (informada !== undefined) {
    if (!DATA.test(informada)) throw new ArgumentoError(`--data inválida: ${informada} (use YYYY-MM-DD).`);
    return informada;
  }
  const nome = basename(fotos);
  return DATA.test(nome) ? nome : hoje;
}

async function cadastroObrigatorio(dados: string) {
  const cadastro = await lerCadastroTime(dados);
  if (cadastro === null) throw new CadastroTimeError(`cadastro-time.json não encontrado em ${dados}: copie cadastro-time.example.json e preencha com o time.`);
  return cadastro;
}

export async function executarRodada(comando: string, argv: readonly string[], ctx: ContextoRodada): Promise<{ texto: string; codigo: number }> {
  const { values: v, positionals } = opcoes(argv);
  const usuario = (v.usuario ?? ctx.env.GERENTE_USUARIO ?? '').trim() || 'gestor';
  const autor = () => ({ usuario, em: ctx.agora().toISOString() });

  try {
    if (comando === 'cobrar') {
      permitir(comando, v, ['fotos', 'dados', 'data', 'regras', 'classificador', 'modo', 'usuario']);
      if (positionals.length > 0) throw new ArgumentoError(`Argumentos inesperados: ${positionals.join(' ')}.`);
      const modo = v.modo ?? 'assistido';
      if (modo === 'automatico') {
        throw new ArgumentoError('O modo automático não está disponível: o Épico 2 exige 2 semanas de rodada assistida (aprovação na fila) antes de ligá-lo.');
      }
      if (modo !== 'assistido') throw new ArgumentoError(`--modo deve ser "assistido" (recebido: ${modo}).`);
      const classificador = v.classificador ?? 'heuristica';
      if (classificador !== 'heuristica' && classificador !== 'llm') throw new ArgumentoError(`--classificador deve ser "heuristica" ou "llm".`);
      const fotos = await pastaExistente(ctx.cwd, v.fotos, 'fotos');
      const dados = await pastaExistente(ctx.cwd, v.dados, 'dados');
      const regras = await ctx.carregarRegras(resolve(ctx.cwd, v.regras ?? ctx.regrasPadrao));
      const hoje = dataDaFoto(fotos, v.data, ctx.hoje);
      return await comTrava(dados, async () => {
        const store = await FileStore.abrir(dados, ctx.mask);
        // Cache de classificação no kv do Store (Story 2.4 AC 4): só reclassifica o que mudou.
        const pre = classificador === 'llm' ? await ctx.preClassificadorLlm(regras, store.kv) : undefined;
        const r = await cobrar({
          fotos,
          store,
          cadastro: await cadastroObrigatorio(dados),
          regras,
          hoje,
          runId: ctx.runId,
          agora: ctx.agora,
          usuario,
          mask: ctx.mask,
          ...(pre === undefined ? {} : { preClassificar: pre }),
        });
        const l = [
          `Cobrança da manhã — ${hoje} (run_id ${ctx.runId}) — modo assistido: nada foi enviado`,
          `Mensagens novas na fila (rascunho): ${r.criadas.length}${r.jaExistentes > 0 ? ` (já existiam: ${r.jaExistentes})` : ''}`,
          ...r.criadas.map((c) => `  ${c.id} → ${c.nome} (${c.itens} ${c.itens === 1 ? 'item' : 'itens'})`),
        ];
        if (r.semEnvio.length > 0) {
          l.push(`Fora do envio pelo cadastro: ${r.semEnvio.length}`, ...r.semEnvio.map((s) => `  ${s.nome}: ${s.motivo === 'sem_whatsapp' ? 'sem WhatsApp' : 'modo sombra'}`));
        }
        if (r.classificacao !== undefined) l.push(`Classificação: ${Object.entries(r.classificacao).map(([k, x]) => `${k}=${x}`).join(', ')}`);
        l.push('Próximo passo: "gerente-virtual fila listar --dados <pasta>".');
        return { texto: `${l.join('\n')}\n`, codigo: 0 };
      });
    }

    if (comando === 'fila') {
      permitir(comando, v, ['dados', 'todas', 'texto', 'usuario']);
      const [acao, ...ids] = positionals;
      const dados = await pastaExistente(ctx.cwd, v.dados, 'dados');
      const store = await FileStore.abrir(dados, ctx.mask);
      if (acao === 'listar') {
        if (ids.length > 0) throw new ArgumentoError('"fila listar" não recebe IDs.');
        return { texto: renderFila(await listarFila(store, v.todas === true), new Map()), codigo: 0 };
      }
      if (acao === 'ver') {
        if (ids.length !== 1 || ids[0] === undefined) throw new ArgumentoError('Use "fila ver <id>".');
        const m = await store.outbox.obter(ids[0]);
        if (m === undefined) throw new FilaError(`Mensagem ${ids[0]} não encontrada na fila.`);
        return { texto: `${m.id} · ${m.status} · ${m.template ?? 'cobranca'} · para ${m.destinatario}\n\n${m.corpo}\n`, codigo: 0 };
      }
      return await comTrava(dados, async () => {
        if (acao === 'aprovar') {
          if (v.todas === true && ids.length > 0) throw new ArgumentoError('Use IDs ou --todas, não os dois.');
          if (v.todas !== true && ids.length === 0) throw new ArgumentoError('Informe os IDs a aprovar ou use --todas.');
          const aprovadas = await aprovar(store, v.todas === true ? 'todas' : ids, autor());
          return { texto: `Aprovadas: ${aprovadas.length}\n${aprovadas.map((m) => `  ${m.id}`).join('\n')}${aprovadas.length > 0 ? '\n' : ''}`, codigo: 0 };
        }
        if (acao === 'descartar') {
          if (ids.length !== 1 || ids[0] === undefined) throw new ArgumentoError('Use "fila descartar <id>".');
          const m = await descartar(store, ids[0], autor());
          return { texto: `Descartada: ${m.id}\n`, codigo: 0 };
        }
        if (acao === 'editar') {
          if (ids.length !== 1 || ids[0] === undefined || v.texto === undefined) throw new ArgumentoError('Use "fila editar <id> --texto <arquivo>".');
          const texto = await readFile(resolve(ctx.cwd, v.texto), 'utf8').catch(() => {
            throw new ArgumentoError(`Arquivo de texto não encontrado: ${v.texto ?? ''}.`);
          });
          const m = await editar(store, ids[0], texto, autor(), ctx.mask);
          return { texto: `Editada: ${m.id}\n\n${m.corpo}\n`, codigo: 0 };
        }
        throw new ArgumentoError('Use "fila listar|ver <id>|aprovar <id...>|aprovar --todas|editar <id> --texto <arquivo>|descartar <id>".');
      });
    }

    if (comando === 'discordancia') {
      permitir(comando, v, ['dados', 'fotos', 'mensagem', 'motivo', 'ate', 'usuario']);
      const [acao, ...itens] = positionals;
      const dados = await pastaExistente(ctx.cwd, v.dados, 'dados');
      if (acao === 'listar') {
        if (itens.length > 0 || [v.mensagem, v.motivo, v.ate, v.fotos].some((o) => o !== undefined)) {
          throw new ArgumentoError('"discordancia listar" só recebe --dados.');
        }
        const store = await FileStore.abrir(dados, ctx.mask);
        return { texto: renderDiscordancias(await listarDiscordancias(store), await listarRespostasSemEfeito(store)), codigo: 0 };
      }
      const contexto = async (fotos: string, store: FileStore) => ({
        store,
        cadastro: await cadastroObrigatorio(dados),
        fotos: await lerFixtures(await pastaExistente(ctx.cwd, fotos, 'fotos'), ctx.mask),
        hoje: ctx.hoje,
        runId: ctx.runId,
        agora: ctx.agora,
        usuario,
        mask: ctx.mask,
      });
      if (acao === 'avisar') {
        if (itens.length > 0 || [v.mensagem, v.motivo, v.ate].some((o) => o !== undefined)) {
          throw new ArgumentoError('"discordancia avisar" só recebe --fotos e --dados.');
        }
        const fotos = v.fotos;
        if (fotos === undefined) throw new ArgumentoError('--fotos é obrigatório em "discordancia avisar".');
        return await comTrava(dados, async () => {
          const store = await FileStore.abrir(dados, ctx.mask);
          const r = await avisarLideres(await contexto(fotos, store), await listarDiscordancias(store));
          return { texto: renderAvisos(r), codigo: 0 };
        });
      }
      if (acao === 'abrir') {
        const { mensagem, motivo: texto } = v;
        if (itens.length === 0 || mensagem === undefined || texto === undefined || v.ate !== undefined || v.fotos !== undefined) {
          throw new ArgumentoError('Use "discordancia abrir <tipo:id...> --mensagem <id> --motivo <texto> --dados <pasta>".');
        }
        return await comTrava(dados, async () => {
          const abertos = await abrirDiscordancias({ store: await FileStore.abrir(dados, ctx.mask), mensagemId: mensagem, itens, motivo: texto, usuario, agora: ctx.agora });
          return { texto: `Itens suspensos até a decisão: ${abertos.length}\n${abertos.map((i) => `  ${i}`).join('\n')}\n`, codigo: 0 };
        });
      }
      if (acao !== 'aceitar' && acao !== 'recusar') {
        throw new ArgumentoError('Use "discordancia listar|avisar|abrir|aceitar|recusar".');
      }
      if (itens.length === 0 && v.mensagem === undefined) throw new ArgumentoError('Informe os itens (tipo:id) ou --mensagem <id>.');
      if (v.motivo === undefined || v.motivo.trim() === '') throw new ArgumentoError('--motivo é obrigatório.');
      if (v.ate !== undefined) {
        if (acao !== 'aceitar') throw new ArgumentoError('--ate só vale para "discordancia aceitar".');
        if (!dataExiste(v.ate) || v.ate < ctx.hoje) throw new ArgumentoError('--ate deve ser uma data YYYY-MM-DD válida, a partir de hoje.');
      }
      const motivo = v.motivo;
      return await comTrava(dados, async () => {
        const store = await FileStore.abrir(dados, ctx.mask);
        // A foto é lida antes de decidir: se ela falhar, nada muda.
        const aviso = v.fotos === undefined ? undefined : await contexto(v.fotos, store);
        const antes = await listarDiscordancias(store);
        const decididos = await decidirDiscordancias({
          store,
          veredito: acao,
          itens,
          ...(v.mensagem === undefined ? {} : { mensagemId: v.mensagem }),
          motivo,
          ate: v.ate ?? null,
          usuario,
          agora: ctx.agora,
        });
        const efeito = acao === 'aceitar' ? `aceitas (sem cobrança ${v.ate === undefined ? 'até ser reaberta' : `até ${v.ate}`})` : 'recusadas (voltam à cobrança)';
        const devolutiva =
          aviso === undefined
            ? 'Sem --fotos: nenhuma devolutiva foi gerada.\n'
            : renderAvisos(
                await criarDevolutivas(aviso, antes.filter((d) => decididos.includes(d.item)), { veredito: acao, motivo, ate: v.ate ?? null }),
              );
        return { texto: `Discordâncias ${efeito}: ${decididos.length}\n${decididos.map((i) => `  ${i}`).join('\n')}\n${devolutiva}`, codigo: 0 };
      });
    }

    if (comando === 'enviar') {
      permitir(comando, v, ['dados', 'confirmar', 'usuario', 'liberar']);
      if (positionals.length > 0) throw new ArgumentoError(`Argumentos inesperados: ${positionals.join(' ')}.`);
      const dados = await pastaExistente(ctx.cwd, v.dados, 'dados');
      const confirmar = v.confirmar === true;
      return await comTrava(dados, async () => {
        const store = await FileStore.abrir(dados, ctx.mask);
        const cadastro = await cadastroObrigatorio(dados);
        const canal = confirmar
          ? ZappyChannel.doAmbiente(ctx.env, ctx.fetch)
          : { send: () => Promise.reject(new Error('prévia não envia')) };
        const r = await enviarAprovadas({ store, canal, cadastro, hoje: ctx.hoje, agora: ctx.agora, usuario, confirmar, liberar: v.liberar ?? [] });
        return { texto: renderEnvio(r), codigo: r.falhas.length > 0 ? 4 : 0 };
      });
    }

    if (comando === 'conferir') {
      permitir(comando, v, ['fotos', 'dados', 'data', 'regras', 'usuario']);
      if (positionals.length > 0) throw new ArgumentoError(`Argumentos inesperados: ${positionals.join(' ')}.`);
      const fotos = await pastaExistente(ctx.cwd, v.fotos, 'fotos');
      const dados = await pastaExistente(ctx.cwd, v.dados, 'dados');
      const regras = await ctx.carregarRegras(resolve(ctx.cwd, v.regras ?? ctx.regrasPadrao));
      const hoje = dataDaFoto(fotos, v.data, ctx.hoje);
      return await comTrava(dados, async () => {
        const store = await FileStore.abrir(dados, ctx.mask);
        const r = await conferir({
          fotos,
          store,
          cadastro: await cadastroObrigatorio(dados),
          regras,
          hoje,
          runId: ctx.runId,
          agora: ctx.agora,
          usuario,
          mask: ctx.mask,
        });
        return { texto: renderConferencia(r), codigo: 0 };
      });
    }
  } catch (erro) {
    if (erro instanceof FilaError) throw new ArgumentoError(erro.message);
    throw erro;
  }
  throw new ArgumentoError(`Comando desconhecido: ${comando}.`);
}
