/**
 * Decisão do gestor sobre discordâncias (Story 2.11, FR-15 parcial, FR-26).
 * - `aceitar` (procedente): o item deixa de ser cobrado, até uma data ou até ser reaberto.
 * - `recusar` (improcedente): o item volta à cobrança. Também reabre um item aceito antes.
 * Toda decisão exige motivo e vai para a auditoria. Regra nova e caso-ouro ficam para o Épico 3.
 */
import { numeracaoDe } from '#src/messaging/index.js';
import type { EstadoItem } from '#src/rules/index.js';
import { chaveEstado, itemDaDecisao, type Store } from '#src/store/index.js';
import { FilaError } from './fila.js';

export type Veredito = 'aceitar' | 'recusar';

const MAX_RESPOSTAS = 10;

/** Resposta que não suspendeu nada e o gestor precisa ler. */
export interface RespostaSemEfeito {
  quem: string;
  em: string;
  mensagemId: string;
  /** Tipo da mensagem respondida (`aviso_lider`, `devolutiva`...). */
  tipo: string;
  texto: string;
}

/** Respostas mais recentes a mensagens sem itens e discordâncias com número inexistente. */
export async function listarRespostasSemEfeito(store: Store): Promise<RespostaSemEfeito[]> {
  const mensagens = new Map((await store.outbox.listar()).map((m) => [m.id, m]));
  return (await store.auditoria.listar())
    .flatMap((e): RespostaSemEfeito[] => {
      const m = mensagens.get(e.mensagemId ?? '');
      if (m === undefined) return [];
      const semItens = e.acao === 'resposta' && m.decisao_ids.length === 0;
      if (!semItens && e.acao !== 'discordancia_sem_item') return [];
      return [{ quem: e.quem, em: e.em, mensagemId: m.id, tipo: m.template ?? 'cobranca', texto: e.detalhe ?? '' }];
    })
    .slice(-MAX_RESPOSTAS);
}

export interface Discordancia {
  /** `tipo:id`, usado nos comandos. */
  item: string;
  situacao: 'aberta' | 'aceita';
  /** Fim da dispensa (`aceita`); `null` = até ser reaberta. */
  ate: string | null;
  quem: string | null;
  em: string | null;
  argumento: string | null;
  mensagemId: string | null;
  /** Número do bloco mostrado na mensagem (`1` a `4`) ou `null` quando o item estava no resumo. */
  numero: number | null;
}

export async function listarDiscordancias(store: Store): Promise<Discordancia[]> {
  const auditoria = await store.auditoria.listar();
  const eventos = auditoria.filter((e) => e.acao === 'discordancia_aberta');
  // Registros anteriores à Story 2.11 não repetem o texto: ele está no evento `resposta`.
  const respostas = new Map(
    auditoria.filter((e) => e.acao === 'resposta' && e.detalhe?.startsWith('discorda')).map((e) => [`${e.mensagemId ?? ''}:${e.quem}`, e.detalhe]),
  );
  const origem = new Map(eventos.map((e) => [`${e.itemTipo ?? ''}:${e.itemId ?? ''}`, e]));
  const mensagens = new Map((await store.outbox.listar()).map((m) => [m.id, m]));
  return (await store.estado.listar())
    .filter((e) => e.discordanciaAberta || e.dispensa !== undefined)
    .map((e): Discordancia => {
      const item = chaveEstado(e.itemTipo, e.itemId);
      const evento = origem.get(item);
      const mensagem = mensagens.get(evento?.mensagemId ?? '');
      const posicao = (mensagem === undefined ? [] : numeracaoDe(mensagem)).findIndex((grupo) =>
        grupo.some((d) => {
          const i = itemDaDecisao(d);
          return i !== null && chaveEstado(i.itemTipo, i.itemId) === item;
        }),
      );
      return {
        item,
        situacao: e.discordanciaAberta ? 'aberta' : 'aceita',
        ate: e.discordanciaAberta ? null : (e.dispensa?.ate ?? null),
        quem: evento?.quem ?? null,
        em: evento?.em ?? null,
        argumento: evento?.detalhe ?? respostas.get(`${evento?.mensagemId ?? ''}:${evento?.quem ?? ''}`) ?? null,
        mensagemId: evento?.mensagemId ?? null,
        numero: posicao < 0 ? null : posicao + 1,
      };
    })
    .sort((a, b) => a.situacao.localeCompare(b.situacao) || (a.em ?? '').localeCompare(b.em ?? '') || (a.numero ?? 99) - (b.numero ?? 99) || a.item.localeCompare(b.item));
}

