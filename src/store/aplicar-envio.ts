/**
 * Efeito de um envio no estado (Story 2.3 AC 4): cada item da mensagem soma uma cobrança
 * (`vezesCobrado + 1`, `ultimaCobrancaEm = data`), uma única vez por mensagem.
 */
import type { ItemTipo, Mensagem } from '#src/domain/index.js';
import type { EstadoItem } from '#src/rules/index.js';
import type { Store } from './types.js';

const TIPOS: readonly ItemTipo[] = ['solicitacao', 'processo'];

/** Item de uma decisão: o ID tem o formato `${runId}:${tipo}:${id}` (motor, Story 1.3). */
export function itemDaDecisao(decisaoId: string): { itemTipo: ItemTipo; itemId: string } | null {
  const partes = decisaoId.split(':');
  const tipo = partes[1];
  const itemId = partes.slice(2).join(':');
  if (partes.length < 3 || itemId === '' || !TIPOS.includes(tipo as ItemTipo)) return null;
  return { itemTipo: tipo as ItemTipo, itemId };
}

const chaveAplicado = (mensagemId: string) => `envio-aplicado:${mensagemId}`;

/** Aplica o envio de `mensagem` no estado. Devolve quantos itens foram atualizados (0 se já aplicado). */
export async function aplicarEnvio(store: Store, mensagem: Mensagem, data: string): Promise<number> {
  if ((await store.kv.obter(chaveAplicado(mensagem.id))) === true) return 0;
  const itens = new Map<string, { itemTipo: ItemTipo; itemId: string }>();
  for (const d of mensagem.decisao_ids) {
    const item = itemDaDecisao(d);
    if (item !== null) itens.set(`${item.itemTipo}:${item.itemId}`, item);
  }
  for (const { itemTipo, itemId } of itens.values()) {
    const atual: EstadoItem = (await store.estado.obter(itemTipo, itemId)) ?? {
      itemTipo,
      itemId,
      vezesCobrado: 0,
      ultimaCobrancaEm: null,
      discordanciaAberta: false,
    };
    await store.estado.salvar({ ...atual, vezesCobrado: atual.vezesCobrado + 1, ultimaCobrancaEm: data });
  }
  await store.kv.salvar(chaveAplicado(mensagem.id), true);
  return itens.size;
}
