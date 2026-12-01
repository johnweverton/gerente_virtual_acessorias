/**
 * Envio das mensagens aprovadas (Story 2.6 AC 3, FR-12).
 * Só `aprovada` sai; sem confirmação explícita, nada é enviado (prévia).
 * O destinatário real é o WhatsApp do cadastro do time. Depois do envio, aplica a cobrança no
 * estado (`aplicarEnvio`) e consulta o status de entrega das mensagens em trânsito.
 */
import type { Mensagem, StatusMensagem } from '#src/domain/index.js';
import { transicionar, type OutboundMessage, type SendResult } from '#src/messaging/index.js';
import { itemSuspenso } from '#src/rules/index.js';
import { aplicarEnvio, itemDaDecisao, type EntradaCadastroTime, type Store } from '#src/store/index.js';

export interface CanalEnvio {
  send(msg: OutboundMessage): Promise<SendResult>;
  consultarStatus?(externaId: string): Promise<{ statusOutbox: Extract<StatusMensagem, 'enviada' | 'entregue' | 'lida' | 'falhou'> | null }>;
}

export interface OpcoesEnviar {
  store: Store;
  canal: CanalEnvio;
  cadastro: readonly EntradaCadastroTime[];
  hoje: string;
  agora: () => Date;
  usuario: string;
  confirmar: boolean;
  /** IDs conferidos manualmente no Zappy que podem ser reenviados (limpa o marcador `enviando`). */
  liberar?: readonly string[];
}

/** Marcador gravado antes de chamar o canal (QA ENVIO-001). */
export const chaveEnviando = (mensagemId: string) => `enviando:${mensagemId}`;

export interface ResultadoEnviar {
  confirmado: boolean;
  /** Na prévia: as que seriam enviadas; confirmado: as enviadas. */
  enviadas: { id: string; destinatario: string }[];
  falhas: { id: string; destinatario: string; motivo: string; erro: string; incerta?: true }[];
  semNumero: { id: string; destinatario: string }[];
  /** Mensagens com item que entrou em discordância depois de geradas: não saem. */
  comItemSuspenso: { id: string; destinatario: string; itens: number }[];
  /** Geradas em outro dia ou aviso sobre item já decidido: não saem. */
  vencidas: { id: string; destinatario: string; motivo: 'outro_dia' | 'aviso_decidido' }[];
  /** Envio interrompido no meio (o processo caiu): pode ter saído. Conferir no Zappy antes de liberar. */
  pendentes: { id: string; destinatario: string }[];
  statusAtualizados: number;
}

