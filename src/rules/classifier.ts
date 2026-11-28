/**
 * `HeuristicCommentClassifier` (AC 2 e 3): classificação provisória por palavras-chave
 * lidas do arquivo de regras, com a mesma forma de saída prevista para o LLM (Arq §4.3).
 * Função pura: sem I/O nem relógio.
 */
import { normalizeDate } from '#src/acessorias/dates.js';
import type { Colaborador, Interacao } from '#src/domain/index.js';
import type { ClassificacaoComentarios, CommentClassifier, Regras, SituacaoComentario } from './types.js';

/** Minúsculas, sem acentos e com espaços colapsados. */
export function normalizarTexto(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function escapar(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function contemTermo(textoNormalizado: string, termo: string): boolean {
  const t = normalizarTexto(termo);
  if (t === '') return false;
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapar(t)}(?:$|[^\\p{L}\\p{N}])`, 'u').test(textoNormalizado);
}

const PROTOCOLO_NUMERO =
  /protocol(?:o|ado)\s*(?:(?:n[º°o]?|numero|número)\.?\s*)?[:#]?\s*([A-Za-z0-9./-]*\d[A-Za-z0-9./-]*)/iu;
const DATA_CITADA = /\b(\d{2}\/\d{2}\/\d{4}|\d{4}-\d{2}-\d{2})\b/g;

function extrairProtocolo(texto: string): string | null {
  const m = PROTOCOLO_NUMERO.exec(texto);
  const numero = m?.[1]?.replace(/[./-]+$/, '');
  return numero === undefined || numero === '' ? null : numero;
}

function extrairData(texto: string): string | null {
  for (const m of texto.matchAll(DATA_CITADA)) {
    const data = normalizeDate(m[1]);
    if (data !== null) return data;
  }
  return null;
}

interface Candidato {
  id: string;
  nomes: string[];
}

function ordenarCronologico(interacoes: readonly Interacao[]): Interacao[] {
  return [...interacoes].sort((a, b) =>
    a.criado_em === b.criado_em ? a.id.localeCompare(b.id) : a.criado_em.localeCompare(b.criado_em),
  );
}

export class HeuristicCommentClassifier implements CommentClassifier {
  readonly #regras: Regras;
  readonly #candidatos: Candidato[];

  constructor(regras: Regras, colaboradores: readonly Colaborador[]) {
    this.#regras = regras;
    const primeiros = new Map<string, number>();
    for (const c of colaboradores) {
      const primeiro = normalizarTexto(c.nome).split(' ')[0] ?? '';
      primeiros.set(primeiro, (primeiros.get(primeiro) ?? 0) + 1);
    }
    // Nome completo sempre; primeiro nome só se for único entre os cadastrados.
    this.#candidatos = colaboradores.map((c) => {
      const completo = normalizarTexto(c.nome);
      const primeiro = completo.split(' ')[0] ?? '';
      const nomes = [completo];
      if (primeiro !== completo && primeiro.length >= 3 && primeiros.get(primeiro) === 1) nomes.push(primeiro);
      return { id: c.id, nomes };
    });
  }

  /** Colega cadastrado citado no texto (exceto o próprio autor), ou `null`. */
  #colegaCitado(texto: string, autorId: string | null): string | null {
    const pc = this.#regras.palavras_chave;
    if (!pc.depende_colega.some((g) => contemTermo(texto, g))) return null;
    const achado = this.#candidatos.find(
      (c) => c.id !== autorId && c.nomes.some((n) => contemTermo(texto, n)),
    );
    return achado?.id ?? null;
  }

  classificar(interacoes: readonly Interacao[]): ClassificacaoComentarios {
    const pc = this.#regras.palavras_chave;
    const evidencias: Record<SituacaoComentario, string[]> = {
      depende_colega: [],
      depende_cliente: [],
      orgao_publico_protocolo: [],
    };
    let quemTrava: string | null = null;
    let protocolo: string | null = null;
    let proximaData: string | null = null;

    for (const i of ordenarCronologico(interacoes)) {
      const texto = normalizarTexto(i.texto_mascarado);
      if (pc.depende_cliente.some((k) => contemTermo(texto, k))) evidencias.depende_cliente.push(i.id);
      if (
        pc.orgao_publico.protocolo.some((k) => contemTermo(texto, k)) &&
        pc.orgao_publico.orgaos.some((k) => contemTermo(texto, k))
      ) {
        evidencias.orgao_publico_protocolo.push(i.id);
        protocolo = extrairProtocolo(i.texto_mascarado) ?? protocolo;
      }
      const colega = this.#colegaCitado(texto, i.autor_id);
      if (colega !== null) {
        evidencias.depende_colega.push(i.id);
        quemTrava = colega; // o mais recente prevalece
      }
      proximaData = extrairData(i.texto_mascarado) ?? proximaData;
    }

    const sugerida =
      (this.#regras.precedencia.ordem.find(
        (s) => s in evidencias && evidencias[s as SituacaoComentario].length > 0,
      ) as SituacaoComentario | undefined) ?? null;

    return {
      situacao_sugerida: sugerida,
      ...(sugerida === 'depende_colega' && quemTrava !== null ? { quem_trava_id: quemTrava } : {}),
      ...(protocolo === null ? {} : { protocolo }),
      ...(proximaData === null ? {} : { proxima_data: proximaData }),
      evidencias: sugerida === null ? [] : evidencias[sugerida],
    };
  }
}
