/**
 * Conferência do meio-dia (Story 2.6 AC 4, FR-13; guia, Modelos 2 e 3).
 *
 * Compara a recoleta com cada cobrança enviada hoje de manhã. Para cada item:
 * - `resolvido`: o status está entre os encerrados das regras;
 * - `movimentou`: houve comentário depois do envio da cobrança;
 * - `igual`: nada mudou;
 * - `sem_dados`: o item não veio na recoleta (não entra na mensagem);
 * - `em_validacao`: a pessoa discordou e o gestor ainda não decidiu, ou aceitou a discordância
 *   (FR-15): o item não é cobrado nem agradecido (QA REGRA-001).
 * Por pessoa: com algum item `igual`, gera um **retorno** listando-os (e agradece o que andou);
 * se tudo andou, gera um **reconhecimento**. As mensagens entram na fila como `rascunho`.
 * A conferência olha a Acessórias, não a conversa (princípio P2).
 */
import { lerFixtures } from '#src/cli/fixtures.js';
import type { ItemTipo, Mensagem } from '#src/domain/index.js';
import { agruparItens, blocosNumerados, catalogo, chaveIdempotencia, chaveLivre, comChave, descreverItem, linhasOcultas, negrito } from '#src/messaging/index.js';
import { mask as maskPadrao, type Mask } from '#src/privacy/index.js';
import { isEncerrado, itemSuspenso, type Regras } from '#src/rules/index.js';
import { aplicarCadastro, itemDaDecisao, type EntradaCadastroTime, type Store } from '#src/store/index.js';

export type SituacaoConferencia = 'resolvido' | 'movimentou' | 'igual' | 'sem_dados' | 'em_validacao';

export interface ItemConferido {
  decisaoId: string;
  itemTipo: ItemTipo;
  itemId: string;
  situacao: SituacaoConferencia;
  empresa: string;
  titulo: string;
  assunto: string;
  passo: string | null;
}

export interface OpcoesConferir {
  /** Pasta da recoleta do meio-dia. */
  fotos: string;
  store: Store;
  cadastro: readonly EntradaCadastroTime[];
  regras: Regras;
  hoje: string;
  runId: string;
  agora: () => Date;
  usuario: string;
  mask?: Mask;
  maxItens?: number;
}

export interface ResultadoConferir {
  cobrancasConferidas: number;
  porSituacao: Record<SituacaoConferencia, number>;
  criadas: { id: string; destinatario: string; tipo: 'retorno' | 'reconhecimento' }[];
  jaExistentes: number;
}

const ENVIADAS = new Set(['enviada', 'entregue', 'lida', 'respondida']);

function dataSaoPaulo(iso: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
}

const plural = (n: number, s: string, p: string) => (n === 1 ? s : p);

/**
 * Instante de uma data/hora da Acessórias. Sem fuso (`2026-11-28T10:30:00`), é horário de
 * São Paulo (UTC−3; sem horário de verão desde 2019) — nunca o fuso da máquina que roda o agente.
 */
export function instanteSaoPaulo(valor: string): number {
  const temFuso = /(?:Z|[+-]\d{2}:?\d{2})$/u.test(valor);
  const base = valor.length === 10 ? `${valor}T00:00:00` : valor.replace(' ', 'T');
  return Date.parse(temFuso ? base : `${base}-03:00`);
}

/** Blocos do retorno: só empresa, assunto e passo. */
function gruposDoRetorno(iguais: readonly ItemConferido[]) {
  return agruparItens(iguais.map(({ decisaoId, empresa, assunto, passo }) => ({ decisaoId, empresa, assunto, passo })));
}

export interface ContextoRetorno {
  /** A pessoa respondeu à cobrança da manhã. */
  respondeu?: boolean;
  /** Nenhum dos itens é dela (liderança ou colega). */
  apoio?: boolean;
}

