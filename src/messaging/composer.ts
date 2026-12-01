/**
 * Compositor de mensagens por pessoa (Story 1.5 AC 7 e 8, FR-9, FR-10).
 *
 * - Uma mensagem por destinatário interno; só entram itens com ação de cobrança
 *   (`parada`, `depende_colega`, `grave`, `sem_retorno`).
 * - No máximo 4 itens; o excedente vira "E mais X itens." (sem link; Épico 3).
 * - Cada item: empresa, título, dias de atraso, ação em uma linha e prazo da ação.
 * - Ordem: gravidade da situação e depois mais dias de atraso.
 * - Fecho com porta aberta para discordar.
 * - O corpo final passa por `mask` (defesa extra: título e nome da empresa vêm crus da API).
 */
import type { Colaborador, Empresa, ItemTipo, Mensagem, Processo, Situacao, Solicitacao } from '#src/domain/index.js';
import { mask as maskPadrao, type Mask } from '#src/privacy/index.js';
import { diasEntre, type AvaliacaoItem } from '#src/rules/index.js';
import { chaveIdempotencia } from './outbox.js';

/** Situações cobradas de colaboradores internos, da mais para a menos grave. */
export const GRAVIDADE_COBRANCA: readonly Situacao[] = ['grave', 'sem_retorno', 'depende_colega', 'parada'];

export const MAX_ITENS_PADRAO = 4;

export interface ItemComposto {
  decisaoId: string;
  itemTipo: ItemTipo;
  itemId: string;
  situacao: Situacao;
  empresa: string;
  titulo: string;
  /** `YYYY-MM-DD` ou `null`. */
  prazo: string | null;
  diasAtraso: number | null;
  /** Ação em uma linha, já com o prazo da ação. */
  acao: string;
}

export interface MensagemComposta {
  destinatario: string;
  nome: string;
  /** Todos os itens, já ordenados (inclusive os que viraram "e mais X"). */
  itens: ItemComposto[];
  corpo: string;
  decisao_ids: string[];
}

export interface EntradaCompositor {
  /** Data de referência `YYYY-MM-DD` (nunca lida do relógio). */
  hoje: string;
  avaliacoes: readonly AvaliacaoItem[];
  solicitacoes: readonly Solicitacao[];
  processos: readonly Processo[];
  empresas: readonly Empresa[];
  colaboradores: readonly Colaborador[];
  maxItens?: number;
  mask?: Mask;
}

/** `YYYY-MM-DD` → `dd/mm/aaaa`. */
export function dataBr(iso: string): string {
  const [a, m, d] = iso.slice(0, 10).split('-');
  return `${d ?? ''}/${m ?? ''}/${a ?? ''}`;
}

function primeiroNome(nome: string): string {
  return nome.trim().split(/\s+/u)[0] ?? nome;
}

function plural(n: number, singular: string, pluralTxt: string): string {
  return `${n} ${n === 1 ? singular : pluralTxt}`;
}

export interface DescricaoItem {
  empresa: string;
  titulo: string;
  /** `YYYY-MM-DD` ou `null`. */
  prazo: string | null;
  responsaveisIds: readonly string[];
}

export interface CatalogoItens {
  solicitacoes: ReadonlyMap<string, Solicitacao>;
  processos: ReadonlyMap<string, Processo>;
  empresas: ReadonlyMap<string, Empresa>;
}

export function catalogo(
  solicitacoes: readonly Solicitacao[],
  processos: readonly Processo[],
  empresas: readonly Empresa[],
): CatalogoItens {
  return {
    solicitacoes: new Map(solicitacoes.map((s) => [s.id, s])),
    processos: new Map(processos.map((p) => [p.id, p])),
    empresas: new Map(empresas.map((e) => [e.id, e])),
  };
}

const lista = (id: string | null | undefined): string[] => (id === null || id === undefined ? [] : [id]);

/** Empresa, título (processo: `matriz` + `passo_atual`), prazo e responsáveis de um item (texto cru). */
export function descreverItem(itemTipo: ItemTipo, itemId: string, cat: CatalogoItens): DescricaoItem {
  const nomeEmpresa = (id: string | null): string =>
    id === null ? 'Sem empresa vinculada' : (cat.empresas.get(id)?.nome ?? `Empresa ${id}`);
  if (itemTipo === 'solicitacao') {
    const s = cat.solicitacoes.get(itemId);
    return {
      empresa: nomeEmpresa(s?.empresa_id ?? null),
      titulo: s?.titulo !== undefined && s.titulo !== '' ? s.titulo : `Solicitação ${itemId}`,
      prazo: s?.prazo ?? null,
      responsaveisIds: s?.responsaveis_ids ?? lista(s?.responsavel_id),
    };
  }
  const p = cat.processos.get(itemId);
  const matriz = p?.matriz !== undefined && p.matriz !== '' ? p.matriz : `Processo ${itemId}`;
  return {
    empresa: nomeEmpresa(p?.empresa_id ?? null),
    titulo: p?.passo_atual ? `${matriz} (passo: ${p.passo_atual})` : matriz,
    prazo: p?.prazo ?? null,
    responsaveisIds: lista(p?.responsavel_id),
  };
}

function textoAcao(av: AvaliacaoItem, destinatario: string, ehResponsavel: boolean, responsavel: string, hoje: string): string {
  const ate = `até ${dataBr(hoje)}`;
  switch (av.decisao.situacao) {
    case 'grave':
      return ehResponsavel
        ? `atraso grave; trate como prioridade e informe o plano de conclusão ${ate}.`
        : `atraso grave com ${responsavel}; apoie e defina o plano de conclusão ${ate}.`;
    case 'sem_retorno':
      return `${plural(av.estado.vezesCobrado, 'cobrança', 'cobranças')} sem retorno de ${responsavel}; converse e registre o próximo passo ${ate}.`;
    case 'depende_colega':
      return `este item depende de você; alinhe a entrega com ${responsavel} ${ate}.`;
    default:
      return `registre o motivo do atraso e o próximo passo ${ate}.`;
  }
}

