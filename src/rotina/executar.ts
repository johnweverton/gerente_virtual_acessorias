/**
 * Etapas da rotina automática (Story 3.1): coleta, gera e envia **sem aprovação manual**.
 * Travas de segurança:
 * - desligada (padrão), fim de semana ou feriado: não faz nada;
 * - coleta incompleta: não cobra;
 * - só aprova o que a própria etapa gerou, até `max_mensagens_dia`;
 * - não manda segunda cobrança no mesmo dia para a mesma pessoa;
 * - a chave liga/desliga é relida imediatamente antes do envio;
 * - a decisão sobre discordância continua sendo humana.
 */
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { executarColeta } from '#src/cli/coletar.js';
import { lerFixtures } from '#src/cli/fixtures.js';
import type { FetchCli } from '#src/cli/index.js';
import { ZappyChannel } from '#src/messaging/zappy-channel.js';
import type { Mask } from '#src/privacy/index.js';
import { processarRespostas } from '#src/respostas/index.js';
import { aprovar, avisarLideres, cobrar, conferir, descartar, enviarAprovadas, listarDiscordancias, type PreClassificar } from '#src/rodada/index.js';
import type { Regras } from '#src/rules/index.js';
import { CadastroTimeError, FileStore, comTrava, lerCadastroTime, type ChaveValorRepository } from '#src/store/index.js';
import { diaDeRotina, relogioSaoPaulo, type Etapa } from './agenda.js';
import { lerRotina, type ConfigRotina } from './config.js';

export const USUARIO_ROTINA = 'rotina-automatica';

export interface ContextoRotina {
  dados: string;
  env: Readonly<Record<string, string | undefined>>;
  fetch: FetchCli;
  agora: () => Date;
  runId: string;
  mask: Mask;
  regras: Regras;
  preClassificador?: (cache: ChaveValorRepository) => Promise<PreClassificar | undefined>;
  /** Injetável nos testes; padrão: coleta real da Acessórias. */
  coletar?: (pasta: string, dia: string, semPassos: boolean) => Promise<'ok' | 'parcial' | 'falhou'>;
}

export interface ResultadoRotina {
  etapa: Etapa;
  status: 'ok' | 'falhou' | 'ignorada';
  detalhe: string;
  enviadas: number;
  falhas: number;
  retidas: number;
}

export const pastaColetas = (dados: string, etapa: Etapa = 'manha') => join(dados, etapa === 'meio_dia' ? 'coletas-meio-dia' : 'coletas');

/** Foto mais recente com os arquivos obrigatórios (uma coleta interrompida não serve). */
export async function ultimaFoto(dados: string): Promise<string | null> {
  const raiz = pastaColetas(dados);
  const nomes = await readdir(raiz).catch(() => [] as string[]);
  for (const nome of nomes.filter((n) => /^\d{4}-\d{2}-\d{2}$/u.test(n)).sort().reverse()) {
    const arquivos = await readdir(join(raiz, nome)).catch(() => [] as string[]);
    if (['users.json', 'requests.json', 'processes.json'].every((f) => arquivos.includes(f))) return join(raiz, nome);
  }
  return null;
}

async function cadastroDe(dados: string) {
  const cadastro = await lerCadastroTime(dados);
  if (cadastro === null) throw new CadastroTimeError(`cadastro-time.json não encontrado em ${dados}.`);
  return cadastro;
}

const diaDe = (iso: string) => relogioSaoPaulo(new Date(iso)).dia;

interface Envio {
  enviadas: number;
  falhas: number;
  retidas: number;
}

const NADA: Envio = { enviadas: 0, falhas: 0, retidas: 0 };

/** Aprova as mensagens geradas pela etapa (até o limite diário) e envia. */
async function aprovarEEnviar(c: ContextoRotina, store: FileStore, dia: string, ids: readonly string[]): Promise<Envio> {
  const config: ConfigRotina = await lerRotina(c.dados);
  if (!config.ligada) return { ...NADA, retidas: ids.length };
  const todas = await store.outbox.listar();
  const jaSairam = todas.filter((m) => m.enviada_em !== null && diaDe(m.enviada_em) === dia).length;
  const jaAprovadas = todas.filter((m) => m.status === 'aprovada' && m.gerada_em === dia).length;
  const liberadas = ids.slice(0, Math.max(0, config.max_mensagens_dia - jaSairam - jaAprovadas));
  if (liberadas.length > 0) await aprovar(store, liberadas, { usuario: USUARIO_ROTINA, em: c.agora().toISOString() });
  const r = await enviarAprovadas({
    store,
    canal: ZappyChannel.doAmbiente(c.env, c.fetch),
    cadastro: await cadastroDe(c.dados),
    hoje: dia,
    agora: c.agora,
    usuario: USUARIO_ROTINA,
    confirmar: true,
  });
  return { enviadas: r.enviadas.length, falhas: r.falhas.length + r.pendentes.length, retidas: ids.length - liberadas.length };
}

async function coletarFoto(c: ContextoRotina, pasta: string, dia: string, semPassos: boolean): Promise<'ok' | 'parcial' | 'falhou'> {
  if (c.coletar !== undefined) return c.coletar(pasta, dia, semPassos);
  const { resultado } = await executarColeta(
    { pasta, data: dia, completo: false, semPassos, encerrados: c.regras.status_encerrados, formato: 'texto' },
    { env: c.env, fetch: c.fetch, agora: c.agora, runId: c.runId, mask: c.mask },
  );
  return resultado.status;
}

