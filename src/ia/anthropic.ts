/**
 * Adaptador do SDK oficial da Anthropic para o classificador (Story 2.4).
 * Isolado aqui para que o resto do código (e os testes) não dependa do SDK.
 *
 * - Saída estruturada com `betaZodOutputFormat` em `client.beta.messages.parse`.
 * - Fallback de recusa no servidor (`fallbacks: 'default'`, beta `server-side-fallback-2026-07-01`):
 *   se o modelo recusar por política, a API reexecuta o pedido num modelo adequado.
 * - Classificação é tarefa simples: esforço `low` (o modelo padrão, Opus 5.5, não permite
 *   desligar o raciocínio; o esforço é o controle de custo).
 */
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { SchemaClassificacao, type ChamadaModelo } from './classificador-llm.js';

export const MODELO_PADRAO = 'claude-opus-5-5';

export class AnthropicConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AnthropicConfigError';
  }
}

/** Subconjunto do cliente usado aqui (permite um falso nos testes). */
export interface ClienteParse {
  beta: { messages: { parse: Anthropic['beta']['messages']['parse'] } };
}

export interface OpcoesChamadaAnthropic {
  modelo?: string;
  /** Tempo máximo por requisição, em ms (padrão 60 s). */
  timeoutMs?: number;
}

export function criarChamadaAnthropic(cliente: ClienteParse, opcoes: OpcoesChamadaAnthropic = {}): ChamadaModelo {
  const modelo = opcoes.modelo ?? MODELO_PADRAO;
  const timeout = opcoes.timeoutMs ?? 60_000;
  return async ({ sistema, usuario }) => {
    const r = await cliente.beta.messages.parse(
      {
        model: modelo,
        max_tokens: 2048,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        system: [{ type: 'text', text: sistema, cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content: usuario }],
        output_config: { effort: 'low', format: betaZodOutputFormat(SchemaClassificacao) },
      },
      { timeout },
    );
    return {
      saida: r.parsed_output ?? null,
      stopReason: r.stop_reason ?? null,
      tokensEntrada: r.usage.input_tokens + (r.usage.cache_read_input_tokens ?? 0) + (r.usage.cache_creation_input_tokens ?? 0),
      tokensSaida: r.usage.output_tokens,
    };
  };
}

/**
 * Cria a chamada a partir do ambiente. A chave vem só de `ANTHROPIC_API_KEY`
 * (NFR-4); o modelo, de `ANTHROPIC_MODEL` (padrão `claude-opus-5-5`).
 */
export function chamadaAnthropicDoAmbiente(env: Readonly<Record<string, string | undefined>>): { chamada: ChamadaModelo; modelo: string } {
  const chave = (env.ANTHROPIC_API_KEY ?? '').trim();
  if (chave === '') throw new AnthropicConfigError('ANTHROPIC_API_KEY ausente: defina-a no .env para usar --classificador llm.');
  const modelo = (env.ANTHROPIC_MODEL ?? '').trim() || MODELO_PADRAO;
  const cliente = new Anthropic({ apiKey: chave, maxRetries: 2 });
  return { chamada: criarChamadaAnthropic(cliente, { modelo }), modelo };
}
