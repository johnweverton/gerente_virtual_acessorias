/**
 * Contrato do canal de mensagens (Story 1.5 AC 1, Arq §4.5).
 * O núcleo só conhece esta interface; Zappy (Épico 2) e fakes plugam aqui.
 */
import type { DataHoraISO, PublicoMensagem } from '#src/domain/index.js';

/** Mensagem a enviar, montada a partir de uma `Mensagem` aprovada do outbox. */
export interface OutboundMessage {
  /** `Mensagem.id` no outbox. */
  mensagemId: string;
  /** Destinatário (no Épico 1, o ID do colaborador). */
  para: string;
  publico: PublicoMensagem;
  /** Corpo já mascarado. */
  corpo: string;
  /** Repassada ao canal para que ele também possa deduplicar. */
  chaveIdempotencia: string;
}

/**
 * Motivo de uma falha de envio (Story 2.1):
 * - `retentavel`: rede, 429 ou 5xx — pode tentar de novo;
 * - `definitiva`: 4xx, destinatário inválido ou resposta sem ID — não adianta repetir;
 * - `janela_24h`: API Oficial com a janela de 24h fechada — só template resolve.
 */
export type MotivoFalhaEnvio = 'retentavel' | 'definitiva' | 'janela_24h';

/** Resultado de `send`: sucesso com ID externo ou falha (a mensagem continua reenviável). */
export type SendResult =
  | { ok: true; externaId: string }
  /** `incerta`: a falha não garante que a mensagem deixou de ser entregue. */
  | { ok: false; erro: string; motivo?: MotivoFalhaEnvio; incerta?: true };

/** Mensagem recebida (resposta de colaborador ou cliente). */
export interface InboundMessage {
  externaId: string;
  de: string;
  texto: string;
  recebidaEm: DataHoraISO;
  /** ID externo da mensagem respondida, quando o canal informa. */
  respostaA: string | null;
}

/** Conversa a consultar por respostas: uma mensagem já enviada e o número de quem a recebeu. */
export interface AlvoResposta {
  externaId: string;
  numero: string;
}

export interface OpcoesRecebidas {
  /** Chamado quando a conversa de um alvo não é localizada; os demais seguem sendo lidos. */
  aoFalhar?: (alvo: AlvoResposta) => void;
}

export interface MessageChannel {
  /** Nome do adaptador (diagnóstico e testes). */
  readonly nome: string;
  send(msg: OutboundMessage): Promise<SendResult>;
  /** Interpreta o payload de webhook; `null` quando não é mensagem reconhecida. */
  parseInbound(payload: unknown): InboundMessage | null;
  /** Fallback por polling, quando o canal não tem webhook. Lê só as conversas dos `alvos`. */
  fetchInbound?(since: Date, alvos: readonly AlvoResposta[], opcoes?: OpcoesRecebidas): Promise<InboundMessage[]>;
}
