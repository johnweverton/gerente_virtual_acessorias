/**
 * Tipos de domínio do núcleo do Gerente Virtual, derivados da Arquitetura §5.
 *
 * Os campos seguem exatamente o modelo de dados (snake_case), sem invenções.
 * Exceção aceita (Decisão do PO 6): `Decisao.justificativa` e
 * `Mensagem.decisao_ids`, `Mensagem.regra_versao_id`, `Mensagem.chave_idempotencia`.
 */

/** Data civil no formato `YYYY-MM-DD` (fuso `America/Sao_Paulo`, NFR-8). */
export type DataISO = string;

/** Data e hora em ISO 8601. */
export type DataHoraISO = string;

/** Modos de operação por pessoa (FR-10). */
export type ModoEnvio = 'sombra' | 'assistido' | 'automatico';

/** Situações possíveis de um item avaliado pelo motor (Arq §4.2). */
export type Situacao =
  | 'parada'
  | 'acompanhada'
  | 'depende_colega'
  | 'depende_cliente'
  | 'orgao_publico_protocolo'
  | 'grave'
  | 'sem_retorno'
  | 'em_validacao';

/** Lista canônica das situações (útil para validação e iteração). */
export const SITUACOES: readonly Situacao[] = [
  'parada',
  'acompanhada',
  'depende_colega',
  'depende_cliente',
  'orgao_publico_protocolo',
  'grave',
  'sem_retorno',
  'em_validacao',
] as const;

/** Tipos de item avaliados pelo motor no Épico 1 (Decisão do PO 3). */
export type ItemTipo = 'solicitacao' | 'processo';

/** Status de uma mensagem no outbox. */
export type StatusMensagem =
  | 'rascunho'
  | 'aprovada'
  | 'enviada'
  | 'entregue'
  | 'lida'
  | 'respondida'
  | 'descartada'
  | 'falhou';

/** Lista canônica dos status do outbox. */
export const STATUS_MENSAGEM: readonly StatusMensagem[] = [
  'rascunho',
  'aprovada',
  'enviada',
  'entregue',
  'lida',
  'respondida',
  'descartada',
  'falhou',
] as const;

/** Público de uma mensagem. */
export type PublicoMensagem = 'interno' | 'cliente';

export interface Colaborador {
  id: string;
  acessorias_user_id: string;
  nome: string;
  email: string | null;
  whatsapp: string | null;
  departamento_id: string | null;
  lider_id: string | null;
  modo_envio: ModoEnvio;
}

export interface Departamento {
  id: string;
  acessorias_id: string;
  nome: string;
  lider_id: string | null;
}

export interface Empresa {
  id: string;
  cnpj: string;
  nome: string;
  regime: string | null;
  ativa: boolean;
  contato_whatsapp: string | null;
  opt_out: boolean;
}

export interface Solicitacao {
  id: string;
  acessorias_id: string;
  empresa_id: string | null;
  titulo: string;
  /** Responsável principal (o primeiro de `responsaveis_ids`). */
  responsavel_id: string | null;
  /** Todos os responsáveis a cobrar (Story 2.10); ausente = só `responsavel_id`. */
  responsaveis_ids?: string[];
  /** `YYYY-MM-DD` ou `null` (sem prazo). */
  prazo: DataISO | null;
  status: string;
  atualizado_em: DataHoraISO | null;
}

export interface Interacao {
  id: string;
  solicitacao_id: string;
  autor_id: string | null;
  texto_mascarado: string;
  criado_em: DataHoraISO;
}

export interface Processo {
  id: string;
  acessorias_id: string;
  empresa_id: string | null;
  matriz: string;
  passo_atual: string | null;
  responsavel_id: string | null;
  /** `YYYY-MM-DD` ou `null` (sem prazo). */
  prazo: DataISO | null;
  status: string;
}

export interface Entrega {
  id: string;
  acessorias_id: string;
  empresa_id: string | null;
  obrigacao: string;
  tipo: string | null;
  /** `YYYY-MM-DD` ou `null` (sem vencimento). */
  vencimento: DataISO | null;
  situacao: string;
  responsavel_id: string | null;
}

export interface Decisao {
  id: string;
  run_id: string;
  item_tipo: ItemTipo;
  item_id: string;
  situacao: Situacao;
  acao: string;
  destinatario_id: string | null;
  regra_versao_id: string;
  /** Dados e regra que levaram à situação (Decisão do PO 6, exigido pela 1.3 AC 6). */
  justificativa: string;
}

export interface Mensagem {
  id: string;
  run_id: string;
  canal: string;
  destinatario: string;
  publico: PublicoMensagem;
  corpo: string;
  template: string | null;
  status: StatusMensagem;
  enviada_em: DataHoraISO | null;
  externa_id: string | null;
  /** Decisões que originaram a mensagem (Decisão do PO 6). */
  decisao_ids: string[];
  /** Decisões de cada item numerado no corpo (Story 2.13). Ausente: um item por decisão. */
  numeracao?: string[][];
  /** Dia (`YYYY-MM-DD`) para o qual a mensagem foi gerada; só sai nesse dia. */
  gerada_em?: string;
  /** Itens (`tipo:id`) de um aviso de discordância à liderança. */
  contestados?: string[];
  /** Versão de regra vigente na geração (Decisão do PO 6). */
  regra_versao_id: string;
  /** Chave para evitar envio duplicado (Decisão do PO 6). */
  chave_idempotencia: string;
}
