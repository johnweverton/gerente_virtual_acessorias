/**
 * Interpretação da intenção de uma resposta do time (Story 2.5 AC 4, FR-14).
 * Heurística determinística em PT-BR; a interface é assíncrona para permitir um LLM no futuro.
 * Na dúvida, `duvida`: nunca suspende nem encerra a cobrança (risco da story).
 */
import { normalizarTexto } from '#src/rules/index.js';

export type Intencao = 'concorda' | 'discorda' | 'ja_resolvi' | 'nova_data' | 'duvida';

export interface Interpretacao {
  intencao: Intencao;
  /** `YYYY-MM-DD`, só em `nova_data`. */
  novaData?: string;
  /** Resposta ambígua (negação, exceção, número não entendido): nada é suspenso; o gestor decide. */
  revisar?: true;
  /** Números de item citados na resposta (`item 2`), só em `discorda`. Item dado como resolvido conta como contestação. */
  itens?: number[];
}

export interface ReplyInterpreter {
  interpretar(texto: string, hoje: string): Promise<Interpretacao>;
}

const DISCORDA = [
  'discordo',
  'nao concordo',
  'nao procede',
  'nao e meu',
  'nao e minha',
  'nao sou eu',
  'nao sou responsavel',
  'nao sou o responsavel',
  'nao sou a responsavel',
  'esta errado',
  'esta errada',
  'cobranca indevida',
  'indevida',
  'indevido',
  'ja tinha comentado',
  'ja comentei',
  'ja registrei o motivo',
  'nao esta parado',
  'nao esta parada',
  'nao esta atrasado',
  'nao esta atrasada',
  'nao depende de mim',
  'nao procedem',
  'nao sao meus',
  'nao sao minhas',
  'estao errados',
  'estao erradas',
  'cobrancas indevidas',
  'indevidas',
  'indevidos',
  'nao estao parados',
  'nao estao paradas',
  'nao estao atrasados',
  'nao estao atrasadas',
  'nao dependem de mim',
  'nao e comigo',
  'nao e da minha responsabilidade',
  'nao e pendencia minha',
];
/** Valem como contestação só quando há item citado: sem ele, descrevem o motivo do atraso. */
const DISCORDA_COM_ITEM = [
  'nao esta certo',
  'nao esta correto',
  'nao estao certos',
  'nao estao corretos',
  'incorreto',
  'incorreta',
  'incorretos',
  'incorretas',
];
/** Conclusão inequívoca: vale mesmo com uma data citada ("resolvido em 25/11"). */
const JA_RESOLVI_FORTE = [
  'ja resolvi',
  'resolvido',
  'resolvida',
  'ja fiz',
  'ja esta feito',
  'concluido',
  'concluida',
  'conclui',
  'finalizei',
  'finalizado',
  'ja enviei',
  'enviei',
  'anexei',
  'ja paguei',
  'pago',
  'ja foi',
  'resolvidos',
  'resolvidas',
  'concluidos',
  'concluidas',
  'finalizados',
  'finalizadas',
  'ja foram',
];
/** Conclusão ambígua: perde para uma data futura ("até 05/12 fica pronto"). */
const JA_RESOLVI_FRACO = ['feito', 'feitos', 'feitas', 'pronto', 'prontos', 'prontas', 'tudo certo ja'];
const CONCORDA = [
  'ok',
  'certo',
  'combinado',
  'pode deixar',
  'vou resolver',
  'vou fazer',
  'vou ver',
  'vou verificar',
  'beleza',
  'blz',
  'entendido',
  'ciente',
  'sim',
  'tranquilo',
  'farei',
  'estou vendo',
  'ja estou vendo',
  'obrigado',
  'obrigada',
  'valeu',
];

const DIAS_SEMANA: Record<string, number> = {
  domingo: 0,
  segunda: 1,
  terca: 2,
  quarta: 3,
  quinta: 4,
  sexta: 5,
  sabado: 6,
};