function ordenar(a: ItemComposto, b: ItemComposto): number {
  return (
    GRAVIDADE_COBRANCA.indexOf(a.situacao) - GRAVIDADE_COBRANCA.indexOf(b.situacao) ||
    (b.diasAtraso ?? -1) - (a.diasAtraso ?? -1) ||
    a.decisaoId.localeCompare(b.decisaoId)
  );
}

function linhaPrazo(item: ItemComposto): string {
  if (item.prazo === null) return 'Sem prazo definido';
  return `${plural(item.diasAtraso ?? 0, 'dia', 'dias')} de atraso (prazo ${dataBr(item.prazo)})`;
}

function montarCorpo(nome: string, itens: readonly ItemComposto[], maxItens: number): string {
  const visiveis = itens.slice(0, maxItens);
  const resto = itens.length - visiveis.length;
  const linhas = [`Bom dia, ${primeiroNome(nome)}! Estes itens precisam da sua atenção hoje:`, ''];
  visiveis.forEach((item, i) => {
    linhas.push(`${i + 1}. ${item.empresa} — ${item.titulo}`);
    linhas.push(`   ${linhaPrazo(item)}`);
    linhas.push(`   Ação: ${item.acao}`);
    linhas.push('');
  });
  if (resto > 0) linhas.push(`E mais ${plural(resto, 'item', 'itens')}.`, '');
  linhas.push('Se algum item não procede, responda com o número dele e o motivo (ex.: "item 2 não procede"): ele fica suspenso até o gestor avaliar.');
  return linhas.join('\n');
}

/** Compõe uma mensagem por destinatário interno, ordenadas pelo nome do destinatário. */
export function compor(entrada: EntradaCompositor): MensagemComposta[] {
  const maxItens = entrada.maxItens ?? MAX_ITENS_PADRAO;
  if (!Number.isInteger(maxItens) || maxItens < 1) throw new RangeError('maxItens deve ser inteiro >= 1.');
  const mask = entrada.mask ?? maskPadrao;
  const cat = catalogo(entrada.solicitacoes, entrada.processos, entrada.empresas);
  const colaboradores = new Map(entrada.colaboradores.map((c) => [c.id, c]));
  const nomesDe = (ids: readonly string[]): string => {
    const nomes = ids.map((id) => colaboradores.get(id)?.nome ?? `colaborador ${id}`);
    const ultimo = nomes.pop();
    if (ultimo === undefined) return 'o responsável';
    return nomes.length === 0 ? ultimo : `${nomes.join(', ')} e ${ultimo}`;
  };

  const porDestinatario = new Map<string, ItemComposto[]>();
  for (const av of entrada.avaliacoes) {
    if (av.publico !== 'interno' || !GRAVIDADE_COBRANCA.includes(av.decisao.situacao)) continue;
    const dados = descreverItem(av.decisao.item_tipo, av.decisao.item_id, cat);
    for (const destinatario of av.destinatarios) {
      const doDestinatario = porDestinatario.get(destinatario) ?? [];
      doDestinatario.push({
        decisaoId: av.decisao.id,
        itemTipo: av.decisao.item_tipo,
        itemId: av.decisao.item_id,
        situacao: av.decisao.situacao,
        empresa: dados.empresa,
        titulo: dados.titulo,
        prazo: dados.prazo,
        diasAtraso: dados.prazo === null ? null : Math.max(0, diasEntre(dados.prazo, entrada.hoje)),
        acao: textoAcao(av, destinatario, dados.responsaveisIds.includes(destinatario), nomesDe(dados.responsaveisIds), entrada.hoje),
      });
      porDestinatario.set(destinatario, doDestinatario);
    }
  }

  return [...porDestinatario.entries()]
    .map(([destinatario, itens]) => {
      const nome = colaboradores.get(destinatario)?.nome ?? destinatario;
      const ordenados = [...itens].sort(ordenar);
      return {
        destinatario,
        nome,
        itens: ordenados,
        corpo: mask(montarCorpo(nome, ordenados, maxItens)),
        decisao_ids: ordenados.map((i) => i.decisaoId),
      };
    })
    .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR') || a.destinatario.localeCompare(b.destinatario));
}

export interface MetadadosMensagem {
  runId: string;
  hoje: string;
  regraVersaoId: string;
  /** Canal previsto (padrão `whatsapp`). */
  canal?: string;
}

/** Converte a mensagem composta em `Mensagem` do outbox (status `rascunho`, NFR-2). */
export function paraMensagem(c: MensagemComposta, meta: MetadadosMensagem): Mensagem {
  const chave = chaveIdempotencia(
    c.destinatario,
    meta.hoje,
    c.itens.map((i) => `${i.itemTipo}:${i.itemId}`),
  );
  return {
    id: `msg-${chave.slice(0, 16)}`,
    run_id: meta.runId,
    canal: meta.canal ?? 'whatsapp',
    destinatario: c.destinatario,
    publico: 'interno',
    corpo: c.corpo,
    template: null,
    status: 'rascunho',
    enviada_em: null,
    externa_id: null,
    decisao_ids: [...c.decisao_ids],
    regra_versao_id: meta.regraVersaoId,
    chave_idempotencia: chave,
  };
}
