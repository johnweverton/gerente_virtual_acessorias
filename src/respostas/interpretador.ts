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
  /** Números de item citados na resposta (`item 2`), só em `discorda`. */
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
];
/** Conclusão ambígua: perde para uma data futura ("até 05/12 fica pronto"). */
const JA_RESOLVI_FRACO = ['feito', 'pronto', 'tudo certo ja'];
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
const SEPARADOR = String.raw`\s*(?:,|-|\be\b|\ba\b|\bate\b)\s*(?:o\s+)?(?:(?:item|itens)\s+)?`;
const CITACAO = new RegExp(String.raw`\bite(?:m|ns)\s*(?:n[o.]*\s*|#\s*)?(${NUMERO}(?:${SEPARADOR}${NUMERO})*)`, 'gu');
const INTERVALO = /(\d+)\s*(?:-|\ba\b|\bate\b)\s*(?:o\s+)?(?:(?:item|itens)\s+)?(?=(\d+))/gu;
const MAIOR_INTERVALO = 50;

/** Números de item citados no texto normalizado: "item 2", "itens 1 e 3", "itens 1 a 4". */
export function extrairItens(textoNormalizado: string): number[] {
  const itens = new Set<number>();
  for (const [, trecho = ''] of textoNormalizado.matchAll(CITACAO)) {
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
    if (contemTermo(t, DISCORDA)) {
      const itens = extrairItens(t);
      return Promise.resolve(itens.length === 0 ? { intencao: 'discorda' } : { intencao: 'discorda', itens });
    }
    const negado = /\bnao\s+(?:ja\s+)?(?:resolvi|fiz|enviei|paguei|conclui|finalizei)\b/u.test(t);
    if (!negado && contemTermo(t, JA_RESOLVI_FORTE)) return Promise.resolve({ intencao: 'ja_resolvi' });
    const data = extrairData(t, hoje);
    if (data !== null) return Promise.resolve({ intencao: 'nova_data', novaData: data });
    if (!negado && contemTermo(t, JA_RESOLVI_FRACO)) return Promise.resolve({ intencao: 'ja_resolvi' });
    if (t.includes('?')) return Promise.resolve({ intencao: 'duvida' });
    if (contemTermo(t, CONCORDA)) return Promise.resolve({ intencao: 'concorda' });
    return Promise.resolve({ intencao: 'duvida' });
  }
}