export async function enviarAprovadas(o: OpcoesEnviar): Promise<ResultadoEnviar> {
  const numeros = new Map(o.cadastro.map((e) => [e.acessorias_user_id, e]));
  const aprovadas = (await o.store.outbox.listar()).filter((m) => m.status === 'aprovada');
  const r: ResultadoEnviar = { confirmado: o.confirmar, enviadas: [], falhas: [], semNumero: [], comItemSuspenso: [], vencidas: [], pendentes: [], statusAtualizados: 0 };
  for (const id of o.liberar ?? []) {
    await o.store.kv.salvar(chaveEnviando(id), false);
    await o.store.auditoria.registrar({ em: o.agora().toISOString(), quem: o.usuario, acao: 'liberar_envio', mensagemId: id });
  }
  for (const m of aprovadas) {
    const pessoa = numeros.get(m.destinatario);
    if (pessoa?.whatsapp === null || pessoa?.whatsapp === undefined || pessoa.modo_envio !== 'assistido') {
      r.semNumero.push({ id: m.id, destinatario: m.destinatario });
      continue;
    }
    if ((await o.store.kv.obter(chaveEnviando(m.id))) === true) {
      r.pendentes.push({ id: m.id, destinatario: m.destinatario });
      continue;
    }
    const vencida = await motivoVencida(o.store, m, o.hoje);
    if (vencida !== null) {
      r.vencidas.push({ id: m.id, destinatario: m.destinatario, motivo: vencida });
      continue;
    }
    const suspensos = await contarSuspensos(o.store, m, o.hoje);
    if (suspensos > 0) {
      r.comItemSuspenso.push({ id: m.id, destinatario: m.destinatario, itens: suspensos });
      continue;
    }
    if (!o.confirmar) {
      r.enviadas.push({ id: m.id, destinatario: m.destinatario });
      continue;
    }
    await o.store.kv.salvar(chaveEnviando(m.id), true);
    const resultado = await o.canal.send({
      mensagemId: m.id,
      para: pessoa.whatsapp,
      publico: m.publico,
      corpo: m.corpo,
      chaveIdempotencia: m.chave_idempotencia,
    });
    const em = o.agora().toISOString();
    if (!resultado.ok) {
      r.falhas.push({
        id: m.id,
        destinatario: m.destinatario,
        motivo: resultado.motivo ?? 'retentavel',
        erro: resultado.erro,
        ...(resultado.incerta === true ? { incerta: true as const } : {}),
      });
      await o.store.auditoria.registrar({ em, quem: o.usuario, acao: 'falha_envio', mensagemId: m.id, detalhe: resultado.erro });
      // Só libera o reenvio quando é certo que não saiu; na dúvida, fica pendente (QA-10).
      if (resultado.incerta !== true) await o.store.kv.salvar(chaveEnviando(m.id), false);
      continue;
    }
    const enviada = transicionar(m, 'enviada', { externaId: resultado.externaId, em });
    await o.store.outbox.salvar(enviada);
    await aplicarEnvio(o.store, enviada, o.hoje);
    await o.store.auditoria.registrar({ em, quem: o.usuario, acao: 'enviar', mensagemId: m.id });
    await o.store.kv.salvar(chaveEnviando(m.id), false);
    r.enviadas.push({ id: m.id, destinatario: m.destinatario });
  }
  if (o.confirmar) r.statusAtualizados = await atualizarStatusEntrega(o.store, o.canal);
  return r;
}

/** Dia de geração; em mensagens anteriores ao campo, o dia do `run_id` (UTC). Sem nenhum dos dois, vale o dia de hoje. */
function dataDaGeracao(m: Mensagem): string | null {
  if (m.gerada_em !== undefined) return m.gerada_em;
  const r = /^run-(\d{4})(\d{2})(\d{2})T/u.exec(m.run_id);
  return r === null ? null : `${r[1] ?? ''}-${r[2] ?? ''}-${r[3] ?? ''}`;
}

