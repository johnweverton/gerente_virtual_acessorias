/**
 * Cadastro do time (Story 2.3 AC 8, CON-14): WhatsApp, líder e modo de envio de cada
 * colaborador, mantidos pelo escritório em `<dados>/cadastro-time.json` (fora do Git).
 * A Acessórias não é a fonte desses dados; o cadastro é mesclado sobre os colaboradores dela.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Colaborador, ModoEnvio } from '#src/domain/index.js';

export interface EntradaCadastroTime {
  acessorias_user_id: string;
  /** Só dígitos, com DDI 55; `null` = não recebe mensagem. */
  whatsapp: string | null;
  lider_id: string | null;
  modo_envio: Extract<ModoEnvio, 'sombra' | 'assistido'>;
}

export class CadastroTimeError extends Error {
  constructor(
    message: string,
    readonly erros: readonly string[] = [],
  ) {
    super(message);
    this.name = 'CadastroTimeError';
  }
}

export const ARQUIVO_CADASTRO_TIME = 'cadastro-time.json';

/** Normaliza para dígitos com DDI 55; `null` se não for um celular/telefone brasileiro plausível. */
export function normalizarWhatsappBr(valor: string): string | null {
  let d = valor.replace(/\D/g, '');
  if (d.length === 10 || d.length === 11) d = `55${d}`;
  return /^55\d{10,11}$/.test(d) ? d : null;
}

function id(v: unknown): string | null {
  if (typeof v === 'string' && v.trim() !== '') return v.trim();
  if (typeof v === 'number' && Number.isInteger(v)) return String(v);
  return null;
}

export function validarCadastroTime(json: unknown): EntradaCadastroTime[] {
  const erros: string[] = [];
  const lista = typeof json === 'object' && json !== null && !Array.isArray(json) ? (json as Record<string, unknown>).colaboradores : undefined;
  if (!Array.isArray(lista)) throw new CadastroTimeError('cadastro-time.json: o campo "colaboradores" deve ser uma lista.');
  const entradas: EntradaCadastroTime[] = [];
  const vistos = new Set<string>();
  lista.forEach((bruto: unknown, i) => {
    const base = `colaboradores[${i}]`;
    if (typeof bruto !== 'object' || bruto === null || Array.isArray(bruto)) {
      erros.push(`${base}: deve ser objeto`);
      return;
    }
    const o = bruto as Record<string, unknown>;
    const uid = id(o.acessorias_user_id);
    if (uid === null) erros.push(`${base}.acessorias_user_id: obrigatório`);
    else if (vistos.has(uid)) erros.push(`${base}.acessorias_user_id: ID duplicado (${uid})`);
    else vistos.add(uid);
    let whatsapp: string | null = null;
    if (o.whatsapp !== undefined && o.whatsapp !== null && o.whatsapp !== '') {
      whatsapp = typeof o.whatsapp === 'string' || typeof o.whatsapp === 'number' ? normalizarWhatsappBr(String(o.whatsapp)) : null;
      if (whatsapp === null) erros.push(`${base}.whatsapp: número inválido (use DDD + número, com ou sem 55)`);
    }
    const lider = o.lider_id === undefined || o.lider_id === null || o.lider_id === '' ? null : id(o.lider_id);
    if (o.lider_id !== undefined && o.lider_id !== null && o.lider_id !== '' && lider === null) erros.push(`${base}.lider_id: inválido`);
    const modo = o.modo_envio ?? 'assistido';
    if (modo !== 'sombra' && modo !== 'assistido') {
      erros.push(`${base}.modo_envio: use "sombra" ou "assistido" (o modo automático não é permitido no Épico 2)`);
    }
    if (uid !== null) entradas.push({ acessorias_user_id: uid, whatsapp, lider_id: lider, modo_envio: modo === 'sombra' ? 'sombra' : 'assistido' });
  });
  for (const e of entradas) {
    if (e.lider_id !== null && !vistos.has(e.lider_id)) erros.push(`líder ${e.lider_id} de ${e.acessorias_user_id} não existe no cadastro`);
    if (e.lider_id === e.acessorias_user_id) erros.push(`${e.acessorias_user_id} não pode ser líder de si mesmo`);
  }
  if (erros.length > 0) throw new CadastroTimeError(`cadastro-time.json inválido: ${erros.join('; ')}.`, erros);
  return entradas;
}

/** Lê `<pasta>/cadastro-time.json`; `null` se o arquivo não existe. */
export async function lerCadastroTime(pasta: string): Promise<EntradaCadastroTime[] | null> {
  let texto: string;
  try {
    texto = await readFile(join(pasta, ARQUIVO_CADASTRO_TIME), 'utf8');
  } catch (erro) {
    if ((erro as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw erro;
  }
  const bom = String.fromCharCode(0xfeff);
  let json: unknown;
  try {
    json = JSON.parse(texto.startsWith(bom) ? texto.slice(1) : texto);
  } catch {
    throw new CadastroTimeError('cadastro-time.json não é um JSON válido.');
  }
  return validarCadastroTime(json);
}

/**
 * Mescla o cadastro sobre os colaboradores da Acessórias: WhatsApp, líder e modo vêm do cadastro.
 * Colaborador fora do cadastro fica sem WhatsApp (não recebe mensagem) e em modo sombra.
 */
export function aplicarCadastro(colaboradores: readonly Colaborador[], cadastro: readonly EntradaCadastroTime[]): Colaborador[] {
  const porId = new Map(cadastro.map((e) => [e.acessorias_user_id, e]));
  return colaboradores.map((c) => {
    const e = porId.get(c.acessorias_user_id);
    if (e === undefined) return { ...c, whatsapp: null, modo_envio: 'sombra' };
    return { ...c, whatsapp: e.whatsapp, lider_id: e.lider_id ?? c.lider_id, modo_envio: e.modo_envio };
  });
}
