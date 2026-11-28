/**
 * Pipeline do `preview` em modo sombra (Story 1.6 AC 1, 2, 7, 9):
 * fixtures → mapper (1.2) + `mask` (1.4) → motor (1.3) → compositor + outbox em `sombra` (1.5).
 * Sem rede, sem variáveis de ambiente; o canal é um `FakeChannel` que nunca é chamado.
 */
import { readFile } from 'node:fs/promises';
import type { Colaborador, Decisao, Interacao, ItemTipo, Mensagem, PublicoMensagem, Situacao, Solicitacao } from '#src/domain/index.js';
import {
  FakeChannel,
  InMemoryOutboxRepository,
  ServicoEnvio,
  catalogo,
  compor,
  descreverItem,
  paraMensagem,
} from '#src/messaging/index.js';
import { mask as maskPadrao, type Mask } from '#src/privacy/index.js';
import {
  avaliar,
  validarRegras,
  type CommentClassifier,
  type EstadoMotor,
  type MotivoElegibilidade,
  type Regras,
} from '#src/rules/index.js';
import { aplicarCadastro, type EntradaCadastroTime } from '#src/store/index.js';
import { lerFixtures, semBom } from './fixtures.js';

/** Arquivo de regras ausente ou inválido (código de saída 3). */
export class RegrasError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'RegrasError';
  }
}

export async function carregarRegras(caminho: string): Promise<Regras> {
  let texto: string;
  try {
    texto = await readFile(caminho, 'utf8');
  } catch (erro) {
    throw new RegrasError(`Arquivo de regras não encontrado ou ilegível: ${caminho}.`, { cause: erro });
  }
  let json: unknown;
  try {
    json = JSON.parse(semBom(texto));
  } catch (erro) {
    const motivo = erro instanceof Error ? erro.message : String(erro);
    throw new RegrasError(`Arquivo de regras não é JSON válido (${caminho}): ${motivo}`, { cause: erro });
  }
  try {
    return validarRegras(json);
  } catch (erro) {
    const motivo = erro instanceof Error ? erro.message : String(erro);
    throw new RegrasError(motivo, { cause: erro });
  }
}

export interface OpcoesPreview {
  pasta: string;
  /** `YYYY-MM-DD`, já validada. */
  data: string;
  regras: Regras;
  runId: string;
  mask?: Mask;
  /**
   * Story 2.3 AC 5 e 8: estado vindo do Store (substitui o `estado.json` das fixtures) e,
   * se houver, o cadastro do time mesclado sobre os colaboradores.
   */
  dados?: { estado: EstadoMotor; cadastro: readonly EntradaCadastroTime[] | null };
  /**
   * Story 2.4: pré-classificação dos comentários (ex.: com o Claude) antes do motor.
   * Recebe as solicitações, interações (já mascaradas) e colaboradores e devolve o
   * classificador síncrono que o motor vai usar, com um resumo para a saída.
   */
  preClassificar?: (dados: {
    /** Data de referência (`YYYY-MM-DD`): só solicitações elegíveis nessa data vão ao modelo. */
    hoje: string;
    solicitacoes: readonly Solicitacao[];
    interacoes: readonly Interacao[];
    colaboradores: readonly Colaborador[];
  }) => Promise<{ classificador: CommentClassifier; resumo: Record<string, string | number> }>;
}

export interface DecisaoPreview {
  decisao: Decisao;
  destinatarios: string[];
  publico: PublicoMensagem | null;
}

export interface ItemResumo {
  item_tipo: ItemTipo;
  item_id: string;
  situacao: Situacao;
  empresa: string;
  titulo: string;
}

export interface MensagemPreview {
  mensagem: Mensagem;
  nome: string;
  quantidadeItens: number;
}

export interface ResultadoPreview {
  runId: string;
  data: string;
  regras: Regras;
  /** Itens no `estado.json`, ou `null` quando o arquivo não existe (estado padrão). */
  estadoItens: number | null;
  /** De onde veio o estado: `estado.json` das fixtures, pasta de dados (`--dados`) ou padrão. */
  estadoOrigem: 'estado.json' | 'dados' | 'padrao';
  /** Presente só quando houve pré-classificação (Story 2.4): métricas do classificador. */
  classificacao?: Record<string, string | number>;
  decisoes: DecisaoPreview[];
  mensagens: MensagemPreview[];
  naoCobrados: ItemResumo[];
  dependeCliente: ItemResumo[];
  semDestinatario: ItemResumo[];
  naoElegiveis: { item_tipo: ItemTipo; item_id: string; motivo: MotivoElegibilidade }[];
  /** Chamadas a `send` (sempre 0 em modo sombra). */
  envios: number;
}

