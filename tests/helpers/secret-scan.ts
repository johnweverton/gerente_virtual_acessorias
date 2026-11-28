/**
 * Harness reutilizável de varredura de segredos (Story 1.4 AC 4; usado ponta a ponta na 1.6).
 *
 * `SEGREDOS_PLANTADOS` lista os segredos **fictícios** colocados nas fixtures. A varredura
 * procura cada segredo literal, cada token dele com 4+ caracteres (vazamento parcial) e
 * também a forma escapada em JSON, para cobrir saídas em texto, JSON e mensagens de erro.
 */
import { expect } from 'vitest';

/** Segredos fictícios plantados em `tests/fixtures/` (nunca usar segredo real). */
export const SEGREDOS_PLANTADOS: readonly string[] = [
  // tests/fixtures/acessorias/requests.json
  'segredo123',
  // tests/fixtures/preview/requests.json
  'padaria.dourado',
  'Pao#2026!',
  'eyJhbGciOiJIUzI1NiJ9',
  'ZmljdGljaW8.c2VncmVkbw',
  'gvk9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c',
  '111.444.777-35',
  'Fict!cia-2026',
  '12345678909',
  // senha entre aspas com espaço (solicitação 9113, SEC-002)
  'Girassol Ventania 88',
  // título (SolAssunto) da solicitação 9113
  'Simples#Fict2026',
];

/** Tamanho mínimo de um token do segredo para contar como vazamento parcial. */
export const TAMANHO_MINIMO_TOKEN = 4;

/**
 * Formas procuradas: o segredo inteiro e cada token (separado por espaço) com
 * `TAMANHO_MINIMO_TOKEN`+ caracteres, para pegar vazamento parcial como
 * `senha: [REDACTED] Ventania 88"`; cada uma também escapada em JSON.
 */
function variantes(segredo: string): string[] {
  const tokens = segredo.split(/\s+/u).filter((t) => t.length >= TAMANHO_MINIMO_TOKEN);
  return [...new Set([segredo, ...tokens].flatMap((f) => [f, JSON.stringify(f).slice(1, -1)]))];
}

/** Segredos (da lista) encontrados em qualquer uma das saídas. */
export function encontrarSegredos(
  saidas: string | readonly string[],
  segredos: readonly string[] = SEGREDOS_PLANTADOS,
): string[] {
  const textos = typeof saidas === 'string' ? [saidas] : saidas;
  return segredos.filter((s) => textos.some((t) => variantes(s).some((v) => t.includes(v))));
}

/** Falha o teste listando os segredos que vazaram. */
export function expectSemSegredos(
  saidas: string | readonly string[],
  segredos: readonly string[] = SEGREDOS_PLANTADOS,
): void {
  expect(encontrarSegredos(saidas, segredos), 'segredos plantados vazaram na saída').toEqual([]);
}