function diaAnterior(dia: string): string {
  const d = new Date(`${dia}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

async function motivoVencida(store: Store, m: Mensagem, hoje: string): Promise<'outro_dia' | 'aviso_decidido' | null> {
  // A devolutiva continua verdadeira no dia seguinte; as demais dependem do dia em que foram geradas.
  // Mensagens anteriores ao campo `gerada_em` usam o dia do run_id, com 1 dia de tolerância (UTC).
  const dia = dataDaGeracao(m);
  if (m.template !== 'devolutiva' && dia !== null && dia !== hoje && dia !== diaAnterior(hoje)) return 'outro_dia';
  if (m.template !== 'devolutiva' && m.gerada_em !== undefined && m.gerada_em !== hoje) return 'outro_dia';
  if (m.contestados === undefined) return null;
  const abertos = new Set((await store.estado.listar()).filter((e) => e.discordanciaAberta).map((e) => `${e.itemTipo}:${e.itemId}`));
  return m.contestados.every((i) => abertos.has(i)) ? null : 'aviso_decidido';
}

async function contarSuspensos(store: Store, m: Mensagem, hoje: string): Promise<number> {
  let n = 0;
  for (const d of m.decisao_ids) {
    const item = itemDaDecisao(d);
    const estado = item === null ? undefined : await store.estado.obter(item.itemTipo, item.itemId);
    if (estado !== undefined && itemSuspenso(estado, hoje)) n++;
  }
  return n;
}

const ORDEM: readonly StatusMensagem[] = ['enviada', 'entregue', 'lida'];

/** Avança `m` até `alvo` pelos estados válidos (`enviada → entregue → lida`, ou `→ falhou`). */
export function avancarStatus(m: Mensagem, alvo: Extract<StatusMensagem, 'enviada' | 'entregue' | 'lida' | 'falhou'>): Mensagem {
  if (alvo === 'falhou') return m.status === 'enviada' || m.status === 'entregue' ? transicionar(m, 'falhou') : m;
  const de = ORDEM.indexOf(m.status);
  const ate = ORDEM.indexOf(alvo);
  if (de < 0 || ate <= de) return m;
  let atual = m;
  for (const s of ORDEM.slice(de + 1, ate + 1)) atual = transicionar(atual, s);
  return atual;
}

/** Consulta o status das mensagens `enviada|entregue` e atualiza o outbox. Devolve quantas mudaram. */
export async function atualizarStatusEntrega(store: Store, canal: CanalEnvio): Promise<number> {
  if (canal.consultarStatus === undefined) return 0;
  let mudou = 0;
  for (const m of await store.outbox.listar()) {
    if ((m.status !== 'enviada' && m.status !== 'entregue') || m.externa_id === null) continue;
    try {
      const s = await canal.consultarStatus(m.externa_id);
      if (s.statusOutbox === null) continue;
      const nova = avancarStatus(m, s.statusOutbox);
      if (nova.status !== m.status) {
        await store.outbox.salvar(nova);
        mudou++;
      }
    } catch {
      // status é informativo: falha de consulta não interrompe o envio
    }
  }
  return mudou;
}

export function renderEnvio(r: ResultadoEnviar): string {
  const l = [
    r.confirmado ? `Enviadas: ${r.enviadas.length}` : `PRÉVIA (nada foi enviado; use --confirmar): ${r.enviadas.length} mensagem(ns) seriam enviadas`,
    ...r.enviadas.map((e) => `  ${e.id} → ${e.destinatario}`),
  ];
  if (r.falhas.length > 0) l.push(`Falhas: ${r.falhas.length}`, ...r.falhas.map((f) => `  ${f.id} → ${f.destinatario}: ${f.motivo} — ${f.erro}`));
    if (r.falhas.some((f) => f.incerta)) l.push('  Falha sem confirmação: a mensagem pode ter saído. Confira no Zappy antes de usar --liberar <id>.');
  if (r.semNumero.length > 0) {
    l.push(`Sem WhatsApp ou em modo sombra no cadastro (não enviadas): ${r.semNumero.length}`, ...r.semNumero.map((s) => `  ${s.id} → ${s.destinatario}`));
  }
  if (r.comItemSuspenso.length > 0) {
    l.push(
      `Com item suspenso por discordância (não enviadas): ${r.comItemSuspenso.length}`,
      ...r.comItemSuspenso.map((s) => `  ${s.id} → ${s.destinatario} (${s.itens} suspenso(s))`),
      '  Descarte com "fila descartar <id>" e gere de novo com "cobrar".',
    );
  }
  if (r.vencidas.length > 0) {
    const motivos = { outro_dia: 'gerada em outro dia', aviso_decidido: 'aviso sobre item já decidido' };
    l.push(
      `Vencidas (não enviadas): ${r.vencidas.length}`,
      ...r.vencidas.map((v) => `  ${v.id} → ${v.destinatario}: ${motivos[v.motivo]}`),
      '  Descarte com "fila descartar <id>".',
    );
  }
  if (r.pendentes.length > 0) {
    l.push(
      `Pendentes de verificação (um envio anterior foi interrompido e pode ter saído): ${r.pendentes.length}`,
      ...r.pendentes.map((p) => `  ${p.id} → ${p.destinatario}`),
      '  Confira no Zappy. Se a mensagem não chegou, reenvie com: enviar --confirmar --liberar <id>',
    );
  }
  if (r.confirmado) l.push(`Status de entrega atualizados: ${r.statusAtualizados}`);
  return `${l.join('\n')}\n`;
}
