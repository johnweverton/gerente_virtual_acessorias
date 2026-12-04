/**
 * Configuração da rotina automática (Story 3.1), em `<dados>/rotina.json`.
 * Sem o arquivo, a rotina está desligada. Horários no fuso America/Sao_Paulo.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { StoreError } from '#src/store/index.js';

export const ARQUIVO_ROTINA = 'rotina.json';

const HORA = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/u);

const SchemaRotina = z.strictObject({
  ligada: z.boolean().default(false),
  horarios: z
    .strictObject({
      manha: HORA.default('07:30'),
      meio_dia: HORA.default('12:30'),
      respostas: z.array(HORA).default(['10:00', '15:00', '17:00']),
    })
    .prefault({}),
  /** Passado esse atraso, o horário do dia é perdido (evita cobrar de manhã às 18h). */
  tolerancia_min: z.number().int().min(1).max(720).default(120),
  max_mensagens_dia: z.number().int().min(1).max(100).default(10),
  /** Datas `YYYY-MM-DD` sem rotina. */
  feriados: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/u)).default([]),
});

export type ConfigRotina = z.infer<typeof SchemaRotina>;

/** Parte da configuração que a tela edita (a chave liga/desliga é separada). */
export const SchemaAjustes = z.strictObject({
  horarios: z.strictObject({ manha: HORA, meio_dia: HORA, respostas: z.array(HORA).max(12) }),
  max_mensagens_dia: z.number().int().min(1).max(100),
  feriados: z.array(z.iso.date()).max(100),
});

export async function lerRotina(dados: string): Promise<ConfigRotina> {
  let texto: string;
  try {
    texto = await readFile(join(dados, ARQUIVO_ROTINA), 'utf8');
  } catch (erro) {
    if ((erro as NodeJS.ErrnoException).code === 'ENOENT') return SchemaRotina.parse({});
    throw new StoreError('Não foi possível ler rotina.json.', { cause: erro });
  }
  try {
    return SchemaRotina.parse(JSON.parse(texto.replace(/^\uFEFF/u, '')));
  } catch (erro) {
    throw new StoreError('rotina.json inválido: corrija o arquivo (a rotina não roda assim).', { cause: erro });
  }
}

export function definirLigada(dados: string, ligada: boolean): Promise<ConfigRotina> {
  return definirRotina(dados, { ligada });
}

export async function definirRotina(dados: string, mudancas: Partial<ConfigRotina>): Promise<ConfigRotina> {
  const nova = { ...(await lerRotina(dados)), ...mudancas };
  const arquivo = join(dados, ARQUIVO_ROTINA);
  await mkdir(dados, { recursive: true });
  await writeFile(`${arquivo}.tmp`, `${JSON.stringify(nova, null, 2)}\n`, 'utf8');
  await rename(`${arquivo}.tmp`, arquivo);
  return nova;
}
