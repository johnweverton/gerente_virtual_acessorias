/**
 * Subcomando `gerente-virtual zappy` (Story 2.1 AC 7): consultas somente leitura ao Zappy.
 * Carregado por import dinâmico em `index.ts`, para que o `preview` nunca toque no Zappy.
 */
import { ZappyChannel, type ConexaoZappy, type TemplateZappy, type ZappyFetch } from '#src/messaging/zappy-channel.js';

export type AcaoZappy = { tipo: 'conexoes' } | { tipo: 'templates'; conexao: number };

function tabela(cabecalho: readonly string[], linhas: readonly (readonly string[])[]): string {
  const larguras = cabecalho.map((h, i) => Math.max(h.length, ...linhas.map((l) => (l[i] ?? '').length)));
  const fmt = (l: readonly string[]) => l.map((c, i) => c.padEnd(larguras[i] ?? 0)).join('  ').trimEnd();
  return [fmt(cabecalho), fmt(larguras.map((n) => '-'.repeat(n))), ...linhas.map(fmt)].join('\n') + '\n';
}

export function renderConexoes(conexoes: readonly ConexaoZappy[]): string {
  if (conexoes.length === 0) return 'Nenhuma conexão encontrada.\n';
  return tabela(
    ['ID', 'Nome', 'Status', 'Plataforma', 'Número', 'Padrão'],
    conexoes.map((c) => [String(c.id), c.nome, c.status, c.plataforma, c.numero ?? '-', c.padrao ? 'sim' : '']),
  );
}

export function renderTemplates(templates: readonly TemplateZappy[]): string {
  if (templates.length === 0) return 'Nenhum template encontrado para esta conexão.\n';
  return tabela(
    ['ID', 'Nome', 'Status', 'Idioma', 'Variáveis'],
    templates.map((t) => [t.id, t.nome, t.status, t.idioma ?? '-', t.variaveis.join(', ') || '-']),
  );
}

export async function executarZappy(
  acao: AcaoZappy,
  env: Readonly<Record<string, string | undefined>>,
  fetch: ZappyFetch,
): Promise<string> {
  const canal = ZappyChannel.doAmbiente(env, fetch);
  if (acao.tipo === 'conexoes') return renderConexoes(await canal.listarConexoes());
  return renderTemplates(await canal.listarTemplates(acao.conexao));
}
