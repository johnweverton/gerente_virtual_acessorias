/**
 * Elegibilidade (AC 1): solicitações e processos (Decisão do PO 3).
 * Atrasado (prazo < hoje) ou sem prazo entra; prazo igual a hoje ou futuro não entra
 * ([AUTO-DECISION] do EPIC §7).
 */
import { diasEntre, exigirHoje } from './dias.js';

export type MotivoElegibilidade = 'atrasado' | 'sem_prazo' | 'prazo_hoje' | 'prazo_futuro';

export interface ResultadoElegibilidade {
  elegivel: boolean;
  motivo: MotivoElegibilidade;
  /** Dias de atraso (`hoje - prazo`); `null` quando sem prazo. */
  diasAtraso: number | null;
}

export function avaliarElegibilidade(item: { prazo: string | null }, hoje: string): ResultadoElegibilidade {
  exigirHoje(hoje);
  if (item.prazo === null) return { elegivel: true, motivo: 'sem_prazo', diasAtraso: null };
  const atraso = diasEntre(item.prazo, hoje);
  if (atraso > 0) return { elegivel: true, motivo: 'atrasado', diasAtraso: atraso };
  if (atraso === 0) return { elegivel: false, motivo: 'prazo_hoje', diasAtraso: 0 };
  return { elegivel: false, motivo: 'prazo_futuro', diasAtraso: atraso };
}

export function isElegivel(item: { prazo: string | null }, hoje: string): boolean {
  return avaliarElegibilidade(item, hoje).elegivel;
}
