/**
 * Serviço de envio sobre o outbox (Story 1.5 AC 5 e 6, FR-10, NFR-6).
 *
 * - `sombra` (único modo exigido no Épico 1): grava em `rascunho` e nunca chama `send`;
 *   aprovar ou enviar lança `ModoSombraError`.
 * - `assistido`: grava em `rascunho`; aprovação e envio são explícitos.
 * - `automatico`: grava, aprova e envia em sequência.
 *
 * Falha de envio mantém a mensagem em `aprovada` (reenviável) e não cria nova linha.
 */
import type { DataHoraISO, Mensagem, ModoEnvio, StatusMensagem } from '#src/domain/index.js';
import type { MessageChannel, SendResult } from './channel.js';
import {
  MensagemNaoEncontradaError,
  TransicaoInvalidaError,
  transicaoValida,
  transicionar,
  type OutboxRepository,
  type ResultadoRegistro,
} from './outbox.js';

export class ModoSombraError extends Error {
  constructor(readonly mensagemId: string) {
    super(`Modo sombra: a mensagem ${mensagemId} não pode sair de rascunho nem ser enviada.`);
    this.name = 'ModoSombraError';
  }
}

export type ResultadoEnvio =
  | { ok: true; mensagem: Mensagem }
  | { ok: false; mensagem: Mensagem; erro: string };

export interface OpcoesServicoEnvio {
  repositorio: OutboxRepository;
  canal: MessageChannel;
  modo: ModoEnvio;
  /** Relógio injetável (data/hora de envio). */
  agora: () => DataHoraISO;
  /** Mascaramento aplicado às mensagens de erro do canal (padrão: identidade). */
  mask?: (texto: string) => string;
}

export class ServicoEnvio {
  readonly modo: ModoEnvio;
  readonly #repo: OutboxRepository;
  readonly #canal: MessageChannel;
  readonly #agora: () => DataHoraISO;
  readonly #mask: (texto: string) => string;

  constructor(opcoes: OpcoesServicoEnvio) {
    this.modo = opcoes.modo;
    this.#repo = opcoes.repositorio;
    this.#canal = opcoes.canal;
    this.#agora = opcoes.agora;
    this.#mask = opcoes.mask ?? ((t) => t);
  }

  async #exigir(id: string): Promise<Mensagem> {
    const m = await this.#repo.obter(id);
    if (m === undefined) throw new MensagemNaoEncontradaError(id);
    return m;
  }

  #bloquearSombra(id: string): void {
    if (this.modo === 'sombra') throw new ModoSombraError(id);
  }

  /** Grava como `rascunho` (idempotente pela chave). */
  async registrar(m: Mensagem): Promise<ResultadoRegistro> {
    if (m.status !== 'rascunho') throw new RangeError(`Mensagem ${m.id} deve entrar no outbox como rascunho.`);
    return this.#repo.registrar(m);
  }

  async aprovar(id: string): Promise<Mensagem> {
    this.#bloquearSombra(id);
    const m = transicionar(await this.#exigir(id), 'aprovada');
    await this.#repo.salvar(m);
    return m;
  }

  async descartar(id: string): Promise<Mensagem> {
    const m = transicionar(await this.#exigir(id), 'descartada');
    await this.#repo.salvar(m);
    return m;
  }

  /** Envia uma mensagem `aprovada`; em falha, ela continua `aprovada` para reenvio. */
  async enviar(id: string): Promise<ResultadoEnvio> {
    this.#bloquearSombra(id);
    const atual = await this.#exigir(id);
    if (atual.status === 'enviada' || atual.status === 'entregue' || atual.status === 'lida' || atual.status === 'respondida') {
      return { ok: true, mensagem: atual };
    }
    if (!transicaoValida(atual.status, 'enviada')) throw new TransicaoInvalidaError(atual.id, atual.status, 'enviada');
    let resultado: SendResult;
    try {
      resultado = await this.#canal.send({
        mensagemId: atual.id,
        para: atual.destinatario,
        publico: atual.publico,
        corpo: atual.corpo,
        chaveIdempotencia: atual.chave_idempotencia,
      });
    } catch (erro) {
      resultado = { ok: false, erro: erro instanceof Error ? erro.message : String(erro) };
    }
    if (!resultado.ok) return { ok: false, mensagem: atual, erro: this.#mask(resultado.erro) };
    const enviada = transicionar(atual, 'enviada', { externaId: resultado.externaId, em: this.#agora() });
    await this.#repo.salvar(enviada);
    return { ok: true, mensagem: enviada };
  }

  /** Avança status de retorno do canal (`entregue`, `lida`, `respondida`). */
  async atualizarStatus(id: string, para: Extract<StatusMensagem, 'entregue' | 'lida' | 'respondida'>): Promise<Mensagem> {
    const m = transicionar(await this.#exigir(id), para);
    await this.#repo.salvar(m);
    return m;
  }

  /** Registra todas; no modo `automatico`, aprova e envia as recém-criadas ou ainda pendentes. */
  async processar(mensagens: readonly Mensagem[]): Promise<Mensagem[]> {
    const saida: Mensagem[] = [];
    for (const m of mensagens) {
      const { mensagem } = await this.registrar(m);
      if (this.modo !== 'automatico') {
        saida.push(mensagem);
        continue;
      }
      if (mensagem.status === 'rascunho') await this.aprovar(mensagem.id);
      const r = await this.enviar(mensagem.id);
      saida.push(r.mensagem);
    }
    return saida;
  }
}
