/**
 * Layout das mensagens no WhatsApp (Story 2.13): `*negrito*`, `_itálico_`, um bloco por assunto,
 * sem recuo (a fonte proporcional não alinha espaços). Pendências repetidas (mesma empresa, assunto,
 * passo e ação) viram um bloco numerado só.
 */

export interface ItemExibido {
  empresa: string;
  assunto: string;
  passo: string | null;
  /** `YYYY-MM-DD` ou `null`/ausente. */
  prazo?: string | null;
  diasAtraso?: number | null;
  acao?: string;
}

const MAX_PRAZOS = 4;

/** `YYYY-MM-DD` → `dd/mm/aaaa`. */
export function dataBr(iso: string): string {
  const [a, m, d] = iso.slice(0, 10).split('-');
  return `${d ?? ''}/${m ?? ''}/${a ?? ''}`;
}

export function plural(n: number, singular: string, pluralTxt: string): string {
  return `${n} ${n === 1 ? singular : pluralTxt}`;
}

export function primeiroNome(nome: string): string {
  return nome.trim().split(/\s+/u)[0] ?? nome;
}

/** Texto vindo da API: sem marcadores do WhatsApp nem pontuação solta no começo. */
function limpo(texto: string): string {
  return texto.replace(/\*/gu, '').replace(/^[\s.\-–—]+/u, '').replace(/\s+/gu, ' ').trim();
}

export const negrito = (texto: string): string => `*${limpo(texto)}*`;

function lista(textos: readonly string[]): string {
  const [ultimo = '', ...anteriores] = [...textos].reverse();
  return anteriores.length === 0 ? ultimo : `${anteriores.reverse().join(', ')} e ${ultimo}`;
}

/** Agrupa mantendo a ordem da primeira ocorrência. */
export function agruparItens<T extends ItemExibido>(itens: readonly T[]): T[][] {
  const grupos = new Map<string, T[]>();
  for (const i of itens) {
    const chave = JSON.stringify([i.empresa, i.assunto, i.passo, i.acao ?? null]);
    const grupo = grupos.get(chave);
    if (grupo === undefined) grupos.set(chave, [i]);
    else grupo.push(i);
  }
  return [...grupos.values()];
}

function linhasDePrazo(grupo: readonly ItemExibido[]): string[] {
  const prazos = grupo.flatMap((i) => (i.prazo === null || i.prazo === undefined ? [] : [i.prazo])).sort();
  const atrasos = grupo.flatMap((i) => (i.diasAtraso === null || i.diasAtraso === undefined ? [] : [i.diasAtraso])).sort((a, b) => a - b);
  const [menor = 0] = atrasos;
  const maior = atrasos.at(-1) ?? 0;
  if (grupo.length === 1) {
    const [i] = grupo;
    if (i?.prazo === undefined) return [];
    return [i.prazo === null ? '• Sem prazo definido' : `• ${plural(i.diasAtraso ?? 0, 'dia', 'dias')} de atraso (prazo ${dataBr(i.prazo)})`];
  }
  const total = `• *${grupo.length} pendências*`;
  if (prazos.length === 0) return [total];
  const faixa = menor === maior ? plural(maior, 'dia', 'dias') : `${menor} a ${maior} dias`;
  const datas = prazos.length <= MAX_PRAZOS ? `• Prazos: ${lista(prazos.map(dataBr))}` : `• Prazo mais antigo: ${dataBr(prazos[0] ?? '')}`;
  return [`${total}, com ${faixa} de atraso`, datas];
}

/** Linhas dos blocos; cada um termina com uma linha em branco. Sem número quando não se contesta por ele. */
export function blocosNumerados(grupos: readonly (readonly ItemExibido[])[], numerar = true): string[] {
  return grupos.flatMap((grupo, n) => {
    const [i] = grupo;
    if (i === undefined) return [];
    const acao = i.acao === undefined ? [] : [`• *Ação:* ${i.acao.charAt(0).toUpperCase()}${i.acao.slice(1)}`];
    return [
      negrito(numerar ? `${n + 1}. ${limpo(i.empresa)}` : limpo(i.empresa)),
      limpo(i.assunto),
      ...(i.passo === null ? [] : [`• Passo: ${limpo(i.passo)}`]),
      ...linhasDePrazo(grupo),
      ...acao,
      '',
    ];
  });
}

/** "E mais X pendências." quando há blocos além dos mostrados. */
export function linhasOcultas(grupos: readonly (readonly unknown[])[], maxBlocos: number): string[] {
  const resto = grupos.slice(maxBlocos).reduce((n, g) => n + g.length, 0);
  return resto > 0 ? [`_E mais ${plural(resto, 'pendência', 'pendências')}._`, ''] : [];
}
