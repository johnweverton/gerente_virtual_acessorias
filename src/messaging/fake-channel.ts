/** `FakeChannel` (Story 1.5 AC 2): registra chamadas e simula sucesso ou erro, sem rede. */
import type { InboundMessage, MessageChannel, OutboundMessage, SendResult } from './channel.js';

export type ComportamentoFake = 'sucesso' | 'erro' | 'excecao';

export class FakeChannel implements MessageChannel {
  readonly nome = 'fake';
  /** Todas as chamadas a `send`, na ordem. */
  readonly enviadas: OutboundMessage[] = [];
  readonly #fila: ComportamentoFake[] = [];
  #padrao: ComportamentoFake;
  #sequencia = 0;

  constructor(padrao: ComportamentoFake = 'sucesso') {
    this.#padrao = padrao;
  }

  /** Comportamento das próximas chamadas (consumido em ordem; depois vale o padrão). */
  proximas(...comportamentos: ComportamentoFake[]): this {
    this.#fila.push(...comportamentos);
    return this;
  }

  definirPadrao(padrao: ComportamentoFake): this {
    this.#padrao = padrao;
    return this;
  }

  get chamadas(): number {
    return this.enviadas.length;
  }

  send(msg: OutboundMessage): Promise<SendResult> {
    this.enviadas.push(msg);
    const comportamento = this.#fila.shift() ?? this.#padrao;
    if (comportamento === 'excecao') return Promise.reject(new Error('FakeChannel: falha simulada de transporte'));
    if (comportamento === 'erro') return Promise.resolve({ ok: false, erro: 'FakeChannel: erro simulado' });
    this.#sequencia += 1;
    return Promise.resolve({ ok: true, externaId: `fake-${this.#sequencia}` });
  }

  /** Aceita `{ externaId, de, texto, recebidaEm, respostaA? }`; qualquer outra forma → `null`. */
  parseInbound(payload: unknown): InboundMessage | null {
    if (typeof payload !== 'object' || payload === null) return null;
    const p = payload as Record<string, unknown>;
    const { externaId, de, texto, recebidaEm, respostaA } = p;
    if (typeof externaId !== 'string' || typeof de !== 'string' || typeof texto !== 'string' || typeof recebidaEm !== 'string') {
      return null;
    }
    return { externaId, de, texto, recebidaEm, respostaA: typeof respostaA === 'string' ? respostaA : null };
  }
}
