/**
 * Compositor de mensagens por pessoa (Story 1.5 AC 7 e 8, FR-9, FR-10).
 *
 * - Uma mensagem por destinatário interno; só entram itens com ação de cobrança
 *   (`parada`, `depende_colega`, `grave`, `sem_retorno`).
 * - No máximo 4 blocos numerados (itens repetidos se agrupam; Story 2.13); o excedente vira
 *   "E mais X pendências." (sem link; Épico 3). Layout em `formato.ts`.
 * - Cada bloco: empresa, assunto, passo, dias de atraso e ação com o prazo dela.
 * - Ordem: gravidade da situação e depois mais dias de atraso.
 * - Fecho com porta aberta para discordar.
 * - O corpo final passa por `mask` (defesa extra: título e nome da empresa vêm crus da API).
 */
import type { Colaborador, Empresa, ItemTipo, Mensagem, Processo, Situacao, Solicitacao } from '#src/domain/index.js';
import { mask as maskPadrao, type Mask } from '#src/privacy/index.js';
import { diasEntre, proximoDiaUtil, type AvaliacaoItem } from '#src/rules/index.js';
import { agruparItens, blocosNumerados, dataBr, linhasOcultas, negrito, plural, primeiroNome } from './formato.js';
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
  assunto: string;
  passo: string | null;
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
  /** Decisões de cada bloco numerado no corpo (posição 0 = item 1). */
  numeracao: string[][];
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

export interface DescricaoItem {
  empresa: string;
  titulo: string;
  /** Título sem o passo. */
  assunto: string;
  passo: string | null;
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
    const titulo = s?.titulo !== undefined && s.titulo !== '' ? s.titulo : `Solicitação ${itemId}`;
    return {
      empresa: nomeEmpresa(s?.empresa_id ?? null),
      titulo,
      assunto: titulo,
      passo: null,
      prazo: s?.prazo ?? null,
      responsaveisIds: s?.responsaveis_ids ?? lista(s?.responsavel_id),
    };
  }
  const p = cat.processos.get(itemId);
  const matriz = p?.matriz !== undefined && p.matriz !== '' ? p.matriz : `Processo ${itemId}`;
  return {
    empresa: nomeEmpresa(p?.empresa_id ?? null),
    titulo: p?.passo_atual ? `${matriz} (passo: ${p.passo_atual})` : matriz,
    assunto: matriz,
    passo: p?.passo_atual ? p.passo_atual : null,
    prazo: p?.prazo ?? null,
    responsaveisIds: lista(p?.responsavel_id),
  };
}

function textoAcao(av: AvaliacaoItem, destinatario: string, ehResponsavel: boolean, responsavel: string, hoje: string): string {
  const ate = `até ${dataBr(hoje)}`;
  // Plano de conclusão pede preparo: vence no próximo dia útil, não no mesmo dia.
  const planoAte = `até ${dataBr(proximoDiaUtil(hoje))}`;
  switch (av.decisao.situacao) {
    case 'grave':
      return ehResponsavel
        ? `atraso grave; trate como prioridade e informe o plano de conclusão ${planoAte}.`
        : `atraso grave com ${responsavel}; apoie e defina o plano de conclusão ${planoAte}.`;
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

function montarCorpo(nome: string, grupos: readonly ItemComposto[][], maxItens: number): string {
  const total = grupos.reduce((n, g) => n + g.length, 0);
  return [
    negrito(`Olá, ${primeiroNome(nome)}!`),
    `Você tem *${plural(total, 'pendência', 'pendências')}* para tratar.${grupos.length > maxItens ? ' Estas são as prioritárias:' : ''}`,
    '',
    ...blocosNumerados(grupos.slice(0, maxItens)),
    ...linhasOcultas(grupos, maxItens),
    '*Como contestar*',
    'Responda com o número do item e o motivo. Ex.: _item 2 não procede_',
    'As pendências desse item ficam suspensas até o gestor avaliar.',
  ].join('\n');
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
        assunto: dados.assunto,
        passo: dados.passo,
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
      const grupos = agruparItens([...itens].sort(ordenar));
      const ordenados = grupos.flat();
      return {
        destinatario,
        nome,
        itens: ordenados,
        corpo: mask(montarCorpo(nome, grupos, maxItens)),
        decisao_ids: ordenados.map((i) => i.decisaoId),
        numeracao: grupos.slice(0, maxItens).map((g) => g.map((i) => i.decisaoId)),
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

/** Troca a chave (e o ID, derivado dela) da mensagem. */
export function comChave(m: Mensagem, chave: string): Mensagem {
  return chave === m.chave_idempotencia ? m : { ...m, chave_idempotencia: chave, id: `msg-${chave.slice(0, 16)}` };
}

/** Decisões por número mostrado. Mensagens sem `numeracao` (anteriores à 2.13) numeram uma a uma. */
export function numeracaoDe(m: Mensagem): string[][] {
  return m.numeracao ?? m.decisao_ids.slice(0, MAX_ITENS_PADRAO).map((d) => [d]);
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
    numeracao: c.numeracao.map((g) => [...g]),
    gerada_em: meta.hoje,
    regra_versao_id: meta.regraVersaoId,
    chave_idempotencia: chave,
  };
}
