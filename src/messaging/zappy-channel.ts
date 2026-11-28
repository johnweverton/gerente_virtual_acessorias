/**
 * ============================================================================
 * ZappyChannel PROVISÓRIO — PENDENTE-SPIKE (CON-9, risco R4, story 2.1)
 * ============================================================================
 * O contrato real da API do Zappy Contábil é desconhecido até o spike da story 2.1.
 * Tudo que não está confirmado leva o marcador literal `PENDENTE-SPIKE`.
 * NÃO é usado pelo CLI no Épico 1 e só é testado com `fetch` falso.
 *
 * Confirmado (Arq §4.5 / PRD): variáveis `ZAPPY_SUBDOMINIO` e `ZAPPY_API_KEY`;
 * URL base `https://api-{subdominio}.zapcontabil.chat`.
 */
import type { InboundMessage, MessageChannel, OutboundMessage, SendResult } from './channel.js';

/** Subconjunto de `Response` usado pelo adaptador (facilita fakes). */
export interface ZappyResponseLike {
  readonly status: number;
  readonly ok: boolean;
  text(): Promise<string>;
}

export interface ZappyRequestInit {
  method: 'POST';
  headers: Record<string, string>;
  body: string;
}

export type ZappyFetch = (url: string, init: ZappyRequestInit) => Promise<ZappyResponseLike>;

export interface ZappyConfig {
  subdominio: string;
  apiKey: string;
  /** Obrigatório: o adaptador nunca usa o `fetch` global implicitamente. */
  fetch: ZappyFetch;
}

/** Configuração ausente ou inválida. A mensagem nunca contém a chave. */
export class ZappyConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZappyConfigError';
  }
}

/** PENDENTE-SPIKE: caminho do endpoint de envio de texto. */
export const ZAPPY_PATH_ENVIO = '/api/messages/send';

const MARCADOR = '[REDACTED]';

export function zappyBaseUrl(subdominio: string): string {
  const s = subdominio.trim();
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(s)) {
    throw new ZappyConfigError('ZAPPY_SUBDOMINIO inválido: use apenas letras, números e hífen.');
  }
  return `https://api-${s.toLowerCase()}.zapcontabil.chat`;
}

export class ZappyChannel implements MessageChannel {
  readonly nome = 'zappy';
  readonly baseUrl: string;
  readonly #apiKey: string;
  readonly #fetch: ZappyFetch;

  constructor(config: ZappyConfig) {
    if (config.apiKey.trim() === '') throw new ZappyConfigError('ZAPPY_API_KEY ausente ou vazia.');
    this.baseUrl = zappyBaseUrl(config.subdominio);
    this.#apiKey = config.apiKey.trim();
    this.#fetch = config.fetch;
  }

  /** Lê `ZAPPY_SUBDOMINIO`/`ZAPPY_API_KEY` só aqui (na construção); erro claro se faltar. */
  static doAmbiente(env: Readonly<Record<string, string | undefined>>, fetch: ZappyFetch): ZappyChannel {
    const faltando = ['ZAPPY_SUBDOMINIO', 'ZAPPY_API_KEY'].filter((k) => (env[k] ?? '').trim() === '');
    if (faltando.length > 0) {
      throw new ZappyConfigError(`Variáveis de ambiente ausentes para o Zappy: ${faltando.join(', ')}.`);
    }
    return new ZappyChannel({ subdominio: env.ZAPPY_SUBDOMINIO ?? '', apiKey: env.ZAPPY_API_KEY ?? '', fetch });
  }

  #semSegredo(texto: string): string {
    return texto.split(this.#apiKey).join(MARCADOR);
  }

  async send(msg: OutboundMessage): Promise<SendResult> {
    const url = `${this.baseUrl}${ZAPPY_PATH_ENVIO}`; // PENDENTE-SPIKE: endpoint
    const init: ZappyRequestInit = {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.#apiKey}`, // PENDENTE-SPIKE: esquema de autenticação
        'Content-Type': 'application/json',
        'Idempotency-Key': msg.chaveIdempotencia, // PENDENTE-SPIKE: suporte a idempotência no Zappy
      },
      // PENDENTE-SPIKE: nomes dos campos do payload (número, corpo, departamento do agente)
      body: JSON.stringify({ number: msg.para, body: msg.corpo }),
    };
    let resposta: ZappyResponseLike;
    try {
      resposta = await this.#fetch(url, init);
    } catch (erro) {
      const motivo = erro instanceof Error ? erro.message : String(erro);
      return { ok: false, erro: this.#semSegredo(`Zappy: falha de rede ao enviar (${motivo}).`) };
    }
    const texto = await resposta.text().catch(() => '');
    if (!resposta.ok) {
      return { ok: false, erro: this.#semSegredo(`Zappy: HTTP ${resposta.status} ao enviar.`) };
    }
    // PENDENTE-SPIKE: formato da resposta e nome do campo de ID externo.
    let corpo: unknown;
    try {
      corpo = JSON.parse(texto);
    } catch {
      return { ok: false, erro: 'Zappy: resposta de envio não é JSON (PENDENTE-SPIKE).' };
    }
    const id = typeof corpo === 'object' && corpo !== null ? (corpo as Record<string, unknown>).id : undefined;
    if (typeof id !== 'string' && typeof id !== 'number') {
      return { ok: false, erro: 'Zappy: resposta de envio sem ID externo (PENDENTE-SPIKE).' };
    }
    return { ok: true, externaId: String(id) };
  }

  /** PENDENTE-SPIKE: formato do webhook de mensagens recebidas e validação de assinatura. */
  parseInbound(payload: unknown): InboundMessage | null {
    if (typeof payload !== 'object' || payload === null) return null;
    const p = payload as Record<string, unknown>;
    // PENDENTE-SPIKE: nomes `id`, `from`, `body`, `timestamp`, `quotedId`.
    const { id, from, body, timestamp, quotedId } = p;
    if ((typeof id !== 'string' && typeof id !== 'number') || typeof from !== 'string' || typeof body !== 'string') {
      return null;
    }
    if (typeof timestamp !== 'string' || Number.isNaN(Date.parse(timestamp))) return null;
    return {
      externaId: String(id),
      de: from,
      texto: body,
      recebidaEm: timestamp,
      respostaA: typeof quotedId === 'string' ? quotedId : null,
    };
  }

  // PENDENTE-SPIKE: `fetchInbound` (polling) só existe se o Zappy não tiver webhook; não implementado.
}
