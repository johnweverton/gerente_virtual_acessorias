import { describe, expect, it, vi } from 'vitest';
import { MODULO as acessorias } from '#src/acessorias/index.js';
import { main, MODULO as cli } from '#src/cli/index.js';
import { SITUACOES, STATUS_MENSAGEM } from '#src/domain/index.js';
import { MODULO as messaging } from '#src/messaging/index.js';
import { MODULO as privacy } from '#src/privacy/index.js';
import { MODULO as rules } from '#src/rules/index.js';

describe('fumaça: módulos de src/ importáveis via #src/*', () => {
  it('carrega todos os módulos', () => {
    expect([acessorias, rules, privacy, messaging, cli]).toEqual([
      'acessorias',
      'rules',
      'privacy',
      'messaging',
      'cli',
    ]);
  });

  it('domínio expõe as 8 situações e os 8 status do outbox', () => {
    expect(SITUACOES).toHaveLength(8);
    expect(new Set(SITUACOES).size).toBe(8);
    expect(STATUS_MENSAGEM).toEqual([
      'rascunho',
      'aprovada',
      'enviada',
      'entregue',
      'lida',
      'respondida',
      'descartada',
      'falhou',
    ]);
  });

  it('CLI responde ao --help sem erro', async () => {
    const stdout = vi.fn();
    expect(await main(['--help'], { stdout, stderr: vi.fn() })).toBe(0);
    expect(stdout).toHaveBeenCalledOnce();
  });
});
