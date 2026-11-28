import { describe, expect, it } from 'vitest';
import { NETWORK_BLOCKED_MESSAGE } from './setup/block-network.js';

describe('bloqueio de rede nos testes', () => {
  it('fetch global lança erro explícito', () => {
    expect(() => fetch('https://exemplo.invalid/api')).toThrow(NETWORK_BLOCKED_MESSAGE);
  });

  it('o erro informa o alvo, inclusive para URL', () => {
    expect(() => fetch(new URL('https://exemplo.invalid/x'))).toThrow('https://exemplo.invalid/x');
  });
});