export interface OpcoesDecidir {
  store: Store;
  veredito: Veredito;
  /** Itens `tipo:id`. */
  itens: readonly string[];
  /** Todos os itens com discordância aberta vinda desta mensagem. */
  mensagemId?: string;
  motivo: string;
  /** Só em `aceitar`: `YYYY-MM-DD`; `null` = até ser reaberta. */
  ate: string | null;
  usuario: string;
  agora: () => Date;
}

/** Aplica a decisão. Valida todos os itens antes de alterar qualquer um. Devolve os itens decididos. */
export async function decidirDiscordancias(o: OpcoesDecidir): Promise<string[]> {
  const motivo = o.motivo.trim();
  if (motivo === '') throw new FilaError('A decisão exige um motivo.');
  const atuais = await listarDiscordancias(o.store);
  const porItem = new Map(atuais.map((d) => [d.item, d]));
  const alvos = new Set(o.itens);
  if (o.mensagemId !== undefined) {
    for (const d of atuais) if (d.mensagemId === o.mensagemId && d.situacao === 'aberta') alvos.add(d.item);
  }
  if (alvos.size === 0) throw new FilaError('Nenhum item com discordância aberta para decidir.');
  const estados = new Map((await o.store.estado.listar()).map((e) => [chaveEstado(e.itemTipo, e.itemId), e]));
  const decidir: EstadoItem[] = [];
  for (const item of alvos) {
    const d = porItem.get(item);
    const estado = estados.get(item);
    if (d === undefined || estado === undefined) throw new FilaError(`Item ${item} não tem discordância.`);
    if (o.veredito === 'aceitar' && d.situacao !== 'aberta') throw new FilaError(`Item ${item}: a discordância já foi aceita (para reabrir, use "recusar").`);
    decidir.push(estado);
  }
  const em = o.agora().toISOString();
  for (const estado of decidir) {
    const { itemTipo, itemId, vezesCobrado, ultimaCobrancaEm } = estado;
    const base: EstadoItem = { itemTipo, itemId, vezesCobrado, ultimaCobrancaEm, discordanciaAberta: false };
    await o.store.estado.salvar(o.veredito === 'aceitar' ? { ...base, dispensa: { ate: o.ate } } : base);
    const prazo = o.veredito === 'aceitar' ? ` (${o.ate === null ? 'até ser reaberta' : `até ${o.ate}`})` : '';
    await o.store.auditoria.registrar({
      em,
      quem: o.usuario,
      acao: o.veredito === 'aceitar' ? 'discordancia_aceita' : 'discordancia_recusada',
      itemTipo,
      itemId,
      detalhe: `${motivo}${prazo}`,
    });
  }
  return [...alvos];
}

export function renderDiscordancias(lista: readonly Discordancia[], respostas: readonly RespostaSemEfeito[] = []): string {
  const semEfeito =
    respostas.length === 0
      ? []
      : ['Respostas que não suspenderam nada:', ...respostas.flatMap((r) => [`  ${r.quem} · ${r.tipo} · ${r.mensagemId}`, `      ${r.texto}`])];
  if (lista.length === 0) return `${['Nenhuma discordância aberta ou aceita.', ...semEfeito].join('\n')}\n`;
  const l = [`Discordâncias: ${lista.filter((d) => d.situacao === 'aberta').length} aberta(s), ${lista.filter((d) => d.situacao === 'aceita').length} aceita(s)`];
  for (const d of lista) {
    const estado = d.situacao === 'aberta' ? 'aberta' : `aceita ${d.ate === null ? 'até ser reaberta' : `até ${d.ate}`}`;
    const origem = d.mensagemId === null ? '' : ` · ${d.mensagemId}${d.numero === null ? ' (no resumo)' : ` item ${d.numero}`}`;
    l.push(`  ${d.item} · ${estado} · por ${d.quem ?? '?'}${origem}`);
    if (d.argumento !== null) l.push(`      ${d.argumento}`);
  }
  l.push('Decida com "discordancia aceitar|recusar <tipo:id...> | --mensagem <id>" e --motivo "<texto>".');
  return `${[...l, ...semEfeito].join('\n')}\n`;
}
