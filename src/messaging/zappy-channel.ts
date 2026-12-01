/**
 * Adaptador do Zappy Contábil (API ZapContábil 2.1.0) — Story 2.1.
 *
 * Contrato conforme o spike `docs/research/2026-11-28-zappy-api-spike.md`:
 * - URL base `https://api-{subdominio}.zapcontabil.chat`, `Authorization: Bearer {chave}`.
 * - Texto: `POST /api/send/{to}` com `{ body, connectionFrom, ticketStrategy }`.
 * - Documento: `POST /api/send/document/{to}` (JSON com `url` e `caption`).
 * - Template (API Oficial): `POST /api/send-template/{to}` com `connectionFrom` obrigatório.
 * - Status: `GET /api/messages/{id}`; recebidas: `GET /api/messages?contactId=` (Stories 2.5 e 2.11).
 * - Fora da janela de 24h a API pode devolver 400 `OfficialApiWindowError`, ou aceitar o envio
 *   e a Meta recusar depois (`status: failed`, `errorCode: 131047`).
 *
 * Premissa a validar na 2.8: o nome do campo de ID na resposta do envio (aceitamos `id`,
 * `messageId`, `message.id` e `data.id`).
 */
import type { StatusMensagem } from '#src/domain/index.js';
import { mask } from '#src/privacy/index.js';
import type { AlvoResposta, InboundMessage, MessageChannel, OpcoesRecebidas, OutboundMessage, SendResult } from './channel.js';

/** Subconjunto de `Response` usado pelo adaptador (facilita fakes). */
export interface ZappyResponseLike {
  readonly status: number;
  readonly ok: boolean;
  text(): Promise<string>;
}

export interface ZappyRequestInit {
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
}

export type ZappyFetch = (url: string, init: ZappyRequestInit) => Promise<ZappyResponseLike>;

/** Estratégia de atendimento do Zappy ao enviar (Swagger `ticketStrategy`). */
export type TicketStrategy = 'create' | 'nocreate' | 'close' | 'reuseOrClose';

export interface ZappyConfig {
  /** URL base (`https://api-{subdominio}.zapcontabil.chat`). Use `zappyBaseUrl()` para montar. */
  baseUrl: string;
  apiKey: string;
  /** Conexão usada para falar com o time (QR ou API Oficial). Sem ela, o Zappy usa a padrão. */
  conexaoTime?: number;
  /** Conexão da API Oficial (obrigatória para templates). */
  conexaoOficial?: number;
  ticketStrategy?: TicketStrategy;
  /** Obrigatório: o adaptador nunca usa o `fetch` global implicitamente. */
  fetch: ZappyFetch;
}

/** Configuração ausente ou inválida. A mensagem nunca contém a chave. */
export class ZappyConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZappyConfigError';
  }
}

/** Falha numa consulta (GET) ao Zappy. A mensagem nunca contém a chave. */
export class ZappyApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = 'ZappyApiError';
  }
}

export const ZAPPY_PATH_ENVIO = '/api/send';
export const ZAPPY_PATH_TEMPLATE = '/api/send-template';
/** Código da Meta para mensagem recusada fora da janela de 24h. */
export const ERRO_JANELA_24H = '131047';

const MARCADOR = '[REDACTED]';

/** Monta a URL base a partir do subdomínio (`escritorio` → `https://api-escritorio.zapcontabil.chat`). */
export function zappyBaseUrl(subdominio: string): string {
  const s = subdominio.trim();
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(s)) {
    throw new ZappyConfigError('ZAPPY_SUBDOMINIO inválido: use apenas letras, números e hífen.');
  }
  return `https://api-${s.toLowerCase()}.zapcontabil.chat`;
}

