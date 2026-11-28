/**
 * Configuração da Acessórias a partir do ambiente (Story 2.2 AC 1).
 * Erros nunca mostram valores, só os nomes das variáveis.
 */
import { AcessoriasConfigError } from './errors.js';

export interface ConfigAcessoriasAmbiente {
  baseUrl: string;
  token: string;
}

export function configAcessoriasDoAmbiente(env: Readonly<Record<string, string | undefined>>): ConfigAcessoriasAmbiente {
  const faltando = ['ACESSORIAS_BASE_URL', 'ACESSORIAS_API_TOKEN'].filter((k) => (env[k] ?? '').trim() === '');
  if (faltando.length > 0) {
    throw new AcessoriasConfigError(`Variáveis de ambiente ausentes para a Acessórias: ${faltando.join(', ')}.`);
  }
  const base = (env.ACESSORIAS_BASE_URL ?? '').trim();
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    throw new AcessoriasConfigError('ACESSORIAS_BASE_URL inválida.');
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    throw new AcessoriasConfigError('ACESSORIAS_BASE_URL deve ser https, sem credenciais, query ou fragmento.');
  }
  return { baseUrl: base.replace(/\/+$/u, ''), token: (env.ACESSORIAS_API_TOKEN ?? '').trim() };
}
