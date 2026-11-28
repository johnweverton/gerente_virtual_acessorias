/** Store em memória (testes e modo sombra). Story 2.3. */
import type { ItemTipo } from '#src/domain/index.js';
import { InMemoryOutboxRepository } from '#src/messaging/index.js';
import { mask as maskPadrao, type Mask } from '#src/privacy/index.js';
import type { EstadoItem } from '#src/rules/index.js';
import {
  chaveEstado,
  type AuditoriaRepository,
  type ChaveValorRepository,
  type EstadoRepository,
  type EventoAuditoria,
  type Execucao,
  type ExecucaoRepository,
  type Store,
} from './types.js';

class EstadoMemoria implements EstadoRepository {
  readonly #itens = new Map<string, EstadoItem>();
  obter(itemTipo: ItemTipo, itemId: string): Promise<EstadoItem | undefined> {
    const e = this.#itens.get(chaveEstado(itemTipo, itemId));
    return Promise.resolve(e === undefined ? undefined : { ...e });
  }
  salvar(item: EstadoItem): Promise<void> {
    this.#itens.set(chaveEstado(item.itemTipo, item.itemId), { ...item });
    return Promise.resolve();
  }
  listar(): Promise<EstadoItem[]> {
    return Promise.resolve([...this.#itens.values()].map((e) => ({ ...e })));
  }
}

class ListaMemoria<T> {
  readonly #itens: T[] = [];
  registrar(e: T): Promise<void> {
    this.#itens.push(structuredClone(e));
    return Promise.resolve();
  }
  listar(): Promise<T[]> {
    return Promise.resolve(this.#itens.map((e) => structuredClone(e)));
  }
}

class AuditoriaMemoria implements AuditoriaRepository {
  readonly #lista = new ListaMemoria<EventoAuditoria>();
  constructor(readonly mask: Mask) {}
  registrar(e: EventoAuditoria): Promise<void> {
    return this.#lista.registrar(e.detalhe === undefined ? e : { ...e, detalhe: this.mask(e.detalhe) });
  }
  listar(): Promise<EventoAuditoria[]> {
    return this.#lista.listar();
  }
}

class KvMemoria implements ChaveValorRepository {
  readonly #valores = new Map<string, unknown>();
  obter(chave: string): Promise<unknown> {
    return Promise.resolve(structuredClone(this.#valores.get(chave)));
  }
  salvar(chave: string, valor: unknown): Promise<void> {
    this.#valores.set(chave, structuredClone(valor));
    return Promise.resolve();
  }
}

export class InMemoryStore implements Store {
  readonly estado: EstadoRepository = new EstadoMemoria();
  readonly outbox = new InMemoryOutboxRepository();
  readonly execucoes: ExecucaoRepository = new ListaMemoria<Execucao>();
  readonly auditoria: AuditoriaRepository;
  readonly kv: ChaveValorRepository = new KvMemoria();

  constructor(mask: Mask = maskPadrao) {
    this.auditoria = new AuditoriaMemoria(mask);
  }
}