const NAO_COBRADAS: readonly Situacao[] = ['acompanhada', 'orgao_publico_protocolo', 'em_validacao'];

export async function executarPreview(opcoes: OpcoesPreview): Promise<ResultadoPreview> {
  const mask = opcoes.mask ?? maskPadrao;
  const fixtures = await lerFixtures(opcoes.pasta, mask);
  const cadastro = opcoes.dados?.cadastro ?? null;
  const dados = {
    ...fixtures,
    estado: opcoes.dados === undefined ? fixtures.estado : opcoes.dados.estado,
    colaboradores: cadastro === null ? fixtures.colaboradores : aplicarCadastro(fixtures.colaboradores, cadastro),
  };
  const estadoOrigem: ResultadoPreview['estadoOrigem'] =
    opcoes.dados !== undefined ? 'dados' : fixtures.estado === null ? 'padrao' : 'estado.json';
  const pre =
    opcoes.preClassificar === undefined
      ? undefined
      : await opcoes.preClassificar({
          hoje: opcoes.data,
          solicitacoes: dados.solicitacoes,
          interacoes: dados.interacoes,
          colaboradores: dados.colaboradores,
        });
  const resultado = avaliar({
    ...(pre === undefined ? {} : { classificador: pre.classificador }),
    runId: opcoes.runId,
    hoje: opcoes.data,
    regras: opcoes.regras,
    solicitacoes: dados.solicitacoes,
    processos: dados.processos,
    interacoes: dados.interacoes,
    colaboradores: dados.colaboradores,
    departamentos: dados.departamentos,
    ...(dados.estado === null ? {} : { estado: dados.estado }),
  });

  const compostas = compor({
    hoje: opcoes.data,
    avaliacoes: resultado.avaliacoes,
    solicitacoes: dados.solicitacoes,
    processos: dados.processos,
    empresas: dados.empresas,
    colaboradores: dados.colaboradores,
    mask,
  });

  const canal = new FakeChannel();
  const servico = new ServicoEnvio({
    repositorio: new InMemoryOutboxRepository(),
    canal,
    modo: 'sombra',
    agora: () => {
      /* v8 ignore next -- modo sombra nunca envia, portanto nunca lê o relógio */
      throw new Error('modo sombra não envia');
    },
    mask,
  });
  const registradas = await servico.processar(
    compostas.map((c) => paraMensagem(c, { runId: opcoes.runId, hoje: opcoes.data, regraVersaoId: resultado.regra_versao_id })),
  );

  const cat = catalogo(dados.solicitacoes, dados.processos, dados.empresas);
  const resumo = (d: Decisao): ItemResumo => {
    const desc = descreverItem(d.item_tipo, d.item_id, cat);
    return { item_tipo: d.item_tipo, item_id: d.item_id, situacao: d.situacao, empresa: mask(desc.empresa), titulo: mask(desc.titulo) };
  };

  const av = resultado.avaliacoes;
  return {
    runId: opcoes.runId,
    data: opcoes.data,
    regras: opcoes.regras,
    estadoItens: dados.estado === null ? null : dados.estado.tamanho,
    estadoOrigem,
    ...(pre === undefined ? {} : { classificacao: pre.resumo }),
    decisoes: av.map((a) => ({
      decisao: { ...a.decisao, justificativa: mask(a.decisao.justificativa) },
      destinatarios: a.destinatarios,
      publico: a.publico,
    })),
    mensagens: registradas.map((m, i) => ({
      mensagem: m,
      nome: compostas[i]?.nome ?? m.destinatario,
      quantidadeItens: compostas[i]?.itens.length ?? 0,
    })),
    naoCobrados: av.filter((a) => NAO_COBRADAS.includes(a.decisao.situacao)).map((a) => resumo(a.decisao)),
    dependeCliente: av.filter((a) => a.decisao.situacao === 'depende_cliente').map((a) => resumo(a.decisao)),
    semDestinatario: av
      .filter((a) => a.publico === null && !NAO_COBRADAS.includes(a.decisao.situacao) && a.decisao.situacao !== 'depende_cliente')
      .map((a) => resumo(a.decisao)),
    naoElegiveis: resultado.naoElegiveis.map((n) => ({ item_tipo: n.itemTipo, item_id: n.itemId, motivo: n.motivo })),
    envios: canal.chamadas,
  };
}
