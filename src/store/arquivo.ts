/**
 * Store em arquivos JSON (Story 2.3 AC 2, 3, 6).
 *
 * Cada parte vive num arquivo da pasta de dados (padrão `.dados/`, fora do Git):
 * `estado.json`, `outbox.json`, `execucoes.json`, `auditoria.json` e `kv.json`.
 * Toda operação relê o arquivo, altera e grava de forma atômica (temporário + rename),
 * guardando a versão anterior em `.bak`. Dentro do processo as operações são serializadas;
 * entre processos, os comandos usam `comTrava` (arquivo `.lock` com PID e expiração).
 */
import { copyFile, mkdir, readFile, rename, rm, writeFile, open } from 'node:fs/promises';
import { join } from 'node:path';
import type { ItemTipo, Mensagem } from '#src/domain/index.js';
import { MensagemNaoEncontradaError, type OutboxRepository, type ResultadoRegistro } from '#src/messaging/index.js';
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

export class StoreError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'StoreError';
  }
}

const BOM = String.fromCharCode(0xfeff);

/** Lê JSON; arquivo ausente devolve `padrao`; arquivo corrompido é erro (nunca sobrescreve em silêncio). */
async function lerJson<T>(arquivo: string, padrao: T): Promise<T> {
  let texto: string;
  try {
    texto = await readFile(arquivo, 'utf8');
  } catch (erro) {
    if ((erro as NodeJS.ErrnoException).code === 'ENOENT') return padrao;
    throw new StoreError(`Não foi possível ler ${arquivo}.`, { cause: erro });
  }
  try {
    return JSON.parse(texto.startsWith(BOM) ? texto.slice(1) : texto) as T;
  } catch (erro) {
    throw new StoreError(`Arquivo corrompido: ${arquivo}. Restaure a cópia ${arquivo}.bak.`, { cause: erro });
  }
}

/** Escrita atômica com backup da versão anterior. */
async function gravarJson(arquivo: string, valor: unknown): Promise<void> {
  const temporario = `${arquivo}.${process.pid}.tmp`;
  await writeFile(temporario, `${JSON.stringify(valor, null, 2)}\n`, 'utf8');
  try {
    await copyFile(arquivo, `${arquivo}.bak`).catch((erro: unknown) => {
      if ((erro as NodeJS.ErrnoException).code !== 'ENOENT') throw erro;
    });
    await rename(temporario, arquivo);
  } catch (erro) {
    await rm(temporario, { force: true });
    throw erro;
  }
}

/** Serializa operações assíncronas dentro do processo. */
class Fila {
  #ultima: Promise<unknown> = Promise.resolve();
  executar<T>(fn: () => Promise<T>): Promise<T> {
    const proxima = this.#ultima.then(fn, fn);
    this.#ultima = proxima.catch(() => undefined);
    return proxima;
  }
}

class Arquivo<T> {
  constructor(
    readonly caminho: string,
    readonly padrao: () => T,
    readonly fila: Fila,
  ) {}
  ler(): Promise<T> {
    return this.fila.executar(() => lerJson(this.caminho, this.padrao()));
  }
  alterar<R>(fn: (atual: T) => { novo: T; resultado: R } | Promise<{ novo: T; resultado: R }>): Promise<R> {
    return this.fila.executar(async () => {
      const { novo, resultado } = await fn(await lerJson(this.caminho, this.padrao()));
      await gravarJson(this.caminho, novo);
      return resultado;
    });
  }
}

class EstadoArquivo implements EstadoRepository {
  constructor(readonly arquivo: Arquivo<{ itens: EstadoItem[] }>) {}
  async obter(itemTipo: ItemTipo, itemId: string): Promise<EstadoItem | undefined> {
    const chave = chaveEstado(itemTipo, itemId);
    return (await this.arquivo.ler()).itens.find((e) => chaveEstado(e.itemTipo, e.itemId) === chave);
  }
  salvar(item: EstadoItem): Promise<void> {
    return this.arquivo.alterar((atual) => {
      const chave = chaveEstado(item.itemTipo, item.itemId);
      const itens = atual.itens.filter((e) => chaveEstado(e.itemTipo, e.itemId) !== chave);
      return { novo: { itens: [...itens, { ...item }] }, resultado: undefined };
    });
  }
  async listar(): Promise<EstadoItem[]> {
    return (await this.arquivo.ler()).itens;
  }
}

