/**
 * Processamento das respostas do time (Story 2.5 AC 1 a 5; Story 2.11; FR-14, FR-15 parcial, FR-26).
 *
 * Só são consultadas as conversas de quem recebeu mensagem no dia ou no dia útil anterior.
 * Para cada mensagem recebida ainda não processada:
 * 1. identifica o colaborador pelo número (cadastro do time, 2.3 AC 8); fora do cadastro, só conta;
 * 2. vincula à mensagem enviada mais recente para ele, de hoje ou do dia útil anterior;
 * 3. interpreta a intenção; a mensagem vinculada passa a `respondida`;
 * 4. com `discorda`, marca `discordanciaAberta` nos itens citados pelo número; sem número, em
 *    todos os itens da mensagem. Número que não existe na mensagem não suspende nada;
 * 5. registra na auditoria (texto mascarado pelo Store).
 * Idempotência: os IDs já processados ficam no `kv` do Store.
 */
import type { Mensagem, StatusMensagem } from '#src/domain/index.js';
import { numeracaoDe, transicionar, type AlvoResposta, type InboundMessage, type OpcoesRecebidas } from '#src/messaging/index.js';
import { mask as maskPadrao, type Mask } from '#src/privacy/index.js';
import { itemDaDecisao, normalizarWhatsappBr, type EntradaCadastroTime, type Store } from '#src/store/index.js';
import { HeuristicReplyInterpreter, type Intencao, type ReplyInterpreter } from './interpretador.js';

export const CHAVE_PROCESSADAS = 'respostas:processadas';
export const CHAVE_CURSOR = 'respostas:cursor';
const LIMITE_MEMORIA = 2000;
const FOLGA_CURSOR_MS = 5 * 60_000;

export interface FonteRespostas {
  fetchInbound(since: Date, alvos: readonly AlvoResposta[], opcoes?: OpcoesRecebidas): Promise<InboundMessage[]>;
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
  /** Discordâncias que citaram só números inexistentes na mensagem: nada foi suspenso. */
  discordanciasSemItem: number;
  /** Respostas ambíguas: nada foi suspenso e o gestor decide. */
  paraRevisao: number;
  /** Conversas não localizadas no canal; o cursor não avança para tentar de novo. */
  alvosComFalha: number;
}

/** Uma segunda resposta à mesma mensagem (`respondida`) também se vincula. */
const VINCULAVEIS: readonly StatusMensagem[] = ['enviada', 'entregue', 'lida', 'respondida'];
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

/** Uma conversa por pessoa: a mensagem enviada mais recente dentro da janela de vínculo. */
export function alvosDeResposta(mensagens: readonly Mensagem[], cadastro: readonly EntradaCadastroTime[], aPartirDe: string): AlvoResposta[] {
  const numeros = new Map(cadastro.map((e) => [e.acessorias_user_id, e.whatsapp]));
  const porPessoa = new Map<string, AlvoResposta>();
  const recentes = [...mensagens].sort((a, b) => (b.enviada_em ?? '').localeCompare(a.enviada_em ?? ''));
  for (const m of recentes) {
    const numero = numeros.get(m.destinatario);
    if (porPessoa.has(m.destinatario) || numero === null || numero === undefined) continue;
    if (m.externa_id === null || m.enviada_em === null || !VINCULAVEIS.includes(m.status)) continue;
    if (dataSaoPaulo(m.enviada_em) < aPartirDe) continue;
    porPessoa.set(m.destinatario, { externaId: m.externa_id, numero });
  }
  return [...porPessoa.values()];
}

/** Decisões contestadas: as dos itens citados pelo número mostrado na mensagem ou, sem número, todas. */
export function decisoesContestadas(m: Mensagem, itens: readonly number[] | undefined): string[] {
  if (itens === undefined) return [...m.decisao_ids];
  const numerados = numeracaoDe(m);
  return itens.flatMap((n) => numerados[n - 1] ?? []);
}