/** Valida uma URL base explícita: só `https`, sem caminho, query ou credenciais. */
export function validarBaseUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    throw new ZappyConfigError('ZAPPY_BASE_URL inválida.');
  }
  if (u.protocol !== 'https:' || u.username !== '' || u.password !== '' || u.search !== '' || u.hash !== '') {
    throw new ZappyConfigError('ZAPPY_BASE_URL deve ser https, sem credenciais, query ou fragmento.');
  }
  if (u.pathname !== '/' && u.pathname !== '') {
    throw new ZappyConfigError('ZAPPY_BASE_URL não deve ter caminho (use só https://api-{subdominio}.zapcontabil.chat).');
  }
  return u.origin;
}

/** Só dígitos; aceita `+55 (11) 9...`. Erro quando não sobra um número plausível. */
export function numeroWhatsapp(para: string): string {
  const digitos = para.replace(/\D/g, '');
  if (digitos.length < 10 || digitos.length > 15) {
    throw new ZappyConfigError('Destinatário sem número de WhatsApp válido (10 a 15 dígitos).');
  }
  return digitos;
}

function inteiroOpcional(valor: string | undefined, nome: string): number | undefined {
  const v = (valor ?? '').trim();
  if (v === '') return undefined;
  if (!/^\d+$/.test(v)) throw new ZappyConfigError(`${nome} deve ser um número inteiro (ID da conexão no Zappy).`);
  return Number(v);
}

export type ConfigZappyAmbiente = Omit<ZappyConfig, 'fetch'>;

/**
 * Lê a configuração do ambiente: `ZAPPY_BASE_URL` (ou `ZAPPY_SUBDOMINIO`), `ZAPPY_API_KEY`,
 * `ZAPPY_CONNECTION_ID_TIME` e `ZAPPY_CONNECTION_ID_OFICIAL`. Erros nunca mostram valores.
 */
export function configZappyDoAmbiente(env: Readonly<Record<string, string | undefined>>): ConfigZappyAmbiente {
  const faltando: string[] = [];
  const base = (env.ZAPPY_BASE_URL ?? '').trim();
  const sub = (env.ZAPPY_SUBDOMINIO ?? '').trim();
  if (base === '' && sub === '') faltando.push('ZAPPY_BASE_URL');
  if ((env.ZAPPY_API_KEY ?? '').trim() === '') faltando.push('ZAPPY_API_KEY');
  if (faltando.length > 0) {
    throw new ZappyConfigError(`Variáveis de ambiente ausentes para o Zappy: ${faltando.join(', ')}.`);
  }
  const config: ConfigZappyAmbiente = {
    baseUrl: base !== '' ? validarBaseUrl(base) : zappyBaseUrl(sub),
    apiKey: (env.ZAPPY_API_KEY ?? '').trim(),
  };
  const time = inteiroOpcional(env.ZAPPY_CONNECTION_ID_TIME, 'ZAPPY_CONNECTION_ID_TIME');
  const oficial = inteiroOpcional(env.ZAPPY_CONNECTION_ID_OFICIAL, 'ZAPPY_CONNECTION_ID_OFICIAL');
  if (time !== undefined) config.conexaoTime = time;
  if (oficial !== undefined) config.conexaoOficial = oficial;
  return config;
}

/** Conexão do Zappy (subconjunto do schema `Connection`). */
export interface ConexaoZappy {
  id: number;
  nome: string;
  status: string;
  plataforma: string;
  numero: string | null;
  padrao: boolean;
}

/** Template da API Oficial (subconjunto do schema `MessageTemplate`). */
export interface TemplateZappy {
  id: string;
  nome: string;
  idioma: string | null;
  status: string;
  tipoVariavel: 'NAMED' | 'POSITIONAL' | null;
  variaveis: string[];
  corpo: string | null;
}

/** Status de entrega de uma mensagem enviada, já traduzido para o outbox. */
export interface StatusEntrega {
  externaId: string;
  /** Status bruto do Zappy (`pending|sent|delivered|read|played|failed|unconfirmed`) ou `null`. */
  statusZappy: string | null;
  /** Status equivalente no outbox; `null` quando não há mudança a aplicar. */
  statusOutbox: Extract<StatusMensagem, 'enviada' | 'entregue' | 'lida' | 'falhou'> | null;
  errorCode: string | null;
  janela24hFechada: boolean;
}