export function corpoRetorno(nome: string, iguais: readonly ItemConferido[], andaram: number, maxItens = 4, contexto: ContextoRetorno = {}): string {
  const primeiro = nome.split(' ')[0] ?? nome;
  const n = iguais.length;
  const grupos = gruposDoRetorno(iguais);
  const linhas = [
    negrito(`Oi, ${primeiro}!`),
    contexto.respondeu === true
      ? `Obrigado pela resposta! Conferi agora ${plural(n, 'a pendência', 'as pendências')} da manhã: *${plural(n, 'segue igual', 'seguem iguais')}*.`
      : `De manhã te mandei ${plural(n, 'a pendência', 'as pendências')}, não tive retorno e conferi agora: *${plural(n, 'segue igual', 'seguem iguais')}*.`,
    '',
    ...blocosNumerados(grupos.slice(0, maxItens)),
    ...linhasOcultas(grupos, maxItens),
    ...(contexto.apoio === true
      ? ['*Consegue apoiar hoje?*', 'Alinhe com quem é responsável e garanta o registro do motivo e do próximo passo com data.']
      : ['*Consegue resolver hoje?*', 'Se estiver travado, me conta aqui o que está acontecendo e registra na solicitação o motivo e o próximo passo com data.']),
    '*Prazo:* hoje até o fim do dia.',
    '',
  ];
  if (andaram > 0) linhas.push(`Obrigado pelo andamento em ${andaram} ${plural(andaram, 'item', 'itens')}.`);
  linhas.push('Se algum item não procede, me responda aqui com o número dele e o porquê.');
  return linhas.join('\n');
}

export function corpoReconhecimento(nome: string, andaram: number): string {
  const primeiro = nome.split(' ')[0] ?? nome;
  return `${negrito(`Oi, ${primeiro}!`)}\nConferi e vi movimentação ${andaram === 1 ? 'na sua pendência de hoje' : `nas suas ${andaram} pendências de hoje`}. Obrigado!`;
}

