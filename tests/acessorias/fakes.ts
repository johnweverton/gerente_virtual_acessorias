import type { FetchLike, RequestInitLike, ResponseLike } from '#src/acessorias/client.js';

/** Relógio falso: `sleep` avança o relógio, sem timers reais. */
export function fakeClock(inicio = 0): {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  sleeps: number[];
  advance: (ms: number) => void;
} {
  let t = inicio;
  const sleeps: number[] = [];
  return {
    now: () => t,
    sleep: (ms) => {
      sleeps.push(ms);
      t += ms;
      return Promise.resolve();
    },
    sleeps,
    advance: (ms) => {
      t += ms;
    },
  };
}

export type FakeReply = { status?: number; body?: unknown; raw?: string } | Error;

export interface FakeCall {
  url: string;
  init: RequestInitLike;
}

/** `fetch` falso com fila de respostas; sem resposta na fila devolve lista vazia. */
export function fakeFetch(respostas: FakeReply[]): { fetch: FetchLike; calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  const fila = [...respostas];
  const fetch: FetchLike = (url, init) => {
    calls.push({ url, init });
    const r = fila.shift() ?? { body: [] };
    if (r instanceof Error) return Promise.reject(r);
    const status = r.status ?? 200;
    const texto = r.raw ?? (r.body === undefined ? '' : JSON.stringify(r.body));
    const resposta: ResponseLike = {
      status,
      ok: status >= 200 && status < 300,
      text: () => Promise.resolve(texto),
    };
    return Promise.resolve(resposta);
  };
  return { fetch, calls };
}