function contemTermo(texto: string, termos: readonly string[]): boolean {
  return termos.some((t) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${t.replace(/ /g, '\\s+')}(?:$|[^\\p{L}\\p{N}])`, 'u').test(texto));
}

function somarDias(data: string, dias: number): string {
  const d = new Date(`${data}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

function dataValida(ano: number, mes: number, dia: number): string | null {
  const d = new Date(Date.UTC(ano, mes - 1, dia, 12));
  if (d.getUTCFullYear() !== ano || d.getUTCMonth() !== mes - 1 || d.getUTCDate() !== dia) return null;
  return d.toISOString().slice(0, 10);
}

/** Extrai uma data futura citada: `dd/mm[/aaaa]`, "amanhã", "depois de amanhã", "hoje" ou dia da semana. */
export function extrairData(textoNormalizado: string, hoje: string): string | null {
  const m = /(?:^|[^\d])(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?:$|[^\d])/u.exec(textoNormalizado);
  if (m !== null) {
    const ano = m[3] === undefined ? Number(hoje.slice(0, 4)) : m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    let data = dataValida(ano, Number(m[2]), Number(m[1]));
    // Sem ano: data bem no passado (mais de 60 dias) é do ano seguinte ("10/01" em novembro);
    // data recém-passada ("25/11" no dia 27/11) não é data futura.
    if (data !== null && m[3] === undefined && data < hoje) {
      data = data < somarDias(hoje, -60) ? dataValida(ano + 1, Number(m[2]), Number(m[1])) : null;
    }
    if (data !== null && data >= hoje) return data;
    if (data !== null) return null;
  }
  if (contemTermo(textoNormalizado, ['depois de amanha'])) return somarDias(hoje, 2);
  if (contemTermo(textoNormalizado, ['amanha'])) return somarDias(hoje, 1);
  if (contemTermo(textoNormalizado, ['ate o fim do dia', 'ainda hoje', 'hoje a tarde', 'hoje mesmo'])) return hoje;
  for (const [nome, alvo] of Object.entries(DIAS_SEMANA)) {
    if (contemTermo(textoNormalizado, [nome, `${nome} feira`, `${nome}-feira`])) {
      const atual = new Date(`${hoje}T12:00:00Z`).getUTCDay();
      const delta = (alvo - atual + 7) % 7 || 7;
      return somarDias(hoje, delta);
    }
  }
  return null;
}

const NUMERO = String.raw`\d{1,3}(?![\d/])`;
const SEPARADOR = String.raw`(?:-|\s*(?:,|\be\b|\ba\b|\bate\b)\s*(?:o\s+)?(?:(?:item|itens)\s+)?)`;
const CITACAO = new RegExp(String.raw`\bite(?:m|ns)\s*(?:n[o.]*\s*|#\s*|:\s*)?(${NUMERO}(?:${SEPARADOR}${NUMERO})*)`, 'gu');
const INTERVALO = /(\d+)(?:-|\s*(?:\ba\b|\bate\b)\s*(?:o\s+)?(?:(?:item|itens)\s+)?)(?=(\d+))/gu;
const MAIOR_INTERVALO = 50;

const ORDINAIS: Record<string, number> = { primeir: 1, segund: 2, terceir: 3, quart: 4, quint: 5 };
const CARDINAIS: Record<string, number> = { um: 1, dois: 2, tres: 3, quatro: 4, cinco: 5 };
/** Número solto (um dígito) no começo, depois de pontuação, "#" ou artigo: "a 2 nao procede". */
const SOLTO =
  /(?:(?:^|[.;!:]\s*|#\s*)([1-9](?:\s*(?:,|\be\b)\s*(?:o\s+|a\s+)?[1-9])*)(?![\d/])\s*[º°]?(?=\s*(?:$|[,.;!?)]|-|nao\b|esta\b|estao\b|ja\b|tambem\b))|\b(?:o|a|do|da|no|na|numero)\s+([1-9](?:\s*(?:,|\be\b)\s*(?:o\s+|a\s+)?[1-9])*)(?![\d/])\s*[º°]?(?=\s*(?:$|nao\b|esta\b|estao\b|ja\b|tambem\b)))/gu;

/** Palavras que invertem ou condicionam a lista citada: a leitura automática não é segura. */
const EXCECAO = /\b(?:menos|exceto|salvo|so|somente|apenas|outro|outra|outros|outras|demais|nem|quem disse)\b/u;
/** Número curto solto que pode ser uma citação não entendida (datas e durações ficam de fora). */
const NUMERO_NO_TEXTO = /(?<![\p{L}\d/])\d{1,2}(?![\d/a-zA-ZÀ-ſ])(?!\s*(?:dias?|horas?|mes|meses|vezes)\b)|\b(?:primeir|segund|terceir|quart|quint)[oa]\b/u;
/** Futuro, condição ou andamento: o item citado ainda não está resolvido. */
const ANDAMENTO = /\b(?:sera|serao|vai ser|vao ser|quando|assim que|precisa|precisam|ainda|falta|faltam|quase|andamento|continua|metade|sem|pendente|vou|estou|refaz\w*)\b/u;
/** Diz de quem é o item: o gestor precisa ler. */
const DE_OUTRA_PESSOA = /\b(?:e d[oae]s?|e de|quem cuida|pertence|transferid\w*|passei para|repassei|responsavel e)\b/u;
const NEGACOES = new Set(['nao', 'nunca', 'nem']);

/** Reescreve "pendência", ordinais e números por extenso como "item N". */
function padronizarCitacoes(t: string): string {
  return t
    .replace(/\bpendencias\b/gu, 'itens')
    .replace(/\bpendencia\b/gu, 'item')
    .replace(/\b(primeir|segund|terceir|quart|quint)[oa]\s+item\b/gu, (_, o: string) => `item ${ORDINAIS[o] ?? 0}`)
    .replace(
      /\b[oa]\s+(primeir|segund|terceir|quart|quint)[oa]\b(?=\s*(?:$|[,.;!?]|nao\b|esta\b|ja\b|tambem\b))/gu,
      (_, o: string) => `item ${ORDINAIS[o] ?? 0}`,
    )
    .replace(/(?<![\d/])(\d{1,2})\s*(?:º|°|o\b)?\s+item\b/gu, 'item $1')
    .replace(/\bitem\s+(um|dois|tres|quatro|cinco)\b/gu, (_, c: string) => `item ${CARDINAIS[c] ?? 0}`);
}

function numerosDe(citacoes: readonly RegExpMatchArray[]): number[] {
  const itens = new Set<number>();
  for (const [, primeiro, segundo] of citacoes) {
    const trecho = primeiro ?? segundo ?? '';
    for (const n of trecho.match(/\d+/gu) ?? []) itens.add(Number(n));
    for (const [, de, ate] of trecho.matchAll(INTERVALO)) {
      const fim = Math.min(Number(ate), Number(de) + MAIOR_INTERVALO);
      for (let n = Number(de); n <= fim; n++) itens.add(n);
    }
  }
  return [...itens].sort((a, b) => a - b);
}

/** Números de item citados no texto normalizado: "item 2", "itens 1 e 3", "a segunda", "2 nao procede". */
export function extrairItens(textoNormalizado: string): number[] {
  const texto = padronizarCitacoes(textoNormalizado);
  const citados = [...texto.matchAll(CITACAO)];
  return numerosDe(citados.length > 0 ? citados : [...texto.matchAll(SOLTO)]);
}

/** Algum dos termos aparece negado na mesma oração ("nao foi resolvido", "nao discordo"). */
function negado(texto: string, termos: readonly string[]): boolean {
  return texto.split(/[.;!?,]|\bmas\b|\bporem\b/u).some((oracao) =>
    termos.some((termo) => {
      if (NEGACOES.has(termo.split(' ')[0] ?? '')) return false;
      const achado = new RegExp(`(?:^|[^\\p{L}\\p{N}])${termo.replace(/ /g, '\\s+')}(?:$|[^\\p{L}\\p{N}])`, 'u').exec(oracao);
      return achado !== null && oracao.slice(0, achado.index).trim().split(' ').slice(-5).some((p) => NEGACOES.has(p));
    }),
  );
}

/** A lista de itens não pode ser lida com segurança. */
function ambiguo(original: string, t: string, itens: readonly number[]): boolean {
  if (t.includes('?') || EXCECAO.test(t)) return true;
  const oracoes = original.split(/[.;!?\n]|\bmas\b|\bpor[eé]m\b/iu).map(normalizarTexto);
  if (oracoes.filter((o) => extrairItens(o).length > 0).length > 1) return true;
  if (itens.length === 0) return false;
  const soltos = numerosDe([...padronizarCitacoes(t).matchAll(SOLTO)]);
  return soltos.some((n) => !itens.includes(n)) || (itens.some((n) => n <= 4) && itens.some((n) => n > 9));
}

export class HeuristicReplyInterpreter implements ReplyInterpreter {
  interpretar(texto: string, hoje: string): Promise<Interpretacao> {
    return Promise.resolve(this.#ler(texto, hoje));
  }

  #ler(original: string, hoje: string): Interpretacao {
    const r = this.#intencao(original, hoje);
    if (r.revisar === true || r.intencao === 'discorda') return r;
    const t = normalizarTexto(original);
    const temNumero = extrairItens(t).length > 0 || NUMERO_NO_TEXTO.test(t);
    // Dúvida com número, ou item que é de outra pessoa: nada é suspenso, mas o gestor lê.
    return (r.intencao === 'duvida' && temNumero) || (DE_OUTRA_PESSOA.test(t) && temNumero) ? { ...r, revisar: true } : r;
  }

  #intencao(original: string, hoje: string): Interpretacao {
    const t = normalizarTexto(original);
    if (t === '') return { intencao: 'duvida' };
    const itens = extrairItens(t);
    const revisar: Interpretacao = { intencao: 'duvida', revisar: true };
    const contestacao = (): Interpretacao => (itens.length === 0 ? { intencao: 'discorda' } : { intencao: 'discorda', itens });
    if (contemTermo(t, DISCORDA)) {
      const numeroSemLeitura = itens.length === 0 && NUMERO_NO_TEXTO.test(t);
      return negado(t, DISCORDA) || numeroSemLeitura || ambiguo(original, t, itens) ? revisar : contestacao();
    }
    if (itens.length > 0 && contemTermo(t, DISCORDA_COM_ITEM)) {
      return negado(t, DISCORDA_COM_ITEM) || ambiguo(original, t, itens) || ANDAMENTO.test(t) ? revisar : contestacao();
    }
    // Item citado e dado como resolvido, ainda cobrado: suspende e vai à validação do gestor (RESP-002).
    const resolvido = (): Interpretacao => {
      if (itens.length === 0) return { intencao: 'ja_resolvi' };
      return ambiguo(original, t, itens) || ANDAMENTO.test(t) || /\baguardando\b/u.test(t) ? revisar : contestacao();
    };
    const forteNegado = negado(t, JA_RESOLVI_FORTE);
    if (!forteNegado && contemTermo(t, JA_RESOLVI_FORTE)) return resolvido();
    const data = extrairData(t, hoje);
    if (data !== null) return { intencao: 'nova_data', novaData: data };
    const fracoNegado = negado(t, JA_RESOLVI_FRACO);
    if (!fracoNegado && contemTermo(t, JA_RESOLVI_FRACO)) return resolvido();
    if (!t.includes('?') && !forteNegado && !fracoNegado && !/\b(?:nao|nunca|nem)\b/u.test(t) && contemTermo(t, CONCORDA)) return { intencao: 'concorda' };
    // Citou item e não deu para entender: o gestor lê.
    return itens.length > 0 ? revisar : { intencao: 'duvida' };
  }
}
