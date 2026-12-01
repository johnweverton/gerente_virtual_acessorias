/**
 * Fila de aprovação (Story 2.6 AC 2, FR-11, FR-26): listar, ver, aprovar, editar e descartar.
 * Toda ação fica na auditoria com quem e quando.
 */
import type { Mensagem } from '#src/domain/index.js';
import { transicionar } from '#src/messaging/index.js';
import { mask as maskPadrao, type Mask } from '#src/privacy/index.js';
import type { Store } from '#src/store/index.js';

export class FilaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FilaError';
  }
}

export interface Autor {
  usuario: string;
  em: string;
}

async function exigir(store: Store, id: string): Promise<Mensagem> {
  const m = await store.outbox.obter(id);
  if (m === undefined) throw new FilaError(`Mensagem ${id} não encontrada na fila.`);
  return m;
}

/** Mensagens da fila, mais recentes primeiro (por padrão, só as pendentes de decisão). */
export async function listarFila(store: Store, todas = false): Promise<Mensagem[]> {
  const lista = await store.outbox.listar();
  return lista
    .filter((m) => todas || m.status === 'rascunho' || m.status === 'aprovada')
    .sort((a, b) => b.run_id.localeCompare(a.run_id) || a.destinatario.localeCompare(b.destinatario));
}

export async function aprovar(store: Store, ids: readonly string[] | 'todas', autor: Autor): Promise<Mensagem[]> {
  const alvo = ids === 'todas' ? (await store.outbox.listar()).filter((m) => m.status === 'rascunho') : await Promise.all(ids.map((id) => exigir(store, id)));
  const aprovadas: Mensagem[] = [];
  for (const m of alvo) {
    if (m.status !== 'rascunho') throw new FilaError(`Mensagem ${m.id} está "${m.status}": só rascunhos podem ser aprovados.`);
  }
  for (const m of alvo) {
    const nova = transicionar(m, 'aprovada');
    await store.outbox.salvar(nova);
    await store.auditoria.registrar({ em: autor.em, quem: autor.usuario, acao: 'aprovar', mensagemId: m.id });
    aprovadas.push(nova);
  }
  return aprovadas;
}

export async function descartar(store: Store, id: string, autor: Autor): Promise<Mensagem> {
  const m = await exigir(store, id);
  if (m.status !== 'rascunho' && m.status !== 'aprovada') {
    throw new FilaError(`Mensagem ${id} está "${m.status}": só rascunhos e aprovadas podem ser descartados.`);
  }
  const nova = transicionar(m, 'descartada');
  await store.outbox.salvar(nova);
  await store.auditoria.registrar({ em: autor.em, quem: autor.usuario, acao: 'descartar', mensagemId: id });
  return nova;
}

/** Edita o texto de um rascunho. O texto novo passa pelo mascaramento (FR-8). */
export async function editar(store: Store, id: string, texto: string, autor: Autor, mask: Mask = maskPadrao): Promise<Mensagem> {
  const m = await exigir(store, id);
  if (m.status !== 'rascunho') throw new FilaError(`Mensagem ${id} está "${m.status}": só rascunhos podem ser editados.`);
  const corpo = mask(texto.replace(/\r\n/g, '\n').trim());
  if (corpo === '') throw new FilaError('O texto editado está vazio.');
  const nova = { ...m, corpo };
  await store.outbox.salvar(nova);
  await store.auditoria.registrar({
    em: autor.em,
    quem: autor.usuario,
    acao: 'editar',
    mensagemId: id,
    detalhe: `antes: ${m.corpo.length} caracteres; depois: ${corpo.length}`,
  });
  return nova;
}

export function renderFila(lista: readonly Mensagem[], nomes: ReadonlyMap<string, string>): string {
  if (lista.length === 0) return 'Fila vazia.\n';
  const linhas = lista.map((m) => {
    const resumo = m.corpo.split('\n').find((l) => l.trim() !== '') ?? '';
    const tipo = m.template ?? 'cobranca';
    return `${m.id}  ${m.status.padEnd(10)}  ${tipo.padEnd(14)}  ${(nomes.get(m.destinatario) ?? m.destinatario).padEnd(20)}  ${resumo.slice(0, 60)}`;
  });
  return `${['ID                    Status      Tipo            Para                  Início', ...linhas].join('\n')}\n`;
}
