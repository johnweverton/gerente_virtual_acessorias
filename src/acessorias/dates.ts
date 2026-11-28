/**
 * Normalização de datas da Acessórias: `YYYY-MM-DD` e `dd/mm/YYYY` coexistem
 * (Arq §4.1). Vazio ou inválido vira `null` (item "sem prazo").
 */

const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/;
const BR = /^(\d{2})\/(\d{2})\/(\d{4})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/;
const TRAILING = /^(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/;

interface Partes {
  ano: number;
  mes: number;
  dia: number;
  hora: number;
  minuto: number;
  segundo: number;
}

function pad(n: number, size = 2): string {
  return String(n).padStart(size, '0');
}

function diaValido(ano: number, mes: number, dia: number): boolean {
  if (mes < 1 || mes > 12 || dia < 1) return false;
  const ultimo = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
  return dia <= ultimo;
}

function parse(value: unknown): Partes | null {
  if (typeof value !== 'string') return null;
  const texto = value.trim();
  if (texto === '') return null;

  const iso = ISO.exec(texto);
  const br = iso ? null : BR.exec(texto);
  const m = iso ?? br;
  if (!m) return null;

  const [ano, mes, dia] = iso
    ? [Number(m[1]), Number(m[2]), Number(m[3])]
    : [Number(m[3]), Number(m[2]), Number(m[1])];
  const resto = texto.slice(m[0].length);

  if (!TRAILING.test(resto)) return null;
  if (ano < 1900 || !diaValido(ano, mes, dia)) return null;

  const hora = Number(m[4] ?? 0);
  const minuto = Number(m[5] ?? 0);
  const segundo = Number(m[6] ?? 0);
  if (hora > 23 || minuto > 59 || segundo > 59) return null;

  return { ano, mes, dia, hora, minuto, segundo };
}

function formatarData(p: Partes): string {
  return `${pad(p.ano, 4)}-${pad(p.mes)}-${pad(p.dia)}`;
}

/** Converte `YYYY-MM-DD` ou `dd/mm/YYYY` (hora opcional, descartada) para `YYYY-MM-DD`; senão `null`. */
export function normalizeDate(value: unknown): string | null {
  const p = parse(value);
  return p ? formatarData(p) : null;
}

/**
 * Converte data/hora para `YYYY-MM-DDTHH:mm:ss` (horário local de `America/Sao_Paulo`,
 * como chega da API). Sem hora, assume `00:00:00`. Inválido vira `null`.
 */
export function normalizeDateTime(value: unknown): string | null {
  const p = parse(value);
  return p ? `${formatarData(p)}T${pad(p.hora)}:${pad(p.minuto)}:${pad(p.segundo)}` : null;
}

/** Data civil (`YYYY-MM-DD`) de um instante no fuso `America/Sao_Paulo` (NFR-8). */
export function dataLocal(epochMs: number, timeZone = 'America/Sao_Paulo'): string {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(epochMs));
  const get = (tipo: string): string => partes.find((p) => p.type === tipo)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Soma `dias` (pode ser negativo) a uma data `YYYY-MM-DD`, em dias corridos. */
export function somarDias(data: string, dias: number): string {
  const p = parse(data);
  if (!p) throw new RangeError(`Data inválida: ${data}`);
  const d = new Date(Date.UTC(p.ano, p.mes - 1, p.dia + dias));
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
