/** Aritmética de datas civis `YYYY-MM-DD` em dias corridos (Épico 1; dias úteis no Épico 2). */
import { normalizeDate } from '#src/acessorias/dates.js';

const DIA_MS = 86_400_000;

function epochDia(data: string): number {
  const iso = normalizeDate(data);
  if (iso === null) throw new RangeError(`Data inválida: ${data}`);
  const [a, m, d] = iso.split('-').map(Number);
  return Date.UTC(a ?? 0, (m ?? 1) - 1, d ?? 1);
}

/** Dias corridos de `de` até `ate` (positivo se `ate` é posterior). */
export function diasEntre(de: string, ate: string): number {
  return Math.round((epochDia(ate) - epochDia(de)) / DIA_MS);
}

/** Próximo dia de segunda a sexta depois de `data` (feriados ainda não são considerados). */
export function proximoDiaUtil(data: string): string {
  let t = epochDia(data);
  do t += DIA_MS;
  while ([0, 6].includes(new Date(t).getUTCDay()));
  return new Date(t).toISOString().slice(0, 10);
}

/** Parte de data (`YYYY-MM-DD`) de um `DataHoraISO` ou data. */
export function parteData(valor: string): string {
  const iso = normalizeDate(valor);
  if (iso === null) throw new RangeError(`Data inválida: ${valor}`);
  return iso;
}

/** Valida `hoje` como `YYYY-MM-DD` estrito. */
export function exigirHoje(hoje: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(hoje) || normalizeDate(hoje) !== hoje) {
    throw new RangeError(`Data de referência inválida (esperado YYYY-MM-DD): ${hoje}`);
  }
  return hoje;
}
