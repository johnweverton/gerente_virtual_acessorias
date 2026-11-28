/**
 * Setup global do vitest: rede proibida nos testes (EPIC §3).
 * Qualquer chamada ao `fetch` global lança erro explícito; clientes HTTP
 * devem receber `fetch` injetado (fake) nos testes.
 */
export const NETWORK_BLOCKED_MESSAGE = 'Rede bloqueada nos testes: injete um fetch falso.';

function blockedFetch(input: unknown): never {
  const alvo = typeof input === 'string' ? input : input instanceof URL ? input.href : 'requisição';
  throw new Error(`${NETWORK_BLOCKED_MESSAGE} (alvo: ${alvo})`);
}

globalThis.fetch = blockedFetch;
