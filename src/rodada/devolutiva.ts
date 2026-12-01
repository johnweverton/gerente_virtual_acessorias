/**
 * Avisos sobre discordâncias (Story 2.12, FR-15 parcial, FR-26). Nada é enviado aqui: tudo entra
 * na fila como `rascunho`.
 * - `aviso_lider`: mostra à liderança de quem contestou o item e o argumento (decisão segue do gestor).
 * - `devolutiva`: conta a quem contestou o que o gestor decidiu, com o motivo informado.
 * Não são cobranças: `decisao_ids` fica vazio (não contam cobrança nem recebem discordância).
 */
import type { DadosFixtures } from '#src/cli/fixtures.js';
import type { ItemTipo, Mensagem } from '#src/domain/index.js';
import {
  MAX_ITENS_PADRAO,
  agruparItens,
  blocosNumerados,
  catalogo,
  chaveIdempotencia,
  chaveLivre,
  comChave,
  dataBr,
  descreverItem,
  linhasOcultas,
  negrito,
  primeiroNome,
  type CatalogoItens,
} from '#src/messaging/index.js';
import { mask as maskPadrao, type Mask } from '#src/privacy/index.js';
import { diasEntre } from '#src/rules/index.js';
import { aplicarCadastro, type EntradaCadastroTime, type Store } from '#src/store/index.js';
import type { Discordancia, Veredito } from './discordancia.js';

export interface ContextoAviso {
  store: Store;
  cadastro: readonly EntradaCadastroTime[];
  /** Foto do dia, usada para nomes, empresas e títulos. */
  fotos: DadosFixtures;
  hoje: string;
  runId: string;
  agora: () => Date;
  usuario: string;
  mask?: Mask;
}

export interface ResultadoAvisos {
  criadas: { id: string; destinatario: string; nome: string; itens: number }[];
  jaExistentes: number;
  semEnvio: { nome: string; motivo: 'sem_lider' | 'sem_whatsapp' | 'modo_sombra' }[];
}

/** Texto da resposta sem o prefixo de intenção gravado na auditoria (`discorda: ...`). */
const argumentoDe = (detalhe: string | null) => (detalhe ?? '').replace(/^discorda[^:]*:\s*/u, '').trim();

/** Blocos dos itens, sem número: resposta a estas mensagens não suspende nada. */
function listaItens(itens: readonly Discordancia[], cat: CatalogoItens, hoje: string): string[] {
  const grupos = agruparItens(
    itens.map((d) => {
      const [tipo = '', ...resto] = d.item.split(':');
      const { empresa, assunto, passo, prazo } = descreverItem(tipo as ItemTipo, resto.join(':'), cat);
      return { empresa, assunto, passo, prazo, diasAtraso: prazo === null ? null : Math.max(0, diasEntre(prazo, hoje)) };
    }),
  );
  return [...blocosNumerados(grupos.slice(0, MAX_ITENS_PADRAO), false), ...linhasOcultas(grupos, MAX_ITENS_PADRAO)];
}

export function corpoAvisoLider(lider: string, quem: string, itens: readonly Discordancia[], cat: CatalogoItens, hoje: string): string {
  const n = itens.length;
  return [
    negrito(`Oi, ${primeiroNome(lider)}!`),
    `${quem} contestou *${n} ${n === 1 ? 'item' : 'itens'}* da cobrança, ${n === 1 ? 'que fica suspenso' : 'que ficam suspensos'} até a decisão do gestor:`,
    '',
    ...listaItens(itens, cat, hoje),
    `*Resposta de ${primeiroNome(quem)}:*`,
    `"${argumentoDe(itens[0]?.argumento ?? null)}"`,
    '',
    'Se tiver alguma informação que ajude na decisão, responda aqui.',
  ].join('\n');
}

export function corpoDevolutiva(
  nome: string,
  veredito: Veredito,
  itens: readonly Discordancia[],
  motivo: string,
  ate: string | null,
  cat: CatalogoItens,
  hoje: string,
): string {
  const um = itens.length === 1;
  const efeito =
    veredito === 'aceitar'
      ? `Sua contestação foi aceita: ${um ? 'o item sai' : 'os itens saem'} da cobrança${ate === null ? '' : ` até ${dataBr(ate)}`}.`
      : `Sua contestação não foi aceita: ${um ? 'o item volta' : 'os itens voltam'} para a cobrança.`;
  return [
    negrito(`Oi, ${primeiroNome(nome)}!`),
    `O gestor avaliou sua resposta sobre ${um ? 'este item' : 'estes itens'}:`,
    '',
    ...listaItens(itens, cat, hoje),
    `*Decisão:* ${efeito}`,
    `*Motivo:* ${motivo.trim()}`,
    '',
    'Se ficou alguma dúvida, responda aqui.',
  ].join('\n');
}

/** Agrupa por pessoa e resposta: cada grupo vira uma mensagem. */
function agrupar(itens: readonly Discordancia[]): Discordancia[][] {
  const grupos = new Map<string, Discordancia[]>();
  for (const d of itens) {
    if (d.quem === null) continue;
    const chave = JSON.stringify([d.quem, d.mensagemId, d.argumento]);
    grupos.set(chave, [...(grupos.get(chave) ?? []), d]);
  }
  return [...grupos.values()];
}

