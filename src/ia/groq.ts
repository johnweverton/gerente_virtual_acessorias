/**
 * Adaptador da Groq (API compatível com a da OpenAI) para o classificador (Story 3.1).
 * Usa o `fetch` direto, sem SDK. Só recebe comentários já mascarados.
 */
import { z } from 'zod';
import { SchemaClassificacao, type ChamadaModelo } from './classificador-llm.js';

export const MODELO_PADRAO_GROQ = 'openai/gpt-oss-120b';
const URL_GROQ = 'https://api.groq.com/openai/v1/chat/completions';

export type FetchGroq = (
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string },
) => Promise<{ readonly status: number; readonly ok: boolean; text(): Promise<string> }>;

export class GroqError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GroqError';
  }
}

interface RespostaGroq {
  choices?: { message?: { content?: string | null }; finish_reason?: string | null }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

export interface OpcoesChamadaGroq {
  chave: string;
  modelo?: string;
  fetch?: FetchGroq;
  /** Espera entre tentativas após 429/5xx, em ms (injetável nos testes). */
  esperar?: (ms: number) => Promise<void>;
}

export function criarChamadaGroq(o: OpcoesChamadaGroq): ChamadaModelo {
  const modelo = o.modelo ?? MODELO_PADRAO_GROQ;
  const buscar: FetchGroq = o.fetch ?? ((url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(60_000) }));
  const esperar = o.esperar ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const schema: Record<string, unknown> = { ...z.toJSONSchema(SchemaClassificacao) };
  delete schema.$schema;
  return async ({ sistema, usuario }) => {
    const body = JSON.stringify({
      model: modelo,
      temperature: 0,
      max_completion_tokens: 2048,
      messages: [
        { role: 'system', content: sistema },
        { role: 'user', content: usuario },
      ],
      response_format: { type: 'json_schema', json_schema: { name: 'classificacao', strict: true, schema } },
    });
    const headers = { authorization: `Bearer ${o.chave}`, 'content-type': 'application/json' };
    let r = await buscar(URL_GROQ, { method: 'POST', headers, body });
    for (let tentativa = 1; tentativa < 3 && (r.status === 429 || r.status >= 500); tentativa++) {
      await esperar(tentativa * 5_000);
      r = await buscar(URL_GROQ, { method: 'POST', headers, body });
    }
    // O corpo do erro pode repetir o pedido: não vai para a mensagem.
    if (!r.ok) throw new GroqError(`Groq respondeu ${r.status}.`);
    const json = JSON.parse(await r.text()) as RespostaGroq;
    const escolha = json.choices?.[0];
    let saida: unknown = null;
    try {
      saida = JSON.parse(escolha?.message?.content ?? '') as unknown;
    } catch {
      // saída fora do formato: o classificador cai na heurística
    }
    return {
      saida,
      stopReason: escolha?.finish_reason ?? null,
      tokensEntrada: json.usage?.prompt_tokens ?? 0,
      tokensSaida: json.usage?.completion_tokens ?? 0,
    };
  };
}
