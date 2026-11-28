/**
 * Contratos do Store (Story 2.3, FR-12, FR-25, FR-26, NFR-6).
 * O núcleo depende só destas interfaces; `FileStore` (local) e o adaptador Supabase (2.7) as implementam.
 */
import type { DataHoraISO, ItemTipo } from '#src/domain/index.js';
import type { OutboxRepository } from '#src/messaging/index.js';
import type { EstadoItem } from '#src/rules/index.js';

export interface EstadoRepository {
  obter(itemTipo: ItemTipo, itemId: string): Promise<EstadoItem | undefined>;
  salvar(item: EstadoItem): Promise<void>;
  listar(): Promise<EstadoItem[]>;
}

/** Registro de uma execução de workflow/comando (FR-25). */
export interface Execucao {
  run_id: string;
  comando: string;
  inicio: DataHoraISO;
  fim: DataHoraISO;
  status: 'ok' | 'parcial' | 'falhou';
  /** Resumo livre e já mascarado (contagens, métricas, erros). */
  detalhes: Record<string, unknown>;
}

export interface ExecucaoRepository {
  registrar(e: Execucao): Promise<void>;
  listar(): Promise<Execucao[]>;
}

/** Evento de auditoria (FR-26): quem fez o quê, quando e sobre qual mensagem ou item. */
export interface EventoAuditoria {
  em: DataHoraISO;
  quem: string;
  acao: string;
  mensagemId?: string;
  itemTipo?: ItemTipo;
  itemId?: string;
  /** Texto livre; mascarado pelo Store antes de gravar. */
  detalhe?: string;
}

export interface AuditoriaRepository {
  registrar(e: EventoAuditoria): Promise<void>;
  listar(): Promise<EventoAuditoria[]>;
}

/** Valores auxiliares por chave (cursores de leitura, cache de classificação, marcadores). */
export interface ChaveValorRepository {
  obter(chave: string): Promise<unknown>;
  salvar(chave: string, valor: unknown): Promise<void>;
}

export interface Store {
  readonly estado: EstadoRepository;
  readonly outbox: OutboxRepository;
  readonly execucoes: ExecucaoRepository;
  readonly auditoria: AuditoriaRepository;
  readonly kv: ChaveValorRepository;
}

export function chaveEstado(itemTipo: ItemTipo, itemId: string): string {
  return `${itemTipo}:${itemId}`;
}
