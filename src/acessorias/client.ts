/**
 * Cliente HTTP único da API REST da Acessórias (Arq §4.1, ADR-004).
 *
 * - `fetch`, relógio (`now`), `sleep` e aleatoriedade são injetáveis (testes sem rede).
 * - Autenticação `Authorization: Bearer {token}`; `baseUrl` obrigatória, sem host padrão.
 * - Limite de 90 req/min em janela deslizante; HTTP 429 com backoff exponencial + jitter.
 * - HTTP 200 com chave `"Erro"` vira `AcessoriasApiError`.
 * - Paginação por `Pagina` (começa em 1) até lista vazia.
 * - Devolve registros brutos; a conversão para o domínio fica em `mapper.ts`.
 * - O token nunca aparece em mensagens de erro, `toString`, `JSON.stringify` ou `inspect`.
 */
import { dataLocal, normalizeDate, somarDias } from './dates.js';
import {
  AcessoriasApiError,
  AcessoriasConfigError,
  AcessoriasHttpError,
  AcessoriasQueryError,
  AcessoriasRateLimitError,
} from './errors.js';
import { ehEmpresaComEntregas } from './mapper.js';
import { type Now, type Sleep, realSleep, SlidingWindowRateLimiter } from './rate-limiter.js';

/** Subconjunto de `Response` usado pelo cliente (facilita fakes). */
export interface ResponseLike {
  readonly status: number;
  readonly ok: boolean;
  text(): Promise<string>;
}

export interface RequestInitLike {
  method: 'GET';
  headers: Record<string, string>;
}

export type FetchLike = (url: string, init: RequestInitLike) => Promise<ResponseLike>;

/** Registro bruto da API (formato não confirmado com dado real, risco R1). */
export type RawRecord = Record<string, unknown>;

export type Query = Record<string, string | number>;

export interface AcessoriasClientOptions {
  /** URL base da API (obrigatória; sem padrão de produção). */
  baseUrl: string;
  /** Token da API (obrigatório). Nunca é exposto em mensagens. */
  token: string;
  fetch?: FetchLike;
  now?: Now;
  sleep?: Sleep;
  /** Fonte de aleatoriedade em [0, 1) para o jitter. */
  random?: () => number;
  /** Mascaramento aplicado às mensagens de erro (`mask()` da Story 1.4). */
  mask?: (texto: string) => string;
  /** Tentativas extras após HTTP 429 antes de desistir (padrão 5). */
  maxRetries?: number;
  /** Atraso base do backoff em ms (padrão 1000). */
  baseDelayMs?: number;
  /** Teto do backoff em ms (padrão 30000). */
  maxDelayMs?: number;
  /** Limite de requisições por janela (padrão 90). */
  rateLimit?: number;
  /** Tamanho da janela deslizante em ms (padrão 60000). */
  rateWindowMs?: number;
  /** Proteção contra paginação sem fim (padrão 1000 páginas). */
  maxPages?: number;
  /** Fuso para "hoje/ontem" do `DtLastDH` (padrão `America/Sao_Paulo`). */
  timeZone?: string;
}

export interface ListOptions {
  /** Parâmetros extras de consulta (exceto `Pagina`, controlado pelo cliente). */
  query?: Query;
}

export interface DeliveriesOptions extends ListOptions {
  /** `DtLastDH` obrigatório: só hoje ou ontem são aceitos pela API (CON-3). */
  dtLastDH: string;
}

const REDACTED = '[REDACTED]';

/** Atraso do backoff para a tentativa `attempt` (0 = primeira repetição), com jitter "igual". */
export function backoffDelay(
  attempt: number,
  baseDelayMs: number,
  maxDelayMs: number,
  random: () => number,
): number {
  const exp = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
  const r = Math.min(Math.max(random(), 0), 1);
  return Math.round(exp / 2 + (r * exp) / 2);
}

function exigirInteiro(nome: string, valor: number, minimo: number): number {
  if (!Number.isInteger(valor) || valor < minimo) {
    throw new AcessoriasConfigError(`${nome} deve ser inteiro >= ${minimo}.`);
  }
  return valor;
}

