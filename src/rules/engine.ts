/**
 * Motor de regras determinístico (Story 1.3, Arq §4.2).
 * Funções puras: mesma entrada + mesma versão de regras + mesmo `hoje` → mesma saída (NFR-1).
 * Não persiste nada; o estado por item chega explícito (Decisão do PO 1).
 */
import type {
  Colaborador,
  Decisao,
  Departamento,
  Interacao,
  ItemTipo,
  Processo,
  PublicoMensagem,
  Situacao,
  Solicitacao,
} from '#src/domain/index.js';
import { HeuristicCommentClassifier } from './classifier.js';
import { diasEntre, exigirHoje, parteData } from './dias.js';
import { avaliarElegibilidade, type MotivoElegibilidade } from './eligibility.js';
import { EstadoMotor, regraVersaoId } from './schema.js';
import { itemSuspenso, type ClassificacaoComentarios, type CommentClassifier, type EstadoItem, type Regras } from './types.js';

/** Ação por situação (Arq §4.2). */
export const ACOES: Readonly<Record<Situacao, string>> = {
  parada: 'cobrar_motivo_e_proximo_passo',
  acompanhada: 'nao_cobrar_entra_no_resumo',
  depende_colega: 'cobrar_quem_trava',
  depende_cliente: 'pedir_documento_ao_cliente',
  orgao_publico_protocolo: 'acompanhar_sem_cobrar',
  grave: 'pedir_acao_energica',
  sem_retorno: 'escalar_ao_lider',
  em_validacao: 'suspender_cobranca',
};

export interface EntradaMotor {
  runId: string;
  /** Data de referência `YYYY-MM-DD` (fuso `America/Sao_Paulo`); nunca lida do relógio. */
  hoje: string;
  regras: Regras;
  solicitacoes: readonly Solicitacao[];
  processos: readonly Processo[];
  /** Interações já mascaradas. */
  interacoes: readonly Interacao[];
  colaboradores: readonly Colaborador[];
  departamentos?: readonly Departamento[];
  estado?: EstadoMotor;
  /** Padrão: `HeuristicCommentClassifier` com as palavras-chave das regras. */
  classificador?: CommentClassifier;
}

export interface AvaliacaoItem {
  decisao: Decisao;
  /** Destinatários na ordem: principal primeiro (por exemplo responsável + líder em `grave`). */
  destinatarios: string[];
  /** `interno` (colaboradores), `cliente` (contato da empresa) ou `null` (ninguém é cobrado). */
  publico: PublicoMensagem | null;
  /** Situações aplicáveis antes da precedência, na ordem de precedência. */
  aplicaveis: Situacao[];
  classificacao: ClassificacaoComentarios | null;
  estado: EstadoItem;
}

export interface ItemNaoElegivel {
  itemTipo: ItemTipo;
  itemId: string;
  motivo: MotivoElegibilidade;
}

export interface ResultadoMotor {
  regra_versao_id: string;
  avaliacoes: AvaliacaoItem[];
  naoElegiveis: ItemNaoElegivel[];
}

interface ItemGenerico {
  tipo: ItemTipo;
  id: string;
  prazo: string | null;
  responsavel_id: string | null;
  responsaveis_ids?: readonly string[];
  empresa_id: string | null;
  status: string;
}

interface Contexto {
  runId: string;
  hoje: string;
  regras: Regras;
  colaboradores: ReadonlyMap<string, Colaborador>;
  departamentos: ReadonlyMap<string, Departamento>;
  classificador: CommentClassifier;
}

function liderDe(responsavelId: string | null, ctx: Contexto): string | null {
  if (responsavelId === null) return null;
  const colaborador = ctx.colaboradores.get(responsavelId);
  if (!colaborador) return null;
  if (colaborador.lider_id !== null) return colaborador.lider_id;
  const dep = colaborador.departamento_id === null ? undefined : ctx.departamentos.get(colaborador.departamento_id);
  return dep?.lider_id ?? null;
}

