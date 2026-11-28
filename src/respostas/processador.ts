/**
 * Processamento das respostas do time (Story 2.5 AC 1 a 5, FR-14, FR-15 parcial, FR-26).
 *
 * Para cada mensagem recebida ainda não processada:
 * 1. identifica o colaborador pelo número (cadastro do time, 2.3 AC 8);
 * 2. vincula à mensagem `enviada|entregue|lida` mais recente para ele, enviada hoje ou no dia útil anterior;
 * 3. interpreta a intenção; a mensagem vinculada passa a `respondida`;
 * 4. com `discorda`, marca `discordanciaAberta` nos itens da mensagem (a decisão do gestor é do Épico 3);
 * 5. registra tudo na auditoria (texto mascarado pelo Store).
 * Idempotência: os IDs já processados ficam no `kv` do Store.
 */
import type { Mensagem, StatusMensagem } from '#src/domain/index.js';
import { transicionar, type InboundMessage } from '#src/messaging/index.js';
import { mask as maskPadrao, type Mask } from '#src/privacy/index.js';
import { itemDaDecisao, normalizarWhatsappBr, type EntradaCadastroTime, type Store } from '#src/store/index.js';
import { HeuristicReplyInterpreter, type Intencao, type ReplyInterpreter } from './interpretador.js';

export const CHAVE_PROCESSADAS = 'respostas:processadas';
export const CHAVE_CURSOR = 'respostas:cursor';
const LIMITE_MEMORIA = 2000;

export interface FonteRespostas {
  fetchInbound(since: Date): Promise<InboundMessage[]>;
}

export interface OpcoesProcessar {
  fonte: FonteRespostas;
  store: Store;
  cadastro: readonly EntradaCadastroTime[];
  /** Data de referência (`YYYY-MM-DD`, America/Sao_Paulo). */
  hoje: string;
  agora: () => Date;
  /** Início da busca; padrão: o cursor gravado, ou o início do dia útil anterior. */
  desde?: Date;
  interpretador?: ReplyInterpreter;
  mask?: Mask;
}

export interface ResultadoRespostas {
  recebidas: number;
  novas: number;
  porIntencao: Record<Intencao, number>;
  semVinculo: number;
  semCadastro: number;
  discordanciasAbertas: number;
}

const ENVIADAS: readonly StatusMensagem[] = ['enviada', 'entregue', 'lida'];
const CAMINHO_ATE_RESPONDIDA: readonly StatusMensagem[] = ['enviada', 'entregue', 'lida', 'respondida'];