function isRecord(value: unknown): value is RawRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class AcessoriasClient {
  readonly #baseUrl: string;
  readonly #token: string;
  readonly #fetch: FetchLike;
  readonly #now: Now;
  readonly #sleep: Sleep;
  readonly #random: () => number;
  readonly #mask: (texto: string) => string;
  readonly #maxRetries: number;
  readonly #baseDelayMs: number;
  readonly #maxDelayMs: number;
  readonly #maxPages: number;
  readonly #timeZone: string;
  readonly #limiter: SlidingWindowRateLimiter;

  constructor(options: AcessoriasClientOptions) {
    const baseUrl = options.baseUrl.trim();
    if (baseUrl === '') {
      throw new AcessoriasConfigError('baseUrl é obrigatória (defina ACESSORIAS_BASE_URL).');
    }
    try {
      new URL(baseUrl);
    } catch {
      throw new AcessoriasConfigError('baseUrl inválida: informe uma URL absoluta.');
    }
    if (options.token.trim() === '') {
      throw new AcessoriasConfigError('token é obrigatório (defina ACESSORIAS_API_TOKEN).');
    }
    this.#baseUrl = baseUrl.replace(/\/+$/, '');
    this.#token = options.token.trim();
    this.#fetch = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
    this.#now = options.now ?? Date.now;
    this.#sleep = options.sleep ?? realSleep;
    this.#random = options.random ?? Math.random;
    this.#mask = options.mask ?? ((texto) => texto);
    this.#maxRetries = exigirInteiro('maxRetries', options.maxRetries ?? 5, 0);
    this.#baseDelayMs = exigirInteiro('baseDelayMs', options.baseDelayMs ?? 1000, 1);
    this.#maxDelayMs = exigirInteiro('maxDelayMs', options.maxDelayMs ?? 30_000, 1);
    this.#maxPages = exigirInteiro('maxPages', options.maxPages ?? 1000, 1);
    this.#timeZone = options.timeZone ?? 'America/Sao_Paulo';
    this.#limiter = new SlidingWindowRateLimiter({
      limit: exigirInteiro('rateLimit', options.rateLimit ?? 90, 1),
      windowMs: exigirInteiro('rateWindowMs', options.rateWindowMs ?? 60_000, 1),
      now: this.#now,
      sleep: this.#sleep,
    });
  }

  // ---- recursos (pesquisa §2.1) ----

  users(options: ListOptions = {}): Promise<RawRecord[]> {
    return this.listAll('/users/ListAll', options.query);
  }

  departments(options: ListOptions = {}): Promise<RawRecord[]> {
    return this.listAll('/departments/ListAll', options.query);
  }

  companies(options: ListOptions = {}): Promise<RawRecord[]> {
    return this.listAll('/companies/ListAll', options.query);
  }

  requests(options: ListOptions = {}): Promise<RawRecord[]> {
    return this.listAll('/requests/ListAll', options.query);
  }

  processes(options: ListOptions = {}): Promise<RawRecord[]> {
    return this.listAll('/processes/ListAll', options.query);
  }

  /** Detalhe de uma solicitação (traz os comentários). */
  requestDetail(id: string): Promise<RawRecord> {
    return this.#detalhe(`/requests/${encodeURIComponent(id)}`);
  }

  /** Detalhe de um processo (traz os passos). */
  processDetail(id: string): Promise<RawRecord> {
    return this.#detalhe(`/processes/${encodeURIComponent(id)}`);
  }

  /** `deliveries` exige `DtLastDH` de hoje ou ontem; outro valor é rejeitado localmente (CON-3). */
  deliveries(options: DeliveriesOptions): Promise<RawRecord[]> {
    const informado = options.dtLastDH.trim();
    const data = normalizeDate(informado);
    if (data === null) {
      return Promise.reject(new AcessoriasQueryError(`DtLastDH inválido: "${informado}".`));
    }
    const hoje = dataLocal(this.#now(), this.#timeZone);
    const ontem = somarDias(hoje, -1);
    if (data !== hoje && data !== ontem) {
      return Promise.reject(
        new AcessoriasQueryError(
          `DtLastDH ${data} rejeitado: a API só aceita hoje (${hoje}) ou ontem (${ontem}) em deliveries (CON-3).`,
        ),
      );
    }
    // Página com uma só empresa chega como objeto, não como lista (observado em 2026-11-30).
    return this.listAll('/deliveries/ListAll', { ...options.query, DtLastDH: informado }, ehEmpresaComEntregas);
  }

  // ---- núcleo HTTP ----

  /** Percorre `Pagina` = 1, 2, ... até lista vazia e devolve todos os registros em ordem. */
  async listAll(
    path: string,
    query: Query = {},
    registroUnico?: (corpo: unknown) => boolean,
  ): Promise<RawRecord[]> {
    const registros: RawRecord[] = [];
    let anterior: string | null = null;
    for (let pagina = 1; pagina <= this.#maxPages; pagina++) {
      const corpo = await this.get(path, { ...query, Pagina: pagina });
      const lista: unknown = registroUnico?.(corpo) === true ? [corpo] : (corpo ?? []);
      if (!Array.isArray(lista)) {
        throw new AcessoriasApiError(
          this.#sanitize(`Resposta inesperada em ${path} (página ${pagina}): esperava lista.`),
          path,
        );
      }
      if (lista.length === 0) return registros;
      // Proteção: endpoint que ignora `Pagina` devolveria a mesma página para sempre.
      const assinatura = JSON.stringify(lista);
      if (assinatura === anterior) return registros;
      anterior = assinatura;
      for (const item of lista) {
        if (!isRecord(item)) {
          throw new AcessoriasApiError(
            this.#sanitize(`Registro inesperado em ${path} (página ${pagina}): esperava objeto.`),
            path,
          );
        }
        registros.push(item);
      }
    }
    throw new AcessoriasApiError(
      this.#sanitize(`Paginação de ${path} excedeu ${this.#maxPages} páginas.`),
      path,
    );
  }

  /** GET com rate limit, retry em 429 e detecção de `"Erro"` em HTTP 200. */
  async get(path: string, query: Query = {}): Promise<unknown> {
    const url = this.#url(path, query);
    const init: RequestInitLike = {
      method: 'GET',
      headers: { Authorization: `Bearer ${this.#token}`, Accept: 'application/json' },
    };

    for (let tentativa = 0; ; tentativa++) {
      await this.#limiter.acquire();
      let resposta: ResponseLike;
      try {
        resposta = await this.#fetch(url, init);
      } catch (erro) {
        const detalhe = erro instanceof Error ? erro.message : String(erro);
        throw new AcessoriasHttpError(this.#sanitize(`Falha de rede em ${path}: ${detalhe}`), path, null);
      }

      if (resposta.status === 429) {
        if (tentativa >= this.#maxRetries) {
          throw new AcessoriasRateLimitError(path, tentativa + 1);
        }
        await this.#sleep(backoffDelay(tentativa, this.#baseDelayMs, this.#maxDelayMs, this.#random));
        continue;
      }

      if (!resposta.ok) {
        throw new AcessoriasHttpError(
          this.#sanitize(`HTTP ${resposta.status} em ${path}.`),
          path,
          resposta.status,
        );
      }

      return this.#parse(path, await resposta.text());
    }
  }

  /** A API devolve o detalhe como lista com um item (aceita também o objeto direto). */
  async #detalhe(path: string): Promise<RawRecord> {
    const corpo = await this.get(path);
    const registro: unknown = Array.isArray(corpo) ? corpo[0] : corpo;
    if (!isRecord(registro)) {
      throw new AcessoriasApiError(this.#sanitize(`Detalhe vazio ou inesperado em ${path}.`), path);
    }
    return registro;
  }

  #parse(path: string, texto: string): unknown {
    if (texto.trim() === '') return null;
    let corpo: unknown;
    try {
      corpo = JSON.parse(texto);
    } catch {
      throw new AcessoriasApiError(this.#sanitize(`Resposta não é JSON válido em ${path}.`), path);
    }
    if (isRecord(corpo) && Object.hasOwn(corpo, 'Erro')) {
      const erro = corpo.Erro;
      const mensagem = typeof erro === 'string' ? erro : JSON.stringify(erro);
      throw new AcessoriasApiError(this.#sanitize(mensagem), path);
    }
    return corpo;
  }

  #url(path: string, query: Query): string {
    const caminho = path.startsWith('/') ? path : `/${path}`;
    const params = new URLSearchParams();
    for (const [chave, valor] of Object.entries(query)) params.set(chave, String(valor));
    const qs = params.toString();
    return `${this.#baseUrl}${caminho}${qs === '' ? '' : `?${qs}`}`;
  }

  #sanitize(texto: string): string {
    return this.#mask(texto.split(this.#token).join(REDACTED));
  }

  toString(): string {
    return `AcessoriasClient(${this.#baseUrl})`;
  }

  toJSON(): { baseUrl: string } {
    return { baseUrl: this.#baseUrl };
  }

  [Symbol.for('nodejs.util.inspect.custom')](): string {
    return this.toString();
  }
}