export async function processarRespostas(o: OpcoesProcessar): Promise<ResultadoRespostas> {
  const mask = o.mask ?? maskPadrao;
  const interpretador = o.interpretador ?? new HeuristicReplyInterpreter();
  const processadas = new Set(((await o.store.kv.obter(CHAVE_PROCESSADAS)) as string[] | undefined) ?? []);
  const cursor = (await o.store.kv.obter(CHAVE_CURSOR)) as string | undefined;
  const anterior = diaUtilAnterior(o.hoje);
  // Nunca se lê antes do dia útil anterior, mesmo com cursor ou --data antigos (QA-05).
  const piso = new Date(`${anterior}T00:00:00-03:00`);
  const pedido = o.desde ?? (typeof cursor === 'string' && !Number.isNaN(Date.parse(cursor)) ? new Date(cursor) : piso);
  const desde = pedido > piso ? pedido : piso;
  const inicioLeitura = o.agora();

  const porNumero = new Map<string, EntradaCadastroTime>();
  for (const e of o.cadastro) if (e.whatsapp !== null) porNumero.set(e.whatsapp, e);

  const alvos = alvosDeResposta(await o.store.outbox.listar(), o.cadastro, anterior);
  let alvosComFalha = 0;
  const recebidas = alvos.length === 0 ? [] : await o.fonte.fetchInbound(desde, alvos, { aoFalhar: () => alvosComFalha++ });
  const resultado: ResultadoRespostas = {
    recebidas: recebidas.length,
    novas: 0,
    porIntencao: { concorda: 0, discorda: 0, ja_resolvi: 0, nova_data: 0, duvida: 0 },
    semVinculo: 0,
    semCadastro: 0,
    discordanciasAbertas: 0,
    discordanciasSemItem: 0,
    alvosComFalha,
    paraRevisao: 0,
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
      // Terceiros: só a contagem. O texto nunca é gravado (Story 2.11).
      resultado.semCadastro++;
      processadas.add(r.externaId);
      continue;
    }
    const { intencao, novaData, itens, revisar } = await interpretador.interpretar(r.texto, o.hoje);
    resultado.porIntencao[intencao]++;
    const diaResposta = dataSaoPaulo(r.recebidaEm);
    const candidatas = (await o.store.outbox.listar())
      .filter((m) => m.destinatario === pessoa.acessorias_user_id && VINCULAVEIS.includes(m.status) && m.enviada_em !== null)
      .filter((m) => {
        const dia = dataSaoPaulo(m.enviada_em ?? '');
        return (dia === diaResposta || dia === diaUtilAnterior(diaResposta)) && (m.enviada_em ?? '') <= r.recebidaEm;
      })
      .sort((a, b) => (b.enviada_em ?? '').localeCompare(a.enviada_em ?? ''));
    // A mensagem citada no WhatsApp vale mais que a mais recente (RESP-004).
    const citada =
      r.respostaA === null
        ? undefined
        : (await o.store.outbox.listar()).find(
            (m) => m.externa_id === r.respostaA && m.destinatario === pessoa.acessorias_user_id && VINCULAVEIS.includes(m.status),
          );
    const mensagem = citada ?? candidatas[0];
    const detalhe = `${intencao}${novaData === undefined ? '' : ` (${novaData})`}: ${mask(r.texto)}`;
    if (mensagem === undefined) {
      resultado.semVinculo++;
      // Sem cobrança correspondente, pode ser conversa alheia: o texto não é gravado (QA-13).
      await o.store.auditoria.registrar({ em, quem: pessoa.acessorias_user_id, acao: 'resposta_sem_vinculo' });
      processadas.add(r.externaId);
      continue;
    }
    await o.store.outbox.salvar(marcarRespondida(mensagem));
    await o.store.auditoria.registrar({ em, quem: pessoa.acessorias_user_id, acao: 'resposta', mensagemId: mensagem.id, detalhe });
    if (revisar === true && mensagem.decisao_ids.length > 0) {
      resultado.paraRevisao++;
      await o.store.auditoria.registrar({ em, quem: pessoa.acessorias_user_id, acao: 'resposta_para_revisao', mensagemId: mensagem.id, detalhe });
    }
    if (intencao === 'discorda') {
      // Aviso, devolutiva e reconhecimento não têm itens: nada é suspenso (AVISO-001).
      const contestadas = decisoesContestadas(mensagem, itens);
      if (itens !== undefined && contestadas.length === 0 && mensagem.decisao_ids.length > 0) {
        resultado.discordanciasSemItem++;
        await o.store.auditoria.registrar({ em, quem: pessoa.acessorias_user_id, acao: 'discordancia_sem_item', mensagemId: mensagem.id, detalhe });
      }
      for (const d of contestadas) {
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
        await o.store.auditoria.registrar({ em, quem: pessoa.acessorias_user_id, acao: 'discordancia_aberta', mensagemId: mensagem.id, detalhe, ...item });
      }
    }
    processadas.add(r.externaId);
  }

  await o.store.kv.salvar(CHAVE_PROCESSADAS, [...processadas].slice(-LIMITE_MEMORIA));
  // Folga para respostas que chegam durante a leitura (QA-06); repetidas são filtradas pelo ID.
  const teto = new Date(inicioLeitura.getTime() - FOLGA_CURSOR_MS).toISOString();
  if (alvosComFalha === 0) await o.store.kv.salvar(CHAVE_CURSOR, ultima < teto ? ultima : teto);
  return resultado;
}

export function renderRespostas(r: ResultadoRespostas): string {
  const linhas = [
    `Respostas recebidas: ${r.recebidas} (novas: ${r.novas})`,
    ...Object.entries(r.porIntencao).map(([k, v]) => `  ${k}: ${v}`),
    `Sem vínculo com mensagem enviada: ${r.semVinculo}`,
    `De números fora do cadastro do time: ${r.semCadastro}`,
    `Discordâncias abertas agora: ${r.discordanciasAbertas}`,
    ...(r.paraRevisao > 0 ? [`Respostas ambíguas para você decidir (nada suspenso): ${r.paraRevisao} — veja "discordancia listar"`] : []),
    ...(r.alvosComFalha > 0 ? [`Conversas não localizadas no Zappy (serão tentadas de novo): ${r.alvosComFalha}`] : []),
    ...(r.discordanciasSemItem > 0 ? [`Discordâncias com número de item inexistente (nada suspenso; ver auditoria): ${r.discordanciasSemItem}`] : []),
    ...(r.discordanciasAbertas > 0 ? ['Decida com "gerente-virtual discordancia listar --dados <pasta>".'] : []),
  ];
  return `${linhas.join('\n')}\n`;
}