/** Tradução do status do Zappy para o outbox (Story 2.1 AC 4). */
export function statusParaOutbox(status: string | null): StatusEntrega['statusOutbox'] {
  switch (status) {
    case 'pending':
    case 'sent':
      return 'enviada';
    case 'delivered':
      return 'entregue';
    case 'read':
    case 'played':
      return 'lida';
    case 'failed':
    case 'unconfirmed':
      return 'falhou';
    default:
      return null;
  }
}

type Json = Record<string, unknown>;

function objeto(v: unknown): Json | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : null;
}

function texto(v: unknown): string | null {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

/** Extrai o ID da resposta do envio (premissa a validar na 2.8). */
export function extrairIdEnvio(corpo: unknown): string | null {
  const o = objeto(corpo);
  if (o === null) return null;
  return (
    texto(o.id) ??
    texto(o.messageId) ??
    texto(objeto(o.message)?.id) ??
    texto(objeto(o.data)?.id) ??
    null
  );
}

function jsonOuNull(bruto: string): unknown {
  if (bruto === '') return null;
  try {
    return JSON.parse(bruto) as unknown;
  } catch {
    return null;
  }
}

/** Lista que pode vir crua ou envelopada (`{ data: [...] }`, `{ templates: [...] }`, etc.). */
function lista(corpo: unknown, chaves: readonly string[]): unknown[] {
  if (Array.isArray(corpo)) return corpo;
  const o = objeto(corpo);
  if (o === null) return [];
  for (const k of chaves) {
    const v = o[k];
    if (Array.isArray(v)) return v;
  }
  return [];
}

export class ZappyChannel implements MessageChannel {
  readonly nome = 'zappy';
  readonly baseUrl: string;
  readonly conexaoTime: number | undefined;
  readonly conexaoOficial: number | undefined;
  readonly ticketStrategy: TicketStrategy;
  readonly #apiKey: string;
  readonly #fetch: ZappyFetch;

  constructor(config: ZappyConfig) {
    if (config.apiKey.trim() === '') throw new ZappyConfigError('ZAPPY_API_KEY ausente ou vazia.');
    this.baseUrl = validarBaseUrl(config.baseUrl);
    this.#apiKey = config.apiKey.trim();
    this.#fetch = config.fetch;
    this.conexaoTime = config.conexaoTime;
    this.conexaoOficial = config.conexaoOficial;
    this.ticketStrategy = config.ticketStrategy ?? 'reuseOrClose';
  }

  /** Lê a configuração do ambiente (ver `configZappyDoAmbiente`). */
  static doAmbiente(env: Readonly<Record<string, string | undefined>>, fetch: ZappyFetch): ZappyChannel {
    return new ZappyChannel({ ...configZappyDoAmbiente(env), fetch });
  }

  /** Nunca serializa a chave. */
  toJSON(): { nome: string; baseUrl: string } {
    return { nome: this.nome, baseUrl: this.baseUrl };
  }

  /** Remove a chave e mascara dados sensíveis (o Zappy pode ecoar o texto enviado no erro). */
  #semSegredo(t: string): string {
    return mask(t.split(this.#apiKey).join(MARCADOR));
  }

  #headers(comCorpo: boolean): Record<string, string> {
    const h: Record<string, string> = { Authorization: `Bearer ${this.#apiKey}`, Accept: 'application/json' };
    if (comCorpo) h['Content-Type'] = 'application/json';
    return h;
  }

  async #post(caminho: string, corpo: Json): Promise<SendResult> {
    let resposta: ZappyResponseLike;
    try {
      resposta = await this.#fetch(`${this.baseUrl}${caminho}`, {
        method: 'POST',
        headers: this.#headers(true),
        body: JSON.stringify(corpo),
      });
    } catch (erro) {
      const motivo = erro instanceof Error ? erro.message : String(erro);
      return { ok: false, motivo: 'retentavel', incerta: true, erro: this.#semSegredo(`Zappy: falha de rede ao enviar (${motivo}).`) };
    }
    const bruto = await resposta.text().catch(() => '');
    const json = jsonOuNull(bruto);
    if (resposta.ok) {
      const id = extrairIdEnvio(json);
      if (id === null) {
        return { ok: false, motivo: 'definitiva', incerta: true, erro: 'Zappy: resposta de envio sem ID da mensagem.' };
      }
      return { ok: true, externaId: id };
    }
    if (resposta.status === 400 && this.#ehErroJanela(json)) {
      return {
        ok: false,
        motivo: 'janela_24h',
        erro: 'Zappy: janela de 24 horas da API Oficial fechada para este contato (use um template).',
      };
    }
    const retentavel = resposta.status === 429 || resposta.status >= 500;
    const detalhe = texto(objeto(json)?.message) ?? texto(objeto(json)?.error);
    return {
      ok: false,
      motivo: retentavel ? 'retentavel' : 'definitiva',
      ...(resposta.status >= 500 ? { incerta: true as const } : {}),
      erro: this.#semSegredo(`Zappy: HTTP ${resposta.status} ao enviar${detalhe === null ? '' : ` (${detalhe.slice(0, 200)})`}.`),
    };
  }

  #ehErroJanela(json: unknown): boolean {
    const o = objeto(json);
    if (o === null) return false;
    const junto = `${texto(o.error) ?? ''} ${texto(o.message) ?? ''}`.toLowerCase();
    return /janela|24 ?h|window|131047/.test(junto);
  }

  async #get(caminho: string): Promise<unknown> {
    let resposta: ZappyResponseLike;
    try {
      resposta = await this.#fetch(`${this.baseUrl}${caminho}`, { method: 'GET', headers: this.#headers(false) });
    } catch (erro) {
      const motivo = erro instanceof Error ? erro.message : String(erro);
      throw new ZappyApiError(this.#semSegredo(`Zappy: falha de rede em ${caminho} (${motivo}).`), null);
    }
    const bruto = await resposta.text().catch(() => '');
    if (!resposta.ok) {
      const dica = resposta.status === 401 || resposta.status === 403 ? ' Verifique a ZAPPY_API_KEY.' : '';
      throw new ZappyApiError(`Zappy: HTTP ${resposta.status} em ${caminho}.${dica}`, resposta.status);
    }
    try {
      return JSON.parse(bruto) as unknown;
    } catch {
      throw new ZappyApiError(`Zappy: resposta de ${caminho} não é JSON.`, resposta.status);
    }
  }

  /** Texto para o time (`POST /api/send/{to}`). */
  async send(msg: OutboundMessage): Promise<SendResult> {
    let numero: string;
    try {
      numero = numeroWhatsapp(msg.para);
    } catch (erro) {
      return { ok: false, motivo: 'definitiva', erro: erro instanceof Error ? erro.message : String(erro) };
    }
    const corpo: Json = { body: msg.corpo, ticketStrategy: this.ticketStrategy };
    if (this.conexaoTime !== undefined) corpo.connectionFrom = this.conexaoTime;
    return this.#post(`${ZAPPY_PATH_ENVIO}/${numero}`, corpo);
  }

  /** Documento por URL (`POST /api/send/document/{to}`). Não usado pelo fluxo da Parte A (D4). */
  async enviarDocumento(para: string, url: string, legenda?: string): Promise<SendResult> {
    const numero = numeroWhatsapp(para);
    const corpo: Json = { url, ticketStrategy: this.ticketStrategy };
    if (legenda !== undefined) corpo.caption = legenda;
    if (this.conexaoTime !== undefined) corpo.connectionFrom = this.conexaoTime;
    return this.#post(`${ZAPPY_PATH_ENVIO}/document/${numero}`, corpo);
  }

  /** Template da API Oficial (`POST /api/send-template/{to}`). Não usado pelo fluxo da Parte A (D4). */
  async enviarTemplate(
    para: string,
    templateId: string,
    parametros: { corpo?: Json; cabecalho?: Json; botoes?: Json } = {},
  ): Promise<SendResult> {
    if (this.conexaoOficial === undefined) {
      throw new ZappyConfigError('ZAPPY_CONNECTION_ID_OFICIAL é obrigatório para enviar templates.');
    }
    const numero = numeroWhatsapp(para);
    const corpo: Json = { templateId, connectionFrom: this.conexaoOficial, ticketStrategy: this.ticketStrategy };
    if (parametros.corpo !== undefined) corpo.bodyParams = parametros.corpo;
    if (parametros.cabecalho !== undefined) corpo.headerParams = parametros.cabecalho;
    if (parametros.botoes !== undefined) corpo.buttonParams = parametros.botoes;
    return this.#post(`${ZAPPY_PATH_TEMPLATE}/${numero}`, corpo);
  }

  /** Status real de uma mensagem enviada (`GET /api/messages/{id}`). */
  async consultarStatus(externaId: string): Promise<StatusEntrega> {
    if (!/^[\w-]{1,64}$/.test(externaId)) throw new ZappyApiError('ID de mensagem inválido.', null);
    const corpo = await this.#get(`/api/messages/${encodeURIComponent(externaId)}`);
    const o = objeto(corpo);
    const m = objeto(o?.message) ?? objeto(o?.data) ?? o;
    const statusZappy = texto(m?.status);
    const errorCode = texto(m?.errorCode) ?? texto(objeto(m?.statusError)?.code);
    return {
      externaId,
      statusZappy,
      statusOutbox: statusParaOutbox(statusZappy),
      errorCode,
      janela24hFechada: errorCode === ERRO_JANELA_24H,
    };
  }

  /** Conexões de WhatsApp do escritório (`GET /api/connections`). */
  async listarConexoes(): Promise<ConexaoZappy[]> {
    const corpo = await this.#get('/api/connections');
    return lista(corpo, ['connections', 'data', 'whatsapps']).flatMap((c): ConexaoZappy[] => {
      const o = objeto(c);
      const id = Number(o?.id);
      if (o === null || !Number.isInteger(id)) return [];
      return [
        {
          id,
          nome: texto(o.name) ?? '',
          status: texto(o.status) ?? '',
          // Na API real `platform` pode vir `null`; `type` ("whatsapp") e `connectionSubType` completam.
          plataforma: [texto(o.platform) ?? texto(o.type), texto(o.connectionSubType)].filter((v) => v !== null && v !== '').join('/'),
          numero: texto(o.number),
          padrao: o.isDefault === true,
        },
      ];
    });
  }

  /** Templates da API Oficial de uma conexão (`GET /api/connections/{id}/templates`). */
  async listarTemplates(conexaoId: number): Promise<TemplateZappy[]> {
    if (!Number.isInteger(conexaoId) || conexaoId < 0) throw new ZappyApiError('ID de conexão inválido.', null);
    const corpo = await this.#get(`/api/connections/${conexaoId}/templates`);
    return lista(corpo, ['templates', 'data']).flatMap((t): TemplateZappy[] => {
      const o = objeto(t);
      const id = texto(o?.id) ?? texto(o?.externalId);
      if (o === null || id === null) return [];
      const tipo = o.variableType === 'NAMED' || o.variableType === 'POSITIONAL' ? o.variableType : null;
      const variaveis = Array.isArray(o.variables)
        ? o.variables.flatMap((v) => {
            const nome = texto(v) ?? texto(objeto(v)?.name);
            return nome === null ? [] : [nome];
          })
        : [];
      return [
        {
          id,
          nome: texto(o.name) ?? '',
          idioma: texto(o.language),
          status: texto(o.status) ?? '',
          tipoVariavel: tipo,
          variaveis,
          corpo: texto(o.body),
        },
      ];
    });
  }

  /**
   * Respostas por polling (Story 2.5, Decisão D3; restrito por contato na Story 2.11).
   * Para cada alvo, descobre o contato pela mensagem que o agente enviou (`ticketId` → `contactId`)
   * e lê só a conversa dele: `GET /api/messages?contactId=...&dateFrom=...`. Conversas de terceiros
   * nunca são consultadas. Sem alvos, nada é lido. O texto volta mascarado.
   */
  async fetchInbound(
    since: Date,
    alvos: readonly AlvoResposta[],
    opcoes: OpcoesRecebidas & { tamanhoPagina?: number; maxPaginas?: number } = {},
  ): Promise<InboundMessage[]> {
    const tamanho = opcoes.tamanhoPagina ?? 100;
    const maxPaginas = opcoes.maxPaginas ?? 50;
    // Um dia antes (QA OBS-003): `dateFrom` é uma data sem fuso e o servidor pode interpretá-la em
    // São Paulo; o corte exato continua sendo o filtro por `createdAt >= since` abaixo.
    const desde = new Date(since.getTime() - 86_400_000).toISOString().slice(0, 10);
    const recebidas = new Map<string, InboundMessage>();
    const lidos = new Set<string>();
    for (const alvo of alvos) {
      let contato: string;
      try {
        contato = await this.#contatoDaMensagem(alvo.externaId);
      } catch (erro) {
        // Mensagem ou atendimento inexistente afeta só este alvo; credencial e rede afetam todos.
        if (opcoes.aoFalhar === undefined || !(erro instanceof ZappyApiError) || erro.status !== 404) throw erro;
        opcoes.aoFalhar(alvo);
        continue;
      }
      if (lidos.has(contato)) continue;
      lidos.add(contato);
      for (let pagina = 1; pagina <= maxPaginas; pagina++) {
        const corpo = await this.#get(`/api/messages?contactId=${contato}&dateFrom=${desde}&page=${pagina}&pageSize=${tamanho}`);
        const itens = lista(corpo, ['messages', 'data', 'records']);
        for (const bruto of itens) {
          const m = objeto(bruto);
          // O `contactId` é conferido também aqui: se o servidor ignorar o filtro, nada de fora entra.
          if (m === null || m.fromMe !== false || texto(m.contactId) !== contato) continue;
          const id = texto(m.id);
          const criada = texto(m.createdAt);
          if (id === null || criada === null || Number.isNaN(Date.parse(criada))) continue;
          if (Date.parse(criada) < since.getTime()) continue;
          recebidas.set(id, {
            externaId: id,
            de: alvo.numero,
            texto: mask(texto(m.body) ?? ''),
            recebidaEm: criada,
            respostaA: texto(m.quotedMsgId),
          });
        }
        if (itens.length < tamanho) break;
      }
    }
    return [...recebidas.values()].sort((a, b) => a.recebidaEm.localeCompare(b.recebidaEm) || a.externaId.localeCompare(b.externaId));
  }

  /** Contato de uma mensagem enviada. Mensagens enviadas vêm sem `contactId`: ele sai do atendimento. */
  async #contatoDaMensagem(externaId: string): Promise<string> {
    const valido = (v: string | null): v is string => v !== null && /^[\w-]{1,64}$/.test(v);
    if (!valido(externaId)) throw new ZappyApiError('ID de mensagem inválido.', null);
    const envio = objeto(await this.#get(`/api/messages/${externaId}`));
    const m = objeto(envio?.message) ?? objeto(envio?.data) ?? envio;
    const direto = texto(m?.contactId);
    if (valido(direto)) return direto;
    const atendimento = texto(m?.ticketId);
    if (valido(atendimento)) {
      const corpo = objeto(await this.#get(`/api/tickets/${atendimento}`));
      const t = objeto(corpo?.ticket) ?? objeto(corpo?.data) ?? corpo;
      const contato = texto(t?.contactId) ?? texto(objeto(t?.contact)?.id);
      if (valido(contato)) return contato;
    }
    throw new ZappyApiError(`Zappy: não foi possível identificar o contato da mensagem enviada ${externaId}.`, 404);
  }

  /**
   * O corpo do webhook do tipo "Mensagens" não está documentado (spike, Decisão D3).
   * Até o suporte do Zappy confirmar o formato, as respostas entram por polling (Story 2.5)
   * e este método não reconhece nenhum payload.
   */
  parseInbound(): InboundMessage | null {
    return null;
  }
}
