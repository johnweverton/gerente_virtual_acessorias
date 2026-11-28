/**
 * Classificação de comentários com o Claude (Story 2.4, FR-4, FR-8, NFR-1, NFR-3, NFR-11).
 *
 * - Roda ANTES do motor de regras (pré-classificação) e entrega um `PrecomputedCommentClassifier`
 *   síncrono: o motor continua determinístico e não muda (Decisão D2 do PM).
 * - O LLM só recebe interações já mascaradas (`texto_mascarado`) e devolve saída estruturada,
 *   validada por schema. Evidência que não existe é descartada; sem evidência válida, o item cai
 *   na heurística do Épico 1 (`origem: 'heuristica'`). Erros de API também caem na heurística.
 * - Cache por SHA-256 (modelo + interações mascaradas) no `kv` do Store: só reclassifica quando
 *   o conteúdo muda.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Colaborador, Interacao } from '#src/domain/index.js';
import { mask as maskPadrao, type Mask } from '#src/privacy/index.js';
import {
  HeuristicCommentClassifier,
  type ClassificacaoComentarios,
  type CommentClassifier,
  type Regras,
  type SituacaoComentario,
} from '#src/rules/index.js';
import type { ChaveValorRepository } from '#src/store/index.js';

/** Schema da saída estruturada do modelo. */
export const SchemaClassificacao = z.object({
  situacao: z.enum(['depende_colega', 'depende_cliente', 'orgao_publico_protocolo', 'nenhuma']),
  quem_trava_id: z.string().nullable(),
  protocolo: z.string().nullable(),
  proxima_data: z.string().nullable(),
  evidencias: z.array(z.string()),
});
export type SaidaModelo = z.infer<typeof SchemaClassificacao>;

/** Entrada de uma chamada ao modelo (texto já mascarado). */
export interface PedidoClassificacao {
  sistema: string;
  usuario: string;
}

/** Resposta de uma chamada ao modelo, independente do SDK. */
export interface RespostaClassificacao {
  /** `null` quando o modelo não produziu saída válida (ex.: recusa). */
  saida: unknown;
  stopReason: string | null;
  tokensEntrada: number;
  tokensSaida: number;
}

/** Função que chama o modelo. Injetável: os testes passam um falso, sem rede. */
export type ChamadaModelo = (pedido: PedidoClassificacao) => Promise<RespostaClassificacao>;

export type OrigemClassificacao = 'llm' | 'cache' | 'heuristica';

export interface ClassificacaoComOrigem extends ClassificacaoComentarios {
  origem: OrigemClassificacao;
  /** Motivo do fallback, quando `origem = 'heuristica'`. */
  motivo?: string;
}

export interface MetricasClassificacao {
  modelo: string;
  itens: number;
  chamadas: number;
  acertosCache: number;
  fallbacks: number;
  tokensEntrada: number;
  tokensSaida: number;
  latenciaMs: number;
}

export interface OpcoesClassificadorLlm {
  chamada: ChamadaModelo;
  modelo: string;
  regras: Regras;
  colaboradores: readonly Colaborador[];
  /** Cache (ex.: `store.kv`). Sem cache, classifica tudo a cada execução. */
  cache?: ChaveValorRepository;
  mask?: Mask;
  /** Chamadas simultâneas ao modelo (padrão 3). */
  paralelismo?: number;
  agora?: () => number;
}

const DATA = /^\d{4}-\d{2}-\d{2}$/u;

/** Prompt de sistema estável (bom para cache de prompt): não depende do item. */
export function promptSistema(regras: Regras): string {
  return [
    'Você analisa os comentários de uma solicitação de um escritório de contabilidade e classifica por que ela está parada.',
    'Responda só com o objeto pedido. Use apenas as informações dos comentários; não invente.',
    '',
    'Situações:',
    '- depende_colega: o responsável registrou que depende de outra pessoa do escritório. Preencha quem_trava_id com o ID desse colega (da lista de colaboradores) quando ele for identificável; senão, null.',
    '- depende_cliente: aguarda documento, informação ou ação do cliente.',
    '- orgao_publico_protocolo: aguarda órgão público (prefeitura, Receita, Junta etc.) e há protocolo ou chamado registrado. Preencha protocolo com o número, se houver.',
    '- nenhuma: nenhuma das anteriores (inclusive quando não há justificativa nos comentários).',
    '',
    'Regras:',
    '- evidencias: IDs dos comentários que sustentam a situação. Use só IDs que aparecem na entrada.',
    '- proxima_data: a próxima data citada para o próximo passo, no formato YYYY-MM-DD, ou null.',
    '- Trechos [REDACTED] são dados sensíveis mascarados: nunca tente reconstruí-los.',
    `- Versão das regras do escritório: ${regras.versao}.`,
  ].join('\n');
}

