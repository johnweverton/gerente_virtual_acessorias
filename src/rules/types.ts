/** Tipos do motor de regras (Story 1.3). */
import type { Interacao, ItemTipo, Situacao } from '#src/domain/index.js';

/** Situações que o classificador de comentários pode sugerir. */
export type SituacaoComentario = Extract<Situacao, 'depende_colega' | 'depende_cliente' | 'orgao_publico_protocolo'>;

/** Arquivo de regras versionado (CON-14: valores provisórios até decisão do gestor). */
export interface Regras {
  versao: string;
  autor: string;
  motivo: string;
  /** `YYYY-MM-DD`. */
  vigente_desde: string;
  provisorio: boolean;
  observacoes?: string[];
  parametros: {
    /** Dias corridos sem comentário para `parada` (e janela de `acompanhada`). */
    N: number;
    /** Cobranças sem movimento para `sem_retorno`. */
    K: number;
    grave: {
      /** Dias de atraso a partir dos quais o item é `grave`. */
      dias_atraso: number;
    };
  };
  /**
   * Status que tornam o item encerrado (concluído/cancelado) e fora da elegibilidade.
   * Comparação sem acentos e sem diferenciar maiúsculas. Valores provisórios (R1).
   */
  status_encerrados: {
    /** Marca obrigatória, por exemplo "formato não confirmado — ...". */
    formato: string;
    solicitacao: string[];
    processo: string[];
  };
  precedencia: {
    /** Marca obrigatória, por exemplo "provisória — confirmar com o gestor". */
    status: string;
    /** Todas as 8 situações, da maior para a menor precedência. */
    ordem: Situacao[];
  };
  palavras_chave: {
    depende_cliente: string[];
    orgao_publico: {
      protocolo: string[];
      orgaos: string[];
    };
    /** Gatilhos que, junto com o nome de um colega cadastrado, indicam `depende_colega`. */
    depende_colega: string[];
  };
}

/** Estado explícito de entrada por item (Decisão do PO 1). */
export interface EstadoItem {
  itemTipo: ItemTipo;
  itemId: string;
  vezesCobrado: number;
  /** `YYYY-MM-DD` ou `null`. */
  ultimaCobrancaEm: string | null;
  discordanciaAberta: boolean;
  /** Discordância aceita pelo gestor: sem cobrança até `ate` (`null` = até ser reaberta). */
  dispensa?: { ate: string | null };
}

/** Item fora da cobrança em `hoje`: discordância aberta ou dispensa vigente. */
export function itemSuspenso(estado: EstadoItem, hoje: string): boolean {
  return estado.discordanciaAberta || (estado.dispensa !== undefined && (estado.dispensa.ate === null || hoje <= estado.dispensa.ate));
}

/** Saída do classificador; mesma forma prevista para o LLM (Arq §4.3). */
export interface ClassificacaoComentarios {
  situacao_sugerida: SituacaoComentario | null;
  quem_trava_id?: string;
  protocolo?: string;
  /** `YYYY-MM-DD`. */
  proxima_data?: string;
  /** IDs das interações usadas como evidência. */
  evidencias: string[];
}

export interface CommentClassifier {
  classificar(interacoes: readonly Interacao[]): ClassificacaoComentarios;
}