function avaliarItem(
  item: ItemGenerico,
  interacoes: readonly Interacao[],
  estado: EstadoItem,
  diasAtraso: number | null,
  ctx: Contexto,
): AvaliacaoItem {
  const { N, K, grave } = ctx.regras.parametros;
  const ehSolicitacao = item.tipo === 'solicitacao';
  const classificacao = ehSolicitacao ? ctx.classificador.classificar(interacoes) : null;

  const datas = interacoes.map((i) => parteData(i.criado_em)).sort();
  const ultimoComentario = datas.at(-1) ?? null;
  const diasSemComentario = ultimoComentario === null ? null : diasEntre(ultimoComentario, ctx.hoje);
  const houveMovimento =
    estado.ultimaCobrancaEm === null
      ? datas.length > 0
      : datas.some((d) => d > (estado.ultimaCobrancaEm ?? ''));

  const motivos = new Map<Situacao, string>();
  if (itemSuspenso(estado, ctx.hoje)) {
    motivos.set(
      'em_validacao',
      estado.discordanciaAberta
        ? 'discordância aberta; gestor decide'
        : `discordância aceita pelo gestor; sem cobrança ${estado.dispensa?.ate ? `até ${estado.dispensa.ate}` : 'até ser reaberta'}`,
    );
  }
  if (estado.vezesCobrado >= K && !houveMovimento) {
    motivos.set(
      'sem_retorno',
      `cobrado ${estado.vezesCobrado}x (K=${K}) sem movimento desde ${estado.ultimaCobrancaEm ?? 'a primeira cobrança'}`,
    );
  }
  if (diasAtraso !== null && diasAtraso >= grave.dias_atraso) {
    motivos.set('grave', `${diasAtraso} dias de atraso (limite grave=${grave.dias_atraso})`);
  }
  if (classificacao?.situacao_sugerida) {
    const ev = classificacao.evidencias.join(', ');
    const s = classificacao.situacao_sugerida;
    if (s === 'depende_colega') {
      motivos.set(s, `comentário cita colega ${classificacao.quem_trava_id ?? '?'} (evidências: ${ev})`);
    } else if (s === 'orgao_publico_protocolo') {
      motivos.set(s, `protocolo em órgão público${classificacao.protocolo ? ` ${classificacao.protocolo}` : ''} (evidências: ${ev})`);
    } else {
      motivos.set(s, `aguardando cliente (evidências: ${ev})`);
    }
  }
  if (diasSemComentario !== null && diasSemComentario < N) {
    motivos.set('acompanhada', `comentário há ${diasSemComentario} dia(s) (N=${N})`);
  }
  motivos.set(
    'parada',
    diasSemComentario === null
      ? ehSolicitacao
        ? `sem comentários (N=${N})`
        : 'processo sem comentários próprios no Épico 1'
      : `sem comentário há ${diasSemComentario} dia(s) (N=${N})`,
  );

  const aplicaveis = ctx.regras.precedencia.ordem.filter((s) => motivos.has(s));
  const situacao = aplicaveis[0] ?? 'parada';

  let destinatarios: string[] = [];
  let publico: PublicoMensagem | null = 'interno';
  const responsaveis = item.responsaveis_ids ?? (item.responsavel_id === null ? [] : [item.responsavel_id]);
  const lideres = responsaveis.map((r) => liderDe(r, ctx)).filter((l): l is string => l !== null);
  switch (situacao) {
    case 'parada':
      destinatarios = [...responsaveis];
      break;
    case 'depende_colega':
      destinatarios = classificacao?.quem_trava_id === undefined ? [] : [classificacao.quem_trava_id];
      break;
    case 'depende_cliente':
      destinatarios = item.empresa_id === null ? [] : [item.empresa_id];
      publico = 'cliente';
      break;
    case 'grave':
      destinatarios = [...new Set([...responsaveis, ...lideres])];
      break;
    case 'sem_retorno':
      destinatarios = [...new Set(lideres)];
      break;
    case 'acompanhada':
    case 'orgao_publico_protocolo':
    case 'em_validacao':
      publico = null;
      break;
  }
  if (destinatarios.length === 0) publico = null;

  const prazoTxt =
    item.prazo === null ? 'sem prazo' : `prazo ${item.prazo} (${diasAtraso ?? 0} dia(s) de atraso)`;
  const destTxt =
    destinatarios.length > 0
      ? `destinatário(s): ${destinatarios.join(', ')}`
      : situacao === 'em_validacao'
        ? 'destinatário: gestor decide'
        : publico === null && ['acompanhada', 'orgao_publico_protocolo'].includes(situacao)
          ? 'sem destinatário'
          : 'destinatário não encontrado no cadastro';
  const justificativa = [
    `${situacao}: ${motivos.get(situacao) ?? ''}`,
    `${item.tipo} ${item.id}, ${prazoTxt}`,
    `aplicáveis por precedência: ${aplicaveis.join(' > ')}`,
    destTxt,
    `regras ${regraVersaoId(ctx.regras)}${ctx.regras.provisorio ? ' (provisórias)' : ''}`,
  ].join('; ');

  const decisao: Decisao = {
    id: `${ctx.runId}:${item.tipo}:${item.id}`,
    run_id: ctx.runId,
    item_tipo: item.tipo,
    item_id: item.id,
    situacao,
    acao: ACOES[situacao],
    destinatario_id: destinatarios[0] ?? null,
    regra_versao_id: regraVersaoId(ctx.regras),
    justificativa,
  };
  return { decisao, destinatarios, publico, aplicaveis, classificacao, estado };
}

