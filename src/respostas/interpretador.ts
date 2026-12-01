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
const CITACAO = new RegExp(String.raw`\bite(?:m|ns)\s*(?:n[o.]*\s*|#\s*)?(${NUMERO}(?:${SEPARADOR}${NUMERO})*)`, 'gu');
const INTERVALO = /(\d+)(?:-|\s*(?:\ba\b|\bate\b)\s*(?:o\s+)?(?:(?:item|itens)\s+)?)(?=(\d+))/gu;
const MAIOR_INTERVALO = 50;

const ORDINAIS: Record<string, number> = { primeiro: 1, segundo: 2, terceiro: 3, quarto: 4 };
const CARDINAIS: Record<string, number> = { um: 1, dois: 2, tres: 3, quatro: 4 };
/** Número solto (só 1 a 4, os exibidos) no começo ou depois de artigo: "2 nao procede", "discordo do 2". */
const SOLTO = /(?:^|\b(?:o|os|do|dos|no|nos|numero)\s+)([1-4](?:\s*(?:,|\be\b)\s*(?:o\s+)?[1-4])*)(?=\s*(?:$|[,.;!]|nao\b|esta\b|estao\b|ja\b))/gu;

/** Reescreve ordinais e números por extenso como "item N". */
function padronizarCitacoes(t: string): string {
  return t
    .replace(/\b(primeiro|segundo|terceiro|quarto)\s+item\b/gu, (_, o: string) => `item ${ORDINAIS[o] ?? 0}`)
    .replace(/\bo\s+(primeiro|segundo|terceiro|quarto)\b(?=\s*(?:$|[,.;!]|nao\b|esta\b|ja\b))/gu, (_, o: string) => `item ${ORDINAIS[o] ?? 0}`)
    .replace(/(?<![\d/])(\d{1,2})\s*(?:º|°|o\b)?\s+item\b/gu, 'item $1')
    .replace(/\bitem\s+(um|dois|tres|quatro)\b/gu, (_, c: string) => `item ${CARDINAIS[c] ?? 0}`);
}

/** Números de item citados no texto normalizado: "item 2", "itens 1 e 3", "o primeiro", "2 nao procede". */
export function extrairItens(textoNormalizado: string): number[] {
  const texto = padronizarCitacoes(textoNormalizado);
  const itens = new Set<number>();
  let citacoes = [...texto.matchAll(CITACAO)];
  if (citacoes.length === 0) citacoes = [...texto.matchAll(SOLTO)];
  for (const [, trecho = ''] of citacoes) {
    for (const n of trecho.match(/\d+/gu) ?? []) itens.add(Number(n));
    for (const [, de, ate] of trecho.matchAll(INTERVALO)) {
      const fim = Math.min(Number(ate), Number(de) + MAIOR_INTERVALO);
      for (let n = Number(de); n <= fim; n++) itens.add(n);
    }
  }
  return [...itens].sort((a, b) => a - b);
}

export class HeuristicReplyInterpreter implements ReplyInterpreter {
  interpretar(texto: string, hoje: string): Promise<Interpretacao> {
    const t = normalizarTexto(texto);
    if (t === '') return Promise.resolve({ intencao: 'duvida' });
    const itens = extrairItens(t);
    if (contemTermo(t, DISCORDA)) {
      return Promise.resolve(itens.length === 0 ? { intencao: 'discorda' } : { intencao: 'discorda', itens });
    }
    // Item citado e dado como resolvido, ainda cobrado: suspende e vai à validação do gestor (RESP-002).
    // Pergunta sobre um item ("o item 2 está pronto?") não é contestação.
    const resolvido = (): Promise<Interpretacao> => {
      if (itens.length === 0) return Promise.resolve({ intencao: 'ja_resolvi' });
      return Promise.resolve(t.includes('?') ? { intencao: 'duvida' } : { intencao: 'discorda', itens });
    };
    const negado = /\bnao\s+(?:ja\s+)?(?:resolvi|fiz|enviei|paguei|conclui|finalizei)\b/u.test(t);
    if (!negado && contemTermo(t, JA_RESOLVI_FORTE)) return resolvido();
    const data = extrairData(t, hoje);
    if (data !== null) return Promise.resolve({ intencao: 'nova_data', novaData: data });
    if (!negado && contemTermo(t, JA_RESOLVI_FRACO)) return resolvido();
    if (t.includes('?')) return Promise.resolve({ intencao: 'duvida' });
    if (contemTermo(t, CONCORDA)) return Promise.resolve({ intencao: 'concorda' });
    return Promise.resolve({ intencao: 'duvida' });
  }
}