export async function conferir(o: OpcoesConferir): Promise<ResultadoConferir> {
  const mask = o.mask ?? maskPadrao;
  const inicio = o.agora().toISOString();
  const recoleta = await lerFixtures(o.fotos, mask);
  const colaboradores = aplicarCadastro(recoleta.colaboradores, o.cadastro);
  const nomes = new Map(colaboradores.map((c) => [c.id, c.nome]));
  const cat = catalogo(recoleta.solicitacoes, recoleta.processos, recoleta.empresas);
  const resultado: ResultadoConferir = {
    cobrancasConferidas: 0,
    porSituacao: { resolvido: 0, movimentou: 0, igual: 0, sem_dados: 0, em_validacao: 0 },
    criadas: [],
    jaExistentes: 0,
  };

  const manha = (await o.store.outbox.listar()).filter(
    (m) => m.template === null && m.enviada_em !== null && ENVIADAS.has(m.status) && dataSaoPaulo(m.enviada_em) === o.hoje,
  );

  const situacao = (tipo: ItemTipo, id: string, enviadaEm: string): SituacaoConferencia => {
    if (tipo === 'solicitacao') {
      const s = cat.solicitacoes.get(id);
      if (s === undefined) return 'sem_dados';
      if (isEncerrado(s.status, o.regras.status_encerrados.solicitacao)) return 'resolvido';
      const comentou = recoleta.interacoes.some((i) => i.solicitacao_id === id && instanteSaoPaulo(i.criado_em) > Date.parse(enviadaEm));
      return comentou ? 'movimentou' : 'igual';
    }
    const p = cat.processos.get(id);
    if (p === undefined) return 'sem_dados';
    return isEncerrado(p.status, o.regras.status_encerrados.processo) ? 'resolvido' : 'igual';
  };

  for (const m of manha) {
    resultado.cobrancasConferidas++;
    const itens: ItemConferido[] = [];
    for (const d of m.decisao_ids) {
      const item = itemDaDecisao(d);
      if (item === null) continue;
      const estado = await o.store.estado.obter(item.itemTipo, item.itemId);
      const emValidacao = estado !== undefined && itemSuspenso(estado, o.hoje);
      const s = emValidacao ? 'em_validacao' : situacao(item.itemTipo, item.itemId, m.enviada_em ?? '');
      resultado.porSituacao[s]++;
      if (s === 'sem_dados' || s === 'em_validacao') continue;
      const desc = descreverItem(item.itemTipo, item.itemId, cat);
      itens.push({ decisaoId: d, ...item, situacao: s, empresa: mask(desc.empresa), titulo: mask(desc.titulo), assunto: mask(desc.assunto), passo: desc.passo === null ? null : mask(desc.passo) });
    }
    if (itens.length === 0) continue;
    const iguais = itens.filter((i) => i.situacao === 'igual');
    const andaram = itens.length - iguais.length;
    const tipo: 'retorno' | 'reconhecimento' = iguais.length > 0 ? 'retorno' : 'reconhecimento';
    const nome = nomes.get(m.destinatario) ?? m.destinatario;
    const corpo = mask(tipo === 'retorno' ? corpoRetorno(nome, iguais, andaram, o.maxItens, {
      respondeu: m.status === 'respondida',
      apoio: iguais.every((i) => !descreverItem(i.itemTipo, i.itemId, cat).responsaveisIds.includes(m.destinatario)),
    }) : corpoReconhecimento(nome, andaram));
    const chave = chaveIdempotencia(m.destinatario, `${o.hoje}:conferencia:${m.id}`, itens.map((i) => `${i.itemTipo}:${i.itemId}`));
    const nova: Mensagem = {
      id: `msg-${chave.slice(0, 16)}`,
      run_id: o.runId,
      canal: m.canal,
      destinatario: m.destinatario,
      publico: m.publico,
      corpo,
      template: tipo,
      status: 'rascunho',
      enviada_em: null,
      externa_id: null,
      // O retorno é uma nova cobrança dos itens parados (conta para o K); o reconhecimento não cobra nada.
      decisao_ids: tipo === 'retorno' ? iguais.map((i) => i.decisaoId) : [],
      numeracao: tipo === 'retorno' ? gruposDoRetorno(iguais).slice(0, o.maxItens ?? 4).map((g) => g.map((i) => i.decisaoId)) : [],
      regra_versao_id: m.regra_versao_id,
      chave_idempotencia: chave,
      gerada_em: o.hoje,
    };
    const r = await o.store.outbox.registrar(comChave(nova, await chaveLivre(o.store.outbox, nova.chave_idempotencia)));
    if (!r.criada) {
      resultado.jaExistentes++;
      continue;
    }
    resultado.criadas.push({ id: r.mensagem.id, destinatario: m.destinatario, tipo });
    await o.store.auditoria.registrar({ em: inicio, quem: o.usuario, acao: 'gerar', mensagemId: r.mensagem.id, detalhe: `${tipo}: ${itens.length} item(ns)` });
  }

  await o.store.execucoes.registrar({
    run_id: o.runId,
    comando: 'conferir',
    inicio,
    fim: o.agora().toISOString(),
    status: 'ok',
    detalhes: { ...resultado.porSituacao, cobrancas: resultado.cobrancasConferidas, criadas: resultado.criadas.length },
  });
  return resultado;
}

export function renderConferencia(r: ResultadoConferir): string {
  const l = [
    `Cobranças de hoje conferidas: ${r.cobrancasConferidas}`,
    ...Object.entries(r.porSituacao).map(([k, v]) => `  ${k}: ${v}`),
    `Mensagens geradas na fila (rascunho): ${r.criadas.length}${r.jaExistentes > 0 ? ` (já existiam: ${r.jaExistentes})` : ''}`,
    ...r.criadas.map((c) => `  ${c.id} → ${c.destinatario} (${c.tipo})`),
    'Revise com "gerente-virtual fila listar" e aprove antes de enviar.',
  ];
  return `${l.join('\n')}\n`;
}