class OutboxArquivo implements OutboxRepository {
  constructor(readonly arquivo: Arquivo<{ mensagens: Mensagem[] }>) {}
  registrar(m: Mensagem): Promise<ResultadoRegistro> {
    return this.arquivo.alterar<ResultadoRegistro>((atual) => {
      const existente = atual.mensagens.find((x) => x.chave_idempotencia === m.chave_idempotencia);
      if (existente !== undefined) return { novo: atual, resultado: { mensagem: existente, criada: false } };
      if (atual.mensagens.some((x) => x.id === m.id)) {
        throw new StoreError(`Mensagem ${m.id} já existe com outra chave de idempotência.`);
      }
      return { novo: { mensagens: [...atual.mensagens, structuredClone(m)] }, resultado: { mensagem: structuredClone(m), criada: true } };
    });
  }
  async obter(id: string): Promise<Mensagem | undefined> {
    return (await this.arquivo.ler()).mensagens.find((m) => m.id === id);
  }
  async porChave(chave: string): Promise<Mensagem | undefined> {
    return (await this.arquivo.ler()).mensagens.find((m) => m.chave_idempotencia === chave);
  }
  salvar(m: Mensagem): Promise<void> {
    return this.arquivo.alterar((atual) => {
      const i = atual.mensagens.findIndex((x) => x.id === m.id);
      const anterior = atual.mensagens[i];
      if (anterior === undefined) throw new MensagemNaoEncontradaError(m.id);
      if (anterior.chave_idempotencia !== m.chave_idempotencia) {
        throw new StoreError(`Mensagem ${m.id}: chave de idempotência não pode mudar.`);
      }
      const mensagens = [...atual.mensagens];
      mensagens[i] = structuredClone(m);
      return { novo: { mensagens }, resultado: undefined };
    });
  }
  async listar(): Promise<Mensagem[]> {
    return (await this.arquivo.ler()).mensagens;
  }
}

class ListaArquivo<T> {
  constructor(
    readonly arquivo: Arquivo<T[]>,
    readonly preparar: (e: T) => T = (e) => e,
  ) {}
  registrar(e: T): Promise<void> {
    return this.arquivo.alterar((atual) => ({ novo: [...atual, this.preparar(structuredClone(e))], resultado: undefined }));
  }
  listar(): Promise<T[]> {
    return this.arquivo.ler();
  }
}

class KvArquivo implements ChaveValorRepository {
  constructor(readonly arquivo: Arquivo<Record<string, unknown>>) {}
  async obter(chave: string): Promise<unknown> {
    return (await this.arquivo.ler())[chave];
  }
  salvar(chave: string, valor: unknown): Promise<void> {
    return this.arquivo.alterar((atual) => ({ novo: { ...atual, [chave]: structuredClone(valor) }, resultado: undefined }));
  }
}

export class FileStore implements Store {
  readonly estado: EstadoRepository;
  readonly outbox: OutboxRepository;
  readonly execucoes: ExecucaoRepository;
  readonly auditoria: AuditoriaRepository;
  readonly kv: ChaveValorRepository;

  private constructor(
    readonly pasta: string,
    mask: Mask,
  ) {
    const fila = new Fila();
    const arquivo = <T>(nome: string, padrao: () => T) => new Arquivo<T>(join(pasta, nome), padrao, fila);
    this.estado = new EstadoArquivo(arquivo('estado.json', () => ({ itens: [] })));
    this.outbox = new OutboxArquivo(arquivo('outbox.json', () => ({ mensagens: [] })));
    this.execucoes = new ListaArquivo<Execucao>(arquivo('execucoes.json', () => []));
    this.auditoria = new ListaArquivo<EventoAuditoria>(arquivo('auditoria.json', () => []), (e) =>
      e.detalhe === undefined ? e : { ...e, detalhe: mask(e.detalhe) },
    );
    this.kv = new KvArquivo(arquivo('kv.json', () => ({})));
  }

  /** Abre (e cria, se preciso) a pasta de dados. */
  static async abrir(pasta: string, mask: Mask = maskPadrao): Promise<FileStore> {
    await mkdir(pasta, { recursive: true });
    return new FileStore(pasta, mask);
  }
}

export interface OpcoesTrava {
  /** Validade da trava em ms (padrão 10 min). Trava vencida é considerada abandonada. */
  validadeMs?: number;
  agora?: () => number;
  /** Verifica se um PID ainda existe (injetável para testes). */
  processoVivo?: (pid: number) => boolean;
}

function processoVivoPadrao(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (erro) {
    return (erro as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Executa `fn` com a trava exclusiva da pasta de dados (`.lock`). Se outro processo vivo detém
 * uma trava válida, falha com mensagem clara em vez de esperar.
 */
export async function comTrava<T>(pasta: string, fn: () => Promise<T>, opcoes: OpcoesTrava = {}): Promise<T> {
  const agora = opcoes.agora ?? (() => Date.now());
  const vivo = opcoes.processoVivo ?? processoVivoPadrao;
  const validade = opcoes.validadeMs ?? 10 * 60 * 1000;
  const caminho = join(pasta, '.lock');
  await mkdir(pasta, { recursive: true });
  for (let tentativa = 0; tentativa < 2; tentativa++) {
    try {
      const h = await open(caminho, 'wx');
      await h.writeFile(JSON.stringify({ pid: process.pid, expira: agora() + validade }));
      await h.close();
      try {
        return await fn();
      } finally {
        await rm(caminho, { force: true });
      }
    } catch (erro) {
      if ((erro as NodeJS.ErrnoException).code !== 'EEXIST') throw erro;
      const atual: { pid?: unknown; expira?: unknown } = await lerJson<{ pid?: unknown; expira?: unknown }>(caminho, {}).catch(() => ({}));
      const pid = typeof atual.pid === 'number' ? atual.pid : null;
      const expira = typeof atual.expira === 'number' ? atual.expira : 0;
      const abandonada = expira < agora() || pid === null || !vivo(pid);
      if (!abandonada) {
        throw new StoreError(`A pasta de dados está em uso por outro processo (PID ${pid}). Tente de novo em instantes.`);
      }
      await rm(caminho, { force: true });
    }
  }
  throw new StoreError('Não foi possível obter a trava da pasta de dados.');
}
