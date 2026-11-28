/**
 * Elegibilidade (AC 1): solicitações e processos (Decisão do PO 3).
 * Item encerrado (status em `regras.status_encerrados`) não entra, com ou sem prazo.
 * Atrasado (prazo < hoje) ou sem prazo entra; prazo igual a hoje ou futuro não entra
 * ([AUTO-DECISION] do EPIC §7).
 */
import { normalizarTexto } from './classifier.js';
import { diasEntre, exigirHoje } from './dias.js';

export type MotivoElegibilidade = 'atrasado' | 'sem_prazo' | 'prazo_hoje' | 'prazo_futuro' | 'encerrado';

export interface ResultadoElegibilidade {
  elegivel: boolean;
  motivo: MotivoElegibilidade;
  /** Dias de atraso (`hoje - prazo`); `null` quando sem prazo ou encerrado. */
  diasAtraso: number | null;
}

/** Status encerrado? Comparação sem acentos, sem diferenciar maiúsculas e sem espaços nas bordas. */
export function isEncerrado(status: string | undefined, encerrados: readonly string[]): boolean {
  if (status === undefined) return false;
  const alvo = normalizarTexto(status);
  return alvo !== '' && encerrados.some((e) => normalizarTexto(e) === alvo);
}

export function avaliarElegibilidade(
  item: { prazo: string | null; status?: string },
  hoje: string,
  encerrados: readonly string[] = [],
): ResultadoElegibilidade {
  exigirHoje(hoje);
  if (isEncerrado(item.status, encerrados)) return { elegivel: false, motivo: 'encerrado', diasAtraso: null };
  if (item.prazo === null) return { elegivel: true, motivo: 'sem_prazo', diasAtraso: null };
  const atraso = diasEntre(item.prazo, hoje);
  if (atraso > 0) return { elegivel: true, motivo: 'atrasado', diasAtraso: atraso };
  if (atraso === 0) return { elegivel: false, motivo: 'prazo_hoje', diasAtraso: 0 };
  return { elegivel: false, motivo: 'prazo_futuro', diasAtraso: atraso };
}

export function isElegivel(
  item: { prazo: string | null; status?: string },
  hoje: string,
  encerrados: readonly string[] = [],
): boolean {
  return avaliarElegibilidade(item, hoje, encerrados).elegivel;
}
