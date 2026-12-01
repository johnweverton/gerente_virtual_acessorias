/**
 * Outbox transacional (Story 1.5 AC 4 e 5, Arq §4.5).
 * A mensagem é gravada como `rascunho` antes de qualquer chamada ao canal;
 * a chave de idempotência impede duplicatas e permite reenvio seguro.
 */
import { createHash } from 'node:crypto';
import type { DataHoraISO, Mensagem, StatusMensagem } from '#src/domain/index.js';

/**
 * Transições válidas (Arq §4.5): fluxo linear + `rascunho|aprovada → descartada`.
 * Story 2.1: a entrega pode falhar depois do envio (`enviada|entregue → falhou`, ex.: janela de 24h);
 * `falhou → aprovada` permite reaprovar para reenvio.
 */
export const TRANSICOES: Readonly<Record<StatusMensagem, readonly StatusMensagem[]>> = {
  rascunho: ['aprovada', 'descartada'],
  aprovada: ['enviada', 'descartada'],
  enviada: ['entregue', 'falhou'],
  entregue: ['lida', 'falhou'],
  lida: ['respondida'],
  respondida: [],
  descartada: [],
  falhou: ['aprovada'],
};

export class TransicaoInvalidaError extends Error {
  constructor(
    readonly mensagemId: string,
    readonly de: StatusMensagem,
    readonly para: StatusMensagem,
  ) {
    super(`Transição inválida da mensagem ${mensagemId}: ${de} → ${para}.`);
    this.name = 'TransicaoInvalidaError';
  }
}

export class MensagemNaoEncontradaError extends Error {
  constructor(readonly mensagemId: string) {
    super(`Mensagem ${mensagemId} não encontrada no outbox.`);
    this.name = 'MensagemNaoEncontradaError';
  }
}

export function transicaoValida(de: StatusMensagem, para: StatusMensagem): boolean {
  return TRANSICOES[de].includes(para);
}

export interface DadosTransicao {
  /** Obrigatório ao passar para `enviada`. */
  externaId?: string;
  /** Obrigatório ao passar para `enviada`. */
  em?: DataHoraISO;
}

/** Função pura: devolve a mensagem no novo status ou lança `TransicaoInvalidaError`. */
export function transicionar(m: Mensagem, para: StatusMensagem, dados: DadosTransicao = {}): Mensagem {
  if (!transicaoValida(m.status, para)) throw new TransicaoInvalidaError(m.id, m.status, para);
  if (para === 'enviada') {
    if (dados.externaId === undefined || dados.em === undefined) {
      throw new RangeError('Transição para "enviada" exige externaId e data de envio.');
    }
    return { ...m, status: para, externa_id: dados.externaId, enviada_em: dados.em };
  }
  return { ...m, status: para };
}

/**
 * Chave de idempotência = hash estável de destinatário + data + IDs de itens ordenados.
 * A ordem dos itens não importa; itens repetidos contam uma vez.
 */
export function chaveIdempotencia(destinatario: string, data: string, itemIds: readonly string[]): string {
  const itens = [...new Set(itemIds)].sort();
  const base = JSON.stringify([destinatario, data, itens]);
  return createHash('sha256').update(base).digest('hex');
}

/**
 * Chave de idempotência para registrar uma mensagem: a própria, ou uma variante quando a
 * mensagem anterior com ela foi descartada (permite gerar de novo no mesmo dia).
 */
export async function chaveLivre(repo: Pick<OutboxRepository, 'porChave'>, chave: string): Promise<string> {
  for (let n = 0; ; n++) {
    const candidata = n === 0 ? chave : createHash('sha256').update(`${chave}:${n}`).digest('hex');
    const existente = await repo.porChave(candidata);
    if (existente === undefined || existente.status !== 'descartada') return candidata;
  }
}

export interface ResultadoRegistro {
  mensagem: Mensagem;
  /** `false` quando já existia mensagem com a mesma chave (nada foi gravado). */
  criada: boolean;
}

/** Repositório do outbox (Supabase no Épico 2; em memória aqui). */
export interface OutboxRepository {
  /** Grava se a chave for nova; caso contrário devolve a existente. */
  registrar(m: Mensagem): Promise<ResultadoRegistro>;
  obter(id: string): Promise<Mensagem | undefined>;
  porChave(chave: string): Promise<Mensagem | undefined>;
  /** Substitui uma mensagem existente (mesmo `id`). */
  salvar(m: Mensagem): Promise<void>;
  listar(): Promise<Mensagem[]>;
}

export class InMemoryOutboxRepository implements OutboxRepository {
  readonly #porId = new Map<string, Mensagem>();
  readonly #idPorChave = new Map<string, string>();

  registrar(m: Mensagem): Promise<ResultadoRegistro> {
    const existenteId = this.#idPorChave.get(m.chave_idempotencia);
    const existente = existenteId === undefined ? undefined : this.#porId.get(existenteId);
    if (existente !== undefined) return Promise.resolve({ mensagem: structuredClone(existente), criada: false });
    if (this.#porId.has(m.id)) {
      return Promise.reject(new Error(`Mensagem ${m.id} já existe com outra chave de idempotência.`));
    }
    this.#porId.set(m.id, structuredClone(m));
    this.#idPorChave.set(m.chave_idempotencia, m.id);
    return Promise.resolve({ mensagem: structuredClone(m), criada: true });
  }

  obter(id: string): Promise<Mensagem | undefined> {
    const m = this.#porId.get(id);
    return Promise.resolve(m === undefined ? undefined : structuredClone(m));
  }

  async porChave(chave: string): Promise<Mensagem | undefined> {
    const id = this.#idPorChave.get(chave);
    return id === undefined ? undefined : this.obter(id);
  }

  salvar(m: Mensagem): Promise<void> {
    const atual = this.#porId.get(m.id);
    if (atual === undefined) return Promise.reject(new MensagemNaoEncontradaError(m.id));
    if (atual.chave_idempotencia !== m.chave_idempotencia) {
      return Promise.reject(new Error(`Mensagem ${m.id}: chave de idempotência não pode mudar.`));
    }
    this.#porId.set(m.id, structuredClone(m));
    return Promise.resolve();
  }

  listar(): Promise<Mensagem[]> {
    return Promise.resolve([...this.#porId.values()].map((m) => structuredClone(m)));
  }
}
