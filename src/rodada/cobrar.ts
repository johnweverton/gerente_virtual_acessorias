/**
 * Cobrança da manhã em modo assistido (Story 2.6 AC 1 e 5, FR-10).
 * Foto do dia → motor (estado do Store + cadastro do time) → compositor → outbox como `rascunho`.
 * Nada é enviado aqui: o gestor revisa a fila e só as mensagens aprovadas saem (`enviar`).
 */
import { lerFixtures } from '#src/cli/fixtures.js';
import { chaveLivre, comChave, compor, paraMensagem } from '#src/messaging/index.js';
import { mask as maskPadrao, type Mask } from '#src/privacy/index.js';
import { EstadoMotor, avaliar, type CommentClassifier, type Regras } from '#src/rules/index.js';
import { aplicarCadastro, type EntradaCadastroTime, type Store } from '#src/store/index.js';
import type { Colaborador, Interacao, Solicitacao } from '#src/domain/index.js';

export type PreClassificar = (dados: {
  /** Data de referência (`YYYY-MM-DD`): só solicitações elegíveis nessa data vão ao modelo. */
  hoje: string;
  solicitacoes: readonly Solicitacao[];
  interacoes: readonly Interacao[];
  colaboradores: readonly Colaborador[];
}) => Promise<{ classificador: CommentClassifier; resumo: Record<string, string | number> }>;

export interface OpcoesCobrar {
  /** Pasta da foto do dia (`coletar` ou fixtures). */
  fotos: string;
  store: Store;
  cadastro: readonly EntradaCadastroTime[];
  regras: Regras;
  hoje: string;
  runId: string;
  agora: () => Date;
  usuario: string;
  mask?: Mask;
  preClassificar?: PreClassificar;
}

export interface ResultadoCobrar {
  criadas: { id: string; destinatario: string; nome: string; itens: number }[];
  jaExistentes: number;
  /** Mensagens não geradas: colaborador sem WhatsApp no cadastro ou em modo sombra. */
  semEnvio: { destinatario: string; nome: string; motivo: 'sem_whatsapp' | 'modo_sombra' }[];
  classificacao?: Record<string, string | number>;
}

export async function cobrar(o: OpcoesCobrar): Promise<ResultadoCobrar> {
  const mask = o.mask ?? maskPadrao;
  const inicio = o.agora().toISOString();
  const fotos = await lerFixtures(o.fotos, mask);
  const colaboradores = aplicarCadastro(fotos.colaboradores, o.cadastro);
  const estado = new EstadoMotor(await o.store.estado.listar());
  const pre =
    o.preClassificar === undefined
      ? undefined
      : await o.preClassificar({ hoje: o.hoje, solicitacoes: fotos.solicitacoes, interacoes: fotos.interacoes, colaboradores });
  const avaliacao = avaliar({
    runId: o.runId,
    hoje: o.hoje,
    regras: o.regras,
    solicitacoes: fotos.solicitacoes,
    processos: fotos.processos,
    interacoes: fotos.interacoes,
    colaboradores,
    departamentos: fotos.departamentos,
    estado,
    ...(pre === undefined ? {} : { classificador: pre.classificador }),
  });
  const compostas = compor({
    hoje: o.hoje,
    avaliacoes: avaliacao.avaliacoes,
    solicitacoes: fotos.solicitacoes,
    processos: fotos.processos,
    empresas: fotos.empresas,
    colaboradores,
    mask,
  });

  const porId = new Map(colaboradores.map((c) => [c.id, c]));
  const resultado: ResultadoCobrar = { criadas: [], jaExistentes: 0, semEnvio: [] };
  for (const c of compostas) {
    const colab = porId.get(c.destinatario);
    if (colab?.whatsapp === null || colab?.whatsapp === undefined) {
      resultado.semEnvio.push({ destinatario: c.destinatario, nome: c.nome, motivo: 'sem_whatsapp' });
      continue;
    }
    if (colab.modo_envio !== 'assistido') {
      resultado.semEnvio.push({ destinatario: c.destinatario, nome: c.nome, motivo: 'modo_sombra' });
      continue;
    }
    const base = paraMensagem(c, { runId: o.runId, hoje: o.hoje, regraVersaoId: avaliacao.regra_versao_id });
    const m = comChave(base, await chaveLivre(o.store.outbox, base.chave_idempotencia));
    const r = await o.store.outbox.registrar(m);
    if (!r.criada) {
      resultado.jaExistentes++;
      continue;
    }
    resultado.criadas.push({ id: m.id, destinatario: c.destinatario, nome: c.nome, itens: c.itens.length });
    await o.store.auditoria.registrar({ em: inicio, quem: o.usuario, acao: 'gerar', mensagemId: m.id, detalhe: `${c.itens.length} item(ns) para ${c.nome}` });
  }
  if (pre !== undefined) resultado.classificacao = pre.resumo;
  await o.store.execucoes.registrar({
    run_id: o.runId,
    comando: 'cobrar',
    inicio,
    fim: o.agora().toISOString(),
    status: 'ok',
    detalhes: { criadas: resultado.criadas.length, jaExistentes: resultado.jaExistentes, semEnvio: resultado.semEnvio.length, ...(pre === undefined ? {} : { classificacao: pre.resumo }) },
  });
  return resultado;
}
