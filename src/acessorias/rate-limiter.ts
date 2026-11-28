/**
 * Limitador de taxa em janela deslizante (Arq §4.1): no máximo `limit`
 * requisições em qualquer intervalo de `windowMs`. Relógio e `sleep` injetáveis.
 * Chamadas concorrentes de `acquire` são serializadas na ordem de chegada.
 */

export type Now = () => number;
export type Sleep = (ms: number) => Promise<void>;

export interface RateLimiterOptions {
  limit?: number;
  windowMs?: number;
  now?: Now;
  sleep?: Sleep;
}

export const DEFAULT_RATE_LIMIT = 90;
export const DEFAULT_WINDOW_MS = 60_000;

export const realSleep: Sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export class SlidingWindowRateLimiter {
  readonly #limit: number;
  readonly #windowMs: number;
  readonly #now: Now;
  readonly #sleep: Sleep;
  readonly #timestamps: number[] = [];
  #queue: Promise<void> = Promise.resolve();

  constructor(options: RateLimiterOptions = {}) {
    const limit = options.limit ?? DEFAULT_RATE_LIMIT;
    const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError(`limit deve ser inteiro >= 1 (recebido: ${limit})`);
    }
    if (!Number.isFinite(windowMs) || windowMs <= 0) {
      throw new RangeError(`windowMs deve ser > 0 (recebido: ${windowMs})`);
    }
    this.#limit = limit;
    this.#windowMs = windowMs;
    this.#now = options.now ?? Date.now;
    this.#sleep = options.sleep ?? realSleep;
  }

  /** Requisições registradas dentro da janela atual. */
  get inWindow(): number {
    this.#prune(this.#now());
    return this.#timestamps.length;
  }

  /** Resolve quando há vaga na janela e registra a requisição. */
  acquire(): Promise<void> {
    const run = this.#queue.then(() => this.#take());
    this.#queue = run.catch(() => undefined);
    return run;
  }

  #prune(t: number): void {
    let oldest = this.#timestamps[0];
    while (oldest !== undefined && oldest <= t - this.#windowMs) {
      this.#timestamps.shift();
      oldest = this.#timestamps[0];
    }
  }

  async #take(): Promise<void> {
    for (;;) {
      const t = this.#now();
      this.#prune(t);
      const oldest = this.#timestamps[0];
      if (oldest === undefined || this.#timestamps.length < this.#limit) {
        this.#timestamps.push(t);
        return;
      }
      await this.#sleep(Math.max(1, oldest + this.#windowMs - t));
    }
  }
}