async function enfileirar(
  c: ContextoAviso,
  r: ResultadoAvisos,
  destinatario: string,
  nome: string,
  template: 'aviso_lider' | 'devolutiva',
  rodada: string,
  itens: readonly Discordancia[],
  corpo: string,
): Promise<void> {
  const entrada = c.cadastro.find((e) => e.acessorias_user_id === destinatario);
  if (entrada?.whatsapp === null || entrada?.whatsapp === undefined) {
    r.semEnvio.push({ nome, motivo: 'sem_whatsapp' });
    return;
  }
  if (entrada.modo_envio !== 'assistido') {
    r.semEnvio.push({ nome, motivo: 'modo_sombra' });
    return;
  }
  const origem = itens[0]?.mensagemId === null ? undefined : await c.store.outbox.obter(itens[0]?.mensagemId ?? '');
  const chave = await chaveLivre(c.store.outbox, chaveIdempotencia(destinatario, `${template}:${rodada}`, itens.map((d) => d.item)));
  const m: Mensagem = comChave({
    id: `msg-${chave.slice(0, 16)}`,
    run_id: c.runId,
    canal: origem?.canal ?? 'whatsapp',
    destinatario,
    publico: 'interno',
    corpo: (c.mask ?? maskPadrao)(corpo),
    template,
    status: 'rascunho',
    enviada_em: null,
    externa_id: null,
    decisao_ids: [],
    regra_versao_id: origem?.regra_versao_id ?? 'sem-regra',
    chave_idempotencia: chave,
    gerada_em: c.hoje,
    ...(template === 'aviso_lider' ? { contestados: itens.map((d) => d.item) } : {}),
  }, chave);
  if (!(await c.store.outbox.registrar(m)).criada) {
    r.jaExistentes++;
    return;
  }
  r.criadas.push({ id: m.id, destinatario, nome, itens: itens.length });
  await c.store.auditoria.registrar({ em: c.agora().toISOString(), quem: c.usuario, acao: 'gerar', mensagemId: m.id, detalhe: `${template}: ${itens.length} item(ns)` });
}

function preparar(c: ContextoAviso) {
  const colaboradores = new Map(aplicarCadastro(c.fotos.colaboradores, c.cadastro).map((p) => [p.id, p]));
  return {
    colaboradores,
    cat: catalogo(c.fotos.solicitacoes, c.fotos.processos, c.fotos.empresas),
    nome: (id: string) => colaboradores.get(id)?.nome ?? `colaborador ${id}`,
  };
}

/** Rascunhos para a liderança de quem tem discordância aberta. Cada contestação é avisada uma vez. */
export async function avisarLideres(c: ContextoAviso, discordancias: readonly Discordancia[]): Promise<ResultadoAvisos> {
  const { colaboradores, cat, nome } = preparar(c);
  const r: ResultadoAvisos = { criadas: [], jaExistentes: 0, semEnvio: [] };
  const abertos = new Set(discordancias.filter((d) => d.situacao === 'aberta').map((d) => d.item));
  const avisados = new Set<string>();
  for (const m of await c.store.outbox.listar()) {
    if (m.template !== 'aviso_lider' || m.status === 'descartada' || m.contestados === undefined) continue;
    // Já enviado: a liderança sabe. Ainda não enviado: vale enquanto todos os itens seguirem em aberto.
    const enviado = m.status !== 'rascunho' && m.status !== 'aprovada';
    if (enviado || m.contestados.every((i) => abertos.has(i))) for (const i of m.contestados) avisados.add(i);
  }
  for (const grupo of agrupar(discordancias.filter((d) => d.situacao === 'aberta'))) {
    const itens = grupo.filter((d) => !avisados.has(d.item));
    if (itens.length === 0) {
      r.jaExistentes++;
      continue;
    }
    const quem = itens[0]?.quem ?? '';
    const lider = colaboradores.get(quem)?.lider_id ?? null;
    if (lider === null || lider === quem) {
      r.semEnvio.push({ nome: nome(quem), motivo: 'sem_lider' });
      continue;
    }
    const corpo = corpoAvisoLider(nome(lider), nome(quem), itens, cat, c.hoje);
    await enfileirar(c, r, lider, nome(lider), 'aviso_lider', itens[0]?.em ?? '', itens, corpo);
  }
  return r;
}

/** Rascunhos de devolutiva a quem contestou, sobre os itens decididos agora. */
export async function criarDevolutivas(
  c: ContextoAviso,
  decididas: readonly Discordancia[],
  decisao: { veredito: Veredito; motivo: string; ate: string | null },
): Promise<ResultadoAvisos> {
  const { cat, nome } = preparar(c);
  const r: ResultadoAvisos = { criadas: [], jaExistentes: 0, semEnvio: [] };
  for (const itens of agrupar(decididas)) {
    const quem = itens[0]?.quem ?? '';
    const corpo = corpoDevolutiva(nome(quem), decisao.veredito, itens, decisao.motivo, decisao.ate, cat, c.hoje);
    await enfileirar(c, r, quem, nome(quem), 'devolutiva', c.agora().toISOString(), itens, corpo);
  }
  return r;
}

export function renderAvisos(r: ResultadoAvisos): string {
  const motivos = { sem_lider: 'sem líder no cadastro', sem_whatsapp: 'sem WhatsApp', modo_sombra: 'modo sombra' };
  const l = [
    `Mensagens novas na fila (rascunho): ${r.criadas.length}${r.jaExistentes > 0 ? ` (já existiam: ${r.jaExistentes})` : ''}`,
    ...r.criadas.map((m) => `  ${m.id} → ${m.nome} (${m.itens} ${m.itens === 1 ? 'item' : 'itens'})`),
    ...r.semEnvio.map((s) => `  Sem mensagem: ${s.nome} (${motivos[s.motivo]})`),
  ];
  if (r.criadas.length > 0) l.push('Revise com "fila ver <id>", aprove e envie. Nada foi enviado.');
  return `${l.join('\n')}\n`;
}
