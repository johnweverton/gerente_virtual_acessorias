/**
 * Decisão do gestor sobre discordâncias (Story 2.11, FR-15 parcial, FR-26).
 * - `aceitar` (procedente): o item deixa de ser cobrado, até uma data ou até ser reaberto.
 * - `recusar` (improcedente): o item volta à cobrança. Também reabre um item aceito antes.
 * Toda decisão exige motivo e vai para a auditoria. Regra nova e caso-ouro ficam para o Épico 3.
 */
import { numeracaoDe } from '#src/messaging/index.js';
import type { EstadoItem } from '#src/rules/index.js';
import { chaveEstado, itemDaDecisao, type EventoAuditoria, type Store } from '#src/store/index.js';
import { FilaError } from './fila.js';

export type Veredito = 'aceitar' | 'recusar';

const MAX_RESPOSTAS = 20;

/** Resposta que não suspendeu nada e o gestor precisa ler. */
export interface RespostaSemEfeito {
  quem: string;
  em: string;
  mensagemId: string;
  /** Tipo da mensagem respondida (`aviso_lider`, `devolutiva`...). */
  tipo: string;
  texto: string;
  /** Itens por número, nas respostas ambíguas a uma cobrança. */
  numeracao: string[];
}

/** Respostas mais recentes a mensagens sem itens e discordâncias com número inexistente. */
export async function listarRespostasSemEfeito(store: Store): Promise<RespostaSemEfeito[]> {
  const mensagens = new Map((await store.outbox.listar()).map((m) => [m.id, m]));
  const respostas = (await store.auditoria.listar())
    .flatMap((e): RespostaSemEfeito[] => {
      const m = mensagens.get(e.mensagemId ?? '');
      if (m === undefined) return [];
      const semItens = e.acao === 'resposta' && m.decisao_ids.length === 0;
      const revisar = e.acao === 'resposta_para_revisao';
      if (!semItens && !revisar && e.acao !== 'discordancia_sem_item') return [];
      const numeracao = !revisar
        ? []
        : numeracaoDe(m).map((grupo, n) => {
            const itens = grupo.flatMap((d) => {
              const i = itemDaDecisao(d);
              return i === null ? [] : [chaveEstado(i.itemTipo, i.itemId)];
            });
            return `item ${n + 1}: ${itens.join(' ')}`;
          });
      return [{ quem: e.quem, em: e.em, mensagemId: m.id, tipo: m.template ?? 'cobranca', texto: e.detalhe ?? '', numeracao }];
    });
  // As ambíguas nunca saem da lista por causa das respostas triviais.
  const paraRevisar = respostas.filter((r) => r.numeracao.length > 0);
  return [...paraRevisar, ...respostas.filter((r) => r.numeracao.length === 0).slice(-MAX_RESPOSTAS)].sort((a, b) => a.em.localeCompare(b.em));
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
  // Quem contestou cada item: desde a última decisão (aberta) ou até ela (aceita).
  const emAberto = new Map<string, Map<string, EventoAuditoria>>();
  const decididos = new Map<string, Map<string, EventoAuditoria>>();
  for (const e of auditoria) {
    const item = `${e.itemTipo ?? ''}:${e.itemId ?? ''}`;
    if (e.acao === 'discordancia_aberta') emAberto.set(item, (emAberto.get(item) ?? new Map<string, EventoAuditoria>()).set(e.quem, e));
    if (e.acao === 'discordancia_aceita' || e.acao === 'discordancia_recusada') {
      const atual = emAberto.get(item);
      if (atual !== undefined) decididos.set(item, atual);
      emAberto.delete(item);
    }
  }
  // Registros anteriores à Story 2.11 não repetem o texto: ele está no evento `resposta`.
  const respostas = new Map(
    auditoria.filter((e) => e.acao === 'resposta' && e.detalhe?.startsWith('discorda')).map((e) => [`${e.mensagemId ?? ''}:${e.quem}`, e.detalhe]),
  );
  const mensagens = new Map((await store.outbox.listar()).map((m) => [m.id, m]));
  return (await store.estado.listar())
    .filter((e) => e.discordanciaAberta || e.dispensa !== undefined)
    .flatMap((e): Discordancia[] => {
      const item = chaveEstado(e.itemTipo, e.itemId);
      const eventos = [...((e.discordanciaAberta ? emAberto : decididos).get(item)?.values() ?? [])];
      return (eventos.length > 0 ? eventos : [undefined]).map((evento) => {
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
      });
    })
    .sort((a, b) => a.situacao.localeCompare(b.situacao) || (a.em ?? '').localeCompare(b.em ?? '') || (a.numero ?? 99) - (b.numero ?? 99) || a.item.localeCompare(b.item));
}