function somarDias(data: string, dias: number): string {
  const d = new Date(`${data}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

/** Dia útil anterior (só fins de semana; feriados entram com o calendário da 2.8). */
export function diaUtilAnterior(data: string): string {
  let d = somarDias(data, -1);
  while ([0, 6].includes(new Date(`${d}T12:00:00Z`).getUTCDay())) d = somarDias(d, -1);
  return d;
}

/** Data local (America/Sao_Paulo) de um carimbo ISO. */
export function dataSaoPaulo(iso: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
}

/** Leva a mensagem até `respondida` passando pelos estados intermediários válidos. */
export function marcarRespondida(m: Mensagem): Mensagem {
  const i = CAMINHO_ATE_RESPONDIDA.indexOf(m.status);
  if (i < 0) return m;
  let atual = m;
  for (const proximo of CAMINHO_ATE_RESPONDIDA.slice(i + 1)) atual = transicionar(atual, proximo);
  return atual;
}

export async function processarRespostas(o: OpcoesProcessar): Promise<ResultadoRespostas> {
  const mask = o.mask ?? maskPadrao;
  const interpretador = o.interpretador ?? new HeuristicReplyInterpreter();
  const processadas = new Set(((await o.store.kv.obter(CHAVE_PROCESSADAS)) as string[] | undefined) ?? []);
  const cursor = (await o.store.kv.obter(CHAVE_CURSOR)) as string | undefined;
  const anterior = diaUtilAnterior(o.hoje);
  const desde = o.desde ?? (typeof cursor === 'string' && !Number.isNaN(Date.parse(cursor)) ? new Date(cursor) : new Date(`${anterior}T00:00:00-03:00`));

  const porNumero = new Map<string, EntradaCadastroTime>();
  for (const e of o.cadastro) if (e.whatsapp !== null) porNumero.set(e.whatsapp, e);

  const recebidas = await o.fonte.fetchInbound(desde);
  const resultado: ResultadoRespostas = {
    recebidas: recebidas.length,
    novas: 0,
    porIntencao: { concorda: 0, discorda: 0, ja_resolvi: 0, nova_data: 0, duvida: 0 },
    semVinculo: 0,
    semCadastro: 0,
    discordanciasAbertas: 0,
  };
  const em = o.agora().toISOString();
  let ultima = desde.toISOString();

  for (const r of recebidas) {
    if (r.recebidaEm > ultima) ultima = r.recebidaEm;
    if (processadas.has(r.externaId)) continue;
    resultado.novas++;
    const numero = normalizarWhatsappBr(r.de);
    const pessoa = numero === null ? undefined : porNumero.get(numero);
    if (pessoa === undefined) {
      resultado.semCadastro++;
      await o.store.auditoria.registrar({ em, quem: 'agente', acao: 'resposta_sem_cadastro', detalhe: mask(r.texto) });
      processadas.add(r.externaId);
      continue;
    }
    const { intencao, novaData } = await interpretador.interpretar(r.texto, o.hoje);
    resultado.porIntencao[intencao]++;
    const diaResposta = dataSaoPaulo(r.recebidaEm);
    const candidatas = (await o.store.outbox.listar())
      .filter((m) => m.destinatario === pessoa.acessorias_user_id && ENVIADAS.includes(m.status) && m.enviada_em !== null)
      .filter((m) => {
        const dia = dataSaoPaulo(m.enviada_em ?? '');
        return (dia === diaResposta || dia === diaUtilAnterior(diaResposta)) && (m.enviada_em ?? '') <= r.recebidaEm;
      })
      .sort((a, b) => (b.enviada_em ?? '').localeCompare(a.enviada_em ?? ''));
    const mensagem = candidatas[0];
    const detalhe = `${intencao}${novaData === undefined ? '' : ` (${novaData})`}: ${mask(r.texto)}`;
    if (mensagem === undefined) {
      resultado.semVinculo++;
      await o.store.auditoria.registrar({ em, quem: pessoa.acessorias_user_id, acao: 'resposta_sem_vinculo', detalhe });
      processadas.add(r.externaId);
      continue;
    }
    await o.store.outbox.salvar(marcarRespondida(mensagem));
    await o.store.auditoria.registrar({ em, quem: pessoa.acessorias_user_id, acao: 'resposta', mensagemId: mensagem.id, detalhe });
    if (intencao === 'discorda') {
      for (const d of mensagem.decisao_ids) {
        const item = itemDaDecisao(d);
        if (item === null) continue;
        const atual = (await o.store.estado.obter(item.itemTipo, item.itemId)) ?? {
          ...item,
          vezesCobrado: 0,
          ultimaCobrancaEm: null,
          discordanciaAberta: false,
        };
        if (!atual.discordanciaAberta) resultado.discordanciasAbertas++;
        await o.store.estado.salvar({ ...atual, discordanciaAberta: true });
        await o.store.auditoria.registrar({ em, quem: pessoa.acessorias_user_id, acao: 'discordancia_aberta', mensagemId: mensagem.id, ...item });
      }
    }
    processadas.add(r.externaId);
  }

  await o.store.kv.salvar(CHAVE_PROCESSADAS, [...processadas].slice(-LIMITE_MEMORIA));
  await o.store.kv.salvar(CHAVE_CURSOR, ultima);
  return resultado;
}

export function renderRespostas(r: ResultadoRespostas): string {
  const linhas = [
    `Respostas recebidas: ${r.recebidas} (novas: ${r.novas})`,
    ...Object.entries(r.porIntencao).map(([k, v]) => `  ${k}: ${v}`),
    `Sem vínculo com mensagem enviada: ${r.semVinculo}`,
    `De números fora do cadastro do time: ${r.semCadastro}`,
    `Discordâncias abertas agora: ${r.discordanciasAbertas}`,
  ];
  return `${linhas.join('\n')}\n`;
}
