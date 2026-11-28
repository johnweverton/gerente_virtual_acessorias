import { describe, expect, it } from 'vitest';
import { dataLocal, normalizeDate, normalizeDateTime, somarDias } from '#src/acessorias/dates.js';

describe('normalizeDate', () => {
  it.each([
    ['2026-11-28', '2026-11-28'],
    ['2026-01-05', '2026-01-05'],
    ['  2026-11-28  ', '2026-11-28'],
    ['2026-11-28 14:30:00', '2026-11-28'],
    ['2026-11-28T14:30:00Z', '2026-11-28'],
    ['2026-11-28T14:30:00.123-03:00', '2026-11-28'],
    ['2024-02-29', '2024-02-29'],
  ])('ISO %j → %j', (entrada, esperado) => {
    expect(normalizeDate(entrada)).toBe(esperado);
  });

  it.each([
    ['28/11/2026', '2026-11-28'],
    ['05/01/2026', '2026-01-05'],
    ['31/12/2026 23:59', '2026-12-31'],
    ['29/02/2024', '2024-02-29'],
  ])('brasileiro %j → %j', (entrada, esperado) => {
    expect(normalizeDate(entrada)).toBe(esperado);
  });

  it.each([
    [''],
    ['   '],
    [null],
    [undefined],
    [20261128],
    ['0000-00-00'],
    ['00/00/0000'],
    ['31/02/2026'],
    ['2026-02-29'],
    ['2026-13-01'],
    ['32/01/2026'],
    ['2026/11/28'],
    ['28-11-2026'],
    ['amanhã'],
    ['2026-11-28 25:00'],
    ['2026-11-28lixo'],
    ['1/1/2026'],
  ])('inválido %j → null (sem prazo)', (entrada) => {
    expect(normalizeDate(entrada)).toBeNull();
  });
});

describe('normalizeDateTime', () => {
  it.each([
    ['2026-11-22 10:00:00', '2026-11-22T10:00:00'],
    ['21/11/2026 09:15', '2026-11-21T09:15:00'],
    ['2026-11-10', '2026-11-10T00:00:00'],
  ])('%j → %j', (entrada, esperado) => {
    expect(normalizeDateTime(entrada)).toBe(esperado);
  });

  it('inválido vira null', () => {
    expect(normalizeDateTime('2026-11-22 10:61')).toBeNull();
    expect(normalizeDateTime('')).toBeNull();
  });
});

describe('dataLocal e somarDias', () => {
  it('usa o fuso America/Sao_Paulo', () => {
    // 2026-11-28T02:00Z ainda é 27/11 em São Paulo (UTC-3).
    expect(dataLocal(Date.UTC(2026, 10, 28, 2, 0))).toBe('2026-11-27');
    expect(dataLocal(Date.UTC(2026, 10, 28, 3, 0))).toBe('2026-11-28');
  });

  it('soma dias corridos atravessando mês e ano', () => {
    expect(somarDias('2026-03-01', -1)).toBe('2026-02-28');
    expect(somarDias('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('rejeita data inválida', () => {
    expect(() => somarDias('lixo', 1)).toThrow(RangeError);
  });
});