export function promptUsuario(interacoes: readonly Interacao[], colaboradores: readonly Colaborador[], mask: Mask): string {
  return JSON.stringify({
    colaboradores: colaboradores.map((c) => ({ id: c.id, nome: mask(c.nome) })),
    comentarios: interacoes.map((i) => ({ id: i.id, autor_id: i.autor_id, data: i.criado_em, texto: mask(i.texto_mascarado) })),
  });
}

/** Chave de cache: modelo + interações mascaradas (ordem estável). */
export function chaveCache(modelo: string, interacoes: readonly Interacao[], mask: Mask): string {
  const base = JSON.stringify([modelo, [...interacoes].sort((a, b) => a.id.localeCompare(b.id)).map((i) => [i.id, i.autor_id, i.criado_em, mask(i.texto_mascarado)])]);
  return `classificacao:${createHash('sha256').update(base).digest('hex')}`;
}

/**
 * Valida a saída do modelo contra o schema e contra a entrada.
 * Devolve `null` quando não dá para confiar nela (o item cai no fallback).
 */
export function validarSaida(
  saida: unknown,
  interacoes: readonly Interacao[],
  colaboradores: readonly Colaborador[],
): ClassificacaoComentarios | null {
  const r = SchemaClassificacao.safeParse(saida);
  if (!r.success) return null;
  const ids = new Set(interacoes.map((i) => i.id));
  const evidencias = [...new Set(r.data.evidencias.filter((e) => ids.has(e)))];
  const situacao: SituacaoComentario | null = r.data.situacao === 'nenhuma' ? null : r.data.situacao;
  if (situacao !== null && evidencias.length === 0) return null;
  const resultado: ClassificacaoComentarios = { situacao_sugerida: situacao, evidencias };
  const colaboradoresIds = new Set(colaboradores.map((c) => c.id));
  if (situacao === 'depende_colega' && r.data.quem_trava_id !== null && colaboradoresIds.has(r.data.quem_trava_id)) {
    resultado.quem_trava_id = r.data.quem_trava_id;
  }
  if (situacao === 'orgao_publico_protocolo' && r.data.protocolo !== null && r.data.protocolo.trim() !== '') {
    resultado.protocolo = r.data.protocolo.trim().slice(0, 60);
  }
  if (r.data.proxima_data !== null && DATA.test(r.data.proxima_data)) resultado.proxima_data = r.data.proxima_data;
  return resultado;
}

function ehClassificacao(v: unknown): v is ClassificacaoComentarios {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return Array.isArray(o.evidencias) && (o.situacao_sugerida === null || typeof o.situacao_sugerida === 'string');
}

async function emLotes<T>(itens: readonly T[], limite: number, fn: (item: T) => Promise<void>): Promise<void> {
  let proximo = 0;
  const trabalhadores = Array.from({ length: Math.max(1, Math.min(limite, itens.length)) }, async () => {
    while (proximo < itens.length) {
      const item = itens[proximo++];
      if (item !== undefined) await fn(item);
    }
  });
  await Promise.all(trabalhadores);
}

export class LlmCommentClassifier {
  readonly #o: Required<Omit<OpcoesClassificadorLlm, 'cache'>> & { cache: ChaveValorRepository | undefined };
  readonly #heuristica: HeuristicCommentClassifier;

