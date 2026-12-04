/**
 * Pré-classificação com o Claude para o CLI (Story 2.4 AC 7 e 9). Carregado por import dinâmico
 * só quando `--classificador llm` é pedido; o caminho padrão continua sem rede.
 */
import type { Colaborador, Interacao, Solicitacao } from '#src/domain/index.js';
import {
  LlmCommentClassifier,
  PrecomputedCommentClassifier,
  chamadaAnthropicDoAmbiente,
  criarChamadaGroq,
  MODELO_PADRAO_GROQ,
  type ChamadaModelo,
} from '#src/ia/index.js';
import type { Mask } from '#src/privacy/index.js';
import { HeuristicCommentClassifier, isElegivel, type CommentClassifier, type Regras } from '#src/rules/index.js';
import type { ChaveValorRepository } from '#src/store/index.js';

export interface ContextoClassificacao {
  env: Readonly<Record<string, string | undefined>>;
  regras: Regras;
  mask: Mask;
  /** Chamada injetada (testes); sem ela, usa o SDK com `ANTHROPIC_API_KEY`. */
  chamada?: ChamadaModelo;
  modelo?: string;
  cache?: ChaveValorRepository;
  /** Avisos para o stderr (ex.: chave ausente → heurística). */
  avisar: (texto: string) => void;
}

export type PreClassificador = (dados: {
  /** Data de referência (`YYYY-MM-DD`): só solicitações elegíveis nessa data vão ao modelo. */
  hoje: string;
  solicitacoes: readonly Solicitacao[];
  interacoes: readonly Interacao[];
  colaboradores: readonly Colaborador[];
}) => Promise<{ classificador: CommentClassifier; resumo: Record<string, string | number> }>;

/** Com `GROQ_API_KEY`, usa a Groq; senão, a Anthropic (Story 3.1). */
function chamadaDoAmbiente(env: Readonly<Record<string, string | undefined>>): { chamada: ChamadaModelo; modelo: string } {
  const chave = (env.GROQ_API_KEY ?? '').trim();
  if (chave === '') return chamadaAnthropicDoAmbiente(env);
  const modelo = (env.GROQ_MODEL ?? '').trim() || MODELO_PADRAO_GROQ;
  return { chamada: criarChamadaGroq({ chave, modelo }), modelo };
}

/** Monta o pré-classificador; `undefined` quando não há chave (o CLI segue com a heurística). */
export function preClassificadorLlm(ctx: ContextoClassificacao): PreClassificador | undefined {
  let chamada = ctx.chamada;
  let modelo = ctx.modelo ?? 'injetado';
  if (chamada === undefined) {
    try {
      ({ chamada, modelo } = chamadaDoAmbiente(ctx.env));
    } catch (erro) {
      ctx.avisar(`gerente-virtual: aviso: ${erro instanceof Error ? erro.message : String(erro)} Seguindo com a heurística.\n`);
      return undefined;
    }
  }
  const chamadaFinal = chamada;
  return async ({ hoje, solicitacoes, interacoes, colaboradores }) => {
    // CUSTO-001: só vai ao modelo o que o motor pode cobrar (atrasado ou sem prazo, não encerrado).
    const elegiveis = solicitacoes.filter((s) => isElegivel(s, hoje, ctx.regras.status_encerrados.solicitacao));
    const llm = new LlmCommentClassifier({
      chamada: chamadaFinal,
      modelo,
      regras: ctx.regras,
      colaboradores,
      mask: ctx.mask,
      ...(ctx.cache === undefined ? {} : { cache: ctx.cache }),
    });
    const { resultados, metricas } = await llm.classificarLote(
      elegiveis.map((s) => s.id),
      interacoes,
    );
    const classificador = new PrecomputedCommentClassifier(resultados, new HeuristicCommentClassifier(ctx.regras, colaboradores));
    return {
      classificador,
      resumo: {
        tipo: 'llm',
        modelo: metricas.modelo,
        itens: metricas.itens,
        chamadas: metricas.chamadas,
        cache: metricas.acertosCache,
        fallbacks: metricas.fallbacks,
        tokens_entrada: metricas.tokensEntrada,
        tokens_saida: metricas.tokensSaida,
      },
    };
  };
}