async function etapaManha(c: ContextoRotina, dia: string): Promise<Envio> {
  const raiz = pastaColetas(c.dados);
  const status = await coletarFoto(c, raiz, dia, false);
  if (status !== 'ok') throw new Error(`coleta da Acessórias ${status}: nada foi cobrado.`);
  return comTrava(c.dados, async () => {
    const store = await FileStore.abrir(c.dados, c.mask);
    const pre = c.preClassificador === undefined ? undefined : await c.preClassificador(store.kv);
    const r = await cobrar({
      fotos: join(raiz, dia),
      store,
      cadastro: await cadastroDe(c.dados),
      regras: c.regras,
      hoje: dia,
      runId: c.runId,
      agora: c.agora,
      usuario: USUARIO_ROTINA,
      mask: c.mask,
      ...(pre === undefined ? {} : { preClassificar: pre }),
    });
    const cobrados = new Set(
      (await store.outbox.listar())
        .filter((m) => m.template === null && m.enviada_em !== null && diaDe(m.enviada_em) === dia)
        .map((m) => m.destinatario),
    );
    const novas: string[] = [];
    for (const criada of r.criadas) {
      if (cobrados.has(criada.destinatario)) await descartar(store, criada.id, { usuario: USUARIO_ROTINA, em: c.agora().toISOString() });
      else novas.push(criada.id);
    }
    return aprovarEEnviar(c, store, dia, novas);
  });
}

async function etapaMeioDia(c: ContextoRotina, dia: string): Promise<Envio> {
  const raiz = pastaColetas(c.dados, 'meio_dia');
  const status = await coletarFoto(c, raiz, dia, true);
  if (status !== 'ok') throw new Error(`recoleta da Acessórias ${status}: nada foi conferido.`);
  return comTrava(c.dados, async () => {
    const store = await FileStore.abrir(c.dados, c.mask);
    const r = await conferir({
      fotos: join(raiz, dia),
      store,
      cadastro: await cadastroDe(c.dados),
      regras: c.regras,
      hoje: dia,
      runId: c.runId,
      agora: c.agora,
      usuario: USUARIO_ROTINA,
      mask: c.mask,
    });
    return aprovarEEnviar(c, store, dia, r.criadas.map((m) => m.id));
  });
}

async function etapaRespostas(c: ContextoRotina, dia: string): Promise<Envio> {
  return comTrava(c.dados, async () => {
    const store = await FileStore.abrir(c.dados, c.mask);
    const cadastro = await cadastroDe(c.dados);
    await processarRespostas({ fonte: ZappyChannel.doAmbiente(c.env, c.fetch), store, cadastro, hoje: dia, agora: c.agora, mask: c.mask });
    const foto = await ultimaFoto(c.dados);
    const discordancias = await listarDiscordancias(store);
    if (foto === null || discordancias.length === 0) return NADA;
    const avisos = await avisarLideres(
      { store, cadastro, fotos: await lerFixtures(foto, c.mask), hoje: dia, runId: c.runId, agora: c.agora, usuario: USUARIO_ROTINA, mask: c.mask },
      discordancias,
    );
    return aprovarEEnviar(c, store, dia, avisos.criadas.map((m) => m.id));
  });
}

const FUNCOES = { manha: etapaManha, meio_dia: etapaMeioDia, respostas: etapaRespostas };

export async function executarEtapa(etapa: Etapa, c: ContextoRotina): Promise<ResultadoRotina> {
  const config = await lerRotina(c.dados);
  const { dia } = relogioSaoPaulo(c.agora());
  if (!config.ligada) return { etapa, status: 'ignorada', detalhe: 'rotina desligada', ...NADA };
  if (!diaDeRotina(dia, config.feriados)) return { etapa, status: 'ignorada', detalhe: 'fim de semana ou feriado', ...NADA };
  // Trava própria e longa: a coleta leva minutos e duas etapas não podem se sobrepor.
  return comTrava(
    join(c.dados, 'rotina-trava'),
    async () => {
      const inicio = c.agora().toISOString();
      let resultado: ResultadoRotina;
      try {
        const envio = await FUNCOES[etapa](c, dia);
        resultado = {
          etapa,
          status: envio.falhas > 0 ? 'falhou' : 'ok',
          detalhe: `${envio.enviadas} enviada(s), ${envio.falhas} falha(s), ${envio.retidas} retida(s)`,
          ...envio,
        };
      } catch (erro) {
        resultado = { etapa, status: 'falhou', detalhe: c.mask(erro instanceof Error ? erro.message : String(erro)).slice(0, 300), ...NADA };
      }
      const store = await FileStore.abrir(c.dados, c.mask);
      await store.execucoes.registrar({
        run_id: c.runId,
        comando: `rotina:${etapa}`,
        inicio,
        fim: c.agora().toISOString(),
        status: resultado.status === 'falhou' ? 'falhou' : 'ok',
        detalhes: { detalhe: resultado.detalhe },
      });
      return resultado;
    },
    { validadeMs: 60 * 60 * 1000 },
  );
}