export interface OpcoesAbrir {
  store: Store;
  /** Mensagem respondida: dela vêm quem contestou e o texto. */
  mensagemId: string;
  itens: readonly string[];
  motivo: string;
  usuario: string;
  agora: () => Date;
}

/** Suspende itens a partir de uma resposta que a leitura automática não resolveu. */
export async function abrirDiscordancias(o: OpcoesAbrir): Promise<string[]> {
  const motivo = o.motivo.trim();
  if (motivo === '') throw new FilaError('A decisão exige um motivo.');
  const m = await o.store.outbox.obter(o.mensagemId);
  if (m === undefined) throw new FilaError(`Mensagem ${o.mensagemId} não encontrada na fila.`);
  const daMensagem = new Map(
    m.decisao_ids.flatMap((d) => {
      const i = itemDaDecisao(d);
      return i === null ? [] : [[chaveEstado(i.itemTipo, i.itemId), i] as const];
    }),
  );
  const alvos = [...new Set(o.itens)].map((chave) => {
    const item = daMensagem.get(chave);
    if (item === undefined) throw new FilaError(`Item ${chave} não está na mensagem ${m.id}.`);
    return item;
  });
  if (alvos.length === 0) throw new FilaError('Informe os itens a suspender.');
  const eventos = (await o.store.auditoria.listar()).filter((e) => e.mensagemId === m.id);
  const resposta = eventos.filter((e) => e.acao === 'resposta_para_revisao').at(-1) ?? eventos.filter((e) => e.acao === 'resposta').at(-1);
  const texto = resposta?.detalhe?.replace(/^[a-z_]+[^:]*:\s*/u, '') ?? motivo;
  const em = o.agora().toISOString();
  for (const { itemTipo, itemId } of alvos) {
    const atual = (await o.store.estado.obter(itemTipo, itemId)) ?? { itemTipo, itemId, vezesCobrado: 0, ultimaCobrancaEm: null, discordanciaAberta: false };
    await o.store.estado.salvar({ ...atual, discordanciaAberta: true });
    await o.store.auditoria.registrar({ em, quem: m.destinatario, acao: 'discordancia_aberta', mensagemId: m.id, itemTipo, itemId, detalhe: `discorda (aberta pelo gestor): ${texto}` });
    await o.store.auditoria.registrar({ em, quem: o.usuario, acao: 'discordancia_abrir', mensagemId: m.id, itemTipo, itemId, detalhe: motivo });
  }
  return alvos.map((i) => chaveEstado(i.itemTipo, i.itemId));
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
      : ['Respostas que não suspenderam nada:', ...respostas.flatMap((r) => [`  ${r.quem} · ${r.tipo} · ${r.mensagemId}`, `      ${r.texto}`, ...r.numeracao.map((n) => `        ${n}`)])];
  if (respostas.some((r) => r.numeracao.length > 0)) semEfeito.push('Para suspender: "discordancia abrir <tipo:id...> --mensagem <id> --motivo <texto>".');
  if (lista.length === 0) return `${['Nenhuma discordância aberta ou aceita.', ...semEfeito].join('\n')}\n`;
  const itensEm = (s: Discordancia['situacao']) => new Set(lista.filter((d) => d.situacao === s).map((d) => d.item)).size;
  const l = [`Discordâncias: ${itensEm('aberta')} aberta(s), ${itensEm('aceita')} aceita(s)`];
  for (const d of lista) {
    const estado = d.situacao === 'aberta' ? 'aberta' : `aceita ${d.ate === null ? 'até ser reaberta' : `até ${d.ate}`}`;
    const origem = d.mensagemId === null ? '' : ` · ${d.mensagemId}${d.numero === null ? ' (no resumo)' : ` item ${d.numero}`}`;
    l.push(`  ${d.item} · ${estado} · por ${d.quem ?? '?'}${origem}`);
    if (d.argumento !== null) l.push(`      ${d.argumento}`);
  }
  l.push('Decida com "discordancia aceitar|recusar <tipo:id...> | --mensagem <id>" e --motivo "<texto>".');
  return `${[...l, ...semEfeito].join('\n')}\n`;
}
