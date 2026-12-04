/** Quando cada etapa da rotina vence (funções puras, Story 3.1). */
import type { ConfigRotina } from './config.js';

export type Etapa = 'manha' | 'meio_dia' | 'respostas';
export const ETAPAS: readonly Etapa[] = ['manha', 'meio_dia', 'respostas'];

export interface Horario {
  etapa: Etapa;
  hora: string;
}

/** Dia e minuto do dia em São Paulo. */
export function relogioSaoPaulo(agora: Date): { dia: string; minutos: number } {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(agora);
  const p = (t: string) => partes.find((x) => x.type === t)?.value ?? '';
  return { dia: `${p('year')}-${p('month')}-${p('day')}`, minutos: Number(p('hour')) * 60 + Number(p('minute')) };
}

export function diaDeRotina(dia: string, feriados: readonly string[]): boolean {
  return ![0, 6].includes(new Date(`${dia}T12:00:00Z`).getUTCDay()) && !feriados.includes(dia);
}

export function horarios(c: ConfigRotina): Horario[] {
  const lista: Horario[] = [
    { etapa: 'manha', hora: c.horarios.manha },
    { etapa: 'meio_dia', hora: c.horarios.meio_dia },
    ...c.horarios.respostas.map((hora): Horario => ({ etapa: 'respostas', hora })),
  ];
  return lista.sort((a, b) => a.hora.localeCompare(b.hora));
}

export const marcador = (dia: string, h: Horario) => `rotina:${dia}:${h.etapa}:${h.hora}`;

/** Horários que já chegaram hoje e ainda estão dentro da tolerância. */
export function vencidos(c: ConfigRotina, agora: Date): { dia: string; devidos: Horario[] } {
  const { dia, minutos } = relogioSaoPaulo(agora);
  if (!c.ligada || !diaDeRotina(dia, c.feriados)) return { dia, devidos: [] };
  const devidos = horarios(c).filter((h) => {
    const [hh, mm] = h.hora.split(':').map(Number);
    const atraso = minutos - ((hh ?? 0) * 60 + (mm ?? 0));
    return atraso >= 0 && atraso <= c.tolerancia_min;
  });
  return { dia, devidos };
}