/** Avalia solicitações e processos e devolve uma `Decisao` por item elegível. */
export function avaliar(entrada: EntradaMotor): ResultadoMotor {
  const hoje = exigirHoje(entrada.hoje);
  if (entrada.runId.trim() === '') throw new RangeError('runId é obrigatório.');
  const estado = entrada.estado ?? new EstadoMotor();
  const ctx: Contexto = {
    runId: entrada.runId,
    hoje,
    regras: entrada.regras,
    colaboradores: new Map(entrada.colaboradores.map((c) => [c.id, c])),
    departamentos: new Map((entrada.departamentos ?? []).map((d) => [d.id, d])),
    classificador:
      entrada.classificador ?? new HeuristicCommentClassifier(entrada.regras, entrada.colaboradores),
  };

  const porSolicitacao = new Map<string, Interacao[]>();
  for (const i of entrada.interacoes) {
    const lista = porSolicitacao.get(i.solicitacao_id) ?? [];
    lista.push(i);
    porSolicitacao.set(i.solicitacao_id, lista);
  }

  const itens: ItemGenerico[] = [
    ...entrada.solicitacoes.map((s) => ({ tipo: 'solicitacao' as const, ...s })),
    ...entrada.processos.map((p) => ({ tipo: 'processo' as const, ...p })),
  ];

  const avaliacoes: AvaliacaoItem[] = [];
  const naoElegiveis: ItemNaoElegivel[] = [];
  for (const item of itens) {
    const eleg = avaliarElegibilidade(item, hoje, entrada.regras.status_encerrados[item.tipo]);
    if (!eleg.elegivel) {
      naoElegiveis.push({ itemTipo: item.tipo, itemId: item.id, motivo: eleg.motivo });
      continue;
    }
    const interacoes = item.tipo === 'solicitacao' ? (porSolicitacao.get(item.id) ?? []) : [];
    avaliacoes.push(avaliarItem(item, interacoes, estado.de(item.tipo, item.id), eleg.diasAtraso, ctx));
  }

  return { regra_versao_id: regraVersaoId(entrada.regras), avaliacoes, naoElegiveis };
}