  constructor(opcoes: OpcoesClassificadorLlm) {
    this.#o = {
      chamada: opcoes.chamada,
      modelo: opcoes.modelo,
      regras: opcoes.regras,
      colaboradores: opcoes.colaboradores,
      cache: opcoes.cache,
      mask: opcoes.mask ?? maskPadrao,
      paralelismo: opcoes.paralelismo ?? 3,
      agora: opcoes.agora ?? (() => Date.now()),
    };
    this.#heuristica = new HeuristicCommentClassifier(opcoes.regras, opcoes.colaboradores);
  }

  /**
   * Classifica as interações de cada solicitação. `interacoes` é a lista completa;
   * o agrupamento é por `solicitacao_id`. Só solicitações com interação vão ao modelo.
   */
  async classificarLote(
    solicitacaoIds: readonly string[],
    interacoes: readonly Interacao[],
  ): Promise<{ resultados: Map<string, ClassificacaoComOrigem>; metricas: MetricasClassificacao }> {
    const inicio = this.#o.agora();
    const porSolicitacao = new Map<string, Interacao[]>();
    for (const i of interacoes) porSolicitacao.set(i.solicitacao_id, [...(porSolicitacao.get(i.solicitacao_id) ?? []), i]);
    const metricas: MetricasClassificacao = {
      modelo: this.#o.modelo,
      itens: 0,
      chamadas: 0,
      acertosCache: 0,
      fallbacks: 0,
      tokensEntrada: 0,
      tokensSaida: 0,
      latenciaMs: 0,
    };
    const resultados = new Map<string, ClassificacaoComOrigem>();
    const sistema = promptSistema(this.#o.regras);
    const alvo = [...new Set(solicitacaoIds)].filter((id) => (porSolicitacao.get(id)?.length ?? 0) > 0);
    metricas.itens = alvo.length;

    await emLotes(alvo, this.#o.paralelismo, async (id) => {
      const lista = porSolicitacao.get(id) ?? [];
      const chave = chaveCache(this.#o.modelo, lista, this.#o.mask);
      const emCache = await this.#o.cache?.obter(chave);
      if (ehClassificacao(emCache)) {
        metricas.acertosCache++;
        resultados.set(id, { ...emCache, origem: 'cache' });
        return;
      }
      const fallback = (motivo: string) => {
        metricas.fallbacks++;
        resultados.set(id, { ...this.#heuristica.classificar(lista), origem: 'heuristica', motivo });
      };
      let resposta: RespostaClassificacao;
      try {
        metricas.chamadas++;
        resposta = await this.#o.chamada({ sistema, usuario: promptUsuario(lista, this.#o.colaboradores, this.#o.mask) });
      } catch (erro) {
        fallback(this.#o.mask(erro instanceof Error ? `${erro.name}: ${erro.message}` : String(erro)).slice(0, 200));
        return;
      }
      metricas.tokensEntrada += resposta.tokensEntrada;
      metricas.tokensSaida += resposta.tokensSaida;
      if (resposta.stopReason === 'refusal') {
        fallback('recusa do modelo');
        return;
      }
      const valida = validarSaida(resposta.saida, lista, this.#o.colaboradores);
      if (valida === null) {
        fallback('saída inválida ou sem evidência');
        return;
      }
      resultados.set(id, { ...valida, origem: 'llm' });
      await this.#o.cache?.salvar(chave, valida);
    });

    metricas.latenciaMs = this.#o.agora() - inicio;
    return { resultados, metricas };
  }
}

/**
 * Classificador síncrono com os resultados pré-calculados (compatível com o motor do Épico 1).
 * Solicitação sem resultado usa a heurística.
 */
export class PrecomputedCommentClassifier implements CommentClassifier {
  readonly #resultados: ReadonlyMap<string, ClassificacaoComentarios>;
  readonly #heuristica: CommentClassifier;

  constructor(resultados: ReadonlyMap<string, ClassificacaoComentarios>, heuristica: CommentClassifier) {
    this.#resultados = resultados;
    this.#heuristica = heuristica;
  }

  classificar(interacoes: readonly Interacao[]): ClassificacaoComentarios {
    const id = interacoes[0]?.solicitacao_id;
    const r = id === undefined ? undefined : this.#resultados.get(id);
    if (r === undefined) return this.#heuristica.classificar(interacoes);
    const { situacao_sugerida, evidencias, quem_trava_id, protocolo, proxima_data } = r as ClassificacaoComOrigem;
    const limpo: ClassificacaoComentarios = { situacao_sugerida, evidencias: [...evidencias] };
    if (quem_trava_id !== undefined) limpo.quem_trava_id = quem_trava_id;
    if (protocolo !== undefined) limpo.protocolo = protocolo;
    if (proxima_data !== undefined) limpo.proxima_data = proxima_data;
    return limpo;
  }
}
