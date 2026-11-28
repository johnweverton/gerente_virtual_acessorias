import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ZAPPY_PATH_ENVIO,
  ZappyChannel,
  ZappyConfigError,
  zappyBaseUrl,
  type MessageChannel,
  type ZappyFetch,
  type ZappyRequestInit,
  type ZappyResponseLike,
} from '#src/messaging/index.js';

const API_KEY = 'zk-ficticia-0000';
const out = { mensagemId: 'm1', para: '5511900000001', publico: 'interno' as const, corpo: 'Olá', chaveIdempotencia: 'k1' };

function resposta(status: number, corpo: string): ZappyResponseLike {
  return { status, ok: status >= 200 && status < 300, text: () => Promise.resolve(corpo) };
}

function fetchFalso(r: ZappyResponseLike | Error) {
  const chamadas: { url: string; init: ZappyRequestInit }[] = [];
  const fn: ZappyFetch = (url, init) => {
    chamadas.push({ url, init });
    return r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
  };
  return { fn, chamadas };
}

describe('ZappyChannel provisório (AC 3)', () => {
  it('monta a URL https://api-{subdominio}.zapcontabil.chat', () => {
    expect(zappyBaseUrl('escritorio')).toBe('https://api-escritorio.zapcontabil.chat');
    expect(zappyBaseUrl(' Meu-Escritorio2 ')).toBe('https://api-meu-escritorio2.zapcontabil.chat');
    const c = new ZappyChannel({ subdominio: 'exemplo', apiKey: API_KEY, fetch: fetchFalso(resposta(200, '{}')).fn });
    expect(c.baseUrl).toBe('https://api-exemplo.zapcontabil.chat');
    expect(c.nome).toBe('zappy');
  });

  it.each(['', 'a.b', 'evil.com/x', 'a b', '-x', 'x-'])('subdomínio inválido %j é rejeitado', (s) => {
    expect(() => zappyBaseUrl(s)).toThrow(ZappyConfigError);
  });

  it('lê as variáveis só na construção e dá erro claro quando faltam', () => {
    const { fn } = fetchFalso(resposta(200, '{}'));
    expect(() => ZappyChannel.doAmbiente({}, fn)).toThrow(
      'Variáveis de ambiente ausentes para o Zappy: ZAPPY_SUBDOMINIO, ZAPPY_API_KEY.',
    );
    expect(() => ZappyChannel.doAmbiente({ ZAPPY_SUBDOMINIO: 'x', ZAPPY_API_KEY: '  ' }, fn)).toThrow('ZAPPY_API_KEY');
    expect(() => new ZappyChannel({ subdominio: 'x', apiKey: '', fetch: fn })).toThrow(ZappyConfigError);
    const c = ZappyChannel.doAmbiente({ ZAPPY_SUBDOMINIO: 'exemplo', ZAPPY_API_KEY: API_KEY }, fn);
    expect(c.baseUrl).toBe('https://api-exemplo.zapcontabil.chat');
  });

  it('envia POST com payload provisório e devolve o ID externo', async () => {
    const f = fetchFalso(resposta(200, '{"id": 987}'));
    const c = new ZappyChannel({ subdominio: 'exemplo', apiKey: API_KEY, fetch: f.fn });
    expect(await c.send(out)).toEqual({ ok: true, externaId: '987' });
    expect(f.chamadas).toHaveLength(1);
    expect(f.chamadas[0]?.url).toBe(`https://api-exemplo.zapcontabil.chat${ZAPPY_PATH_ENVIO}`);
    expect(f.chamadas[0]?.init.method).toBe('POST');
    expect(f.chamadas[0]?.init.headers['Idempotency-Key']).toBe('k1');
    expect(JSON.parse(f.chamadas[0]?.init.body ?? '')).toEqual({ number: '5511900000001', body: 'Olá' });
  });

  it.each([
    [resposta(500, `erro ${API_KEY}`), 'Zappy: HTTP 500 ao enviar.'],
    [resposta(200, 'não json'), 'Zappy: resposta de envio não é JSON (PENDENTE-SPIKE).'],
    [resposta(200, '{"sem": "id"}'), 'Zappy: resposta de envio sem ID externo (PENDENTE-SPIKE).'],
    [resposta(200, 'null'), 'Zappy: resposta de envio sem ID externo (PENDENTE-SPIKE).'],
    [new Error(`ECONNRESET com ${API_KEY}`), 'Zappy: falha de rede ao enviar (ECONNRESET com [REDACTED]).'],
  ])('falhas viram SendResult ok=false sem vazar a chave (%#)', async (r, erro) => {
    const c = new ZappyChannel({ subdominio: 'exemplo', apiKey: API_KEY, fetch: fetchFalso(r).fn });
    const resultado = await c.send(out);
    expect(resultado).toEqual({ ok: false, erro });
    expect(JSON.stringify(resultado)).not.toContain(API_KEY);
  });

  it('falha não-Error e falha ao ler o corpo são tratadas', async () => {
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- simula rejeição com não-Error
    const rejeitaTexto: ZappyFetch = () => Promise.reject('texto');
    const c1 = new ZappyChannel({ subdominio: 'exemplo', apiKey: API_KEY, fetch: rejeitaTexto });
    expect(await c1.send(out)).toEqual({ ok: false, erro: 'Zappy: falha de rede ao enviar (texto).' });
    const corpoQuebrado: ZappyFetch = () =>
      Promise.resolve({ status: 502, ok: false, text: () => Promise.reject(new Error('stream')) });
    const c2 = new ZappyChannel({ subdominio: 'exemplo', apiKey: API_KEY, fetch: corpoQuebrado });
    expect(await c2.send(out)).toEqual({ ok: false, erro: 'Zappy: HTTP 502 ao enviar.' });
  });

  it('parseInbound aceita só a forma provisória', () => {
    const c = new ZappyChannel({ subdominio: 'exemplo', apiKey: API_KEY, fetch: fetchFalso(resposta(200, '{}')).fn });
    expect(c.parseInbound({ id: 1, from: '5511', body: 'ok', timestamp: '2026-11-28T09:00:00-03:00', quotedId: 'q' })).toEqual({
      externaId: '1',
      de: '5511',
      texto: 'ok',
      recebidaEm: '2026-11-28T09:00:00-03:00',
      respostaA: 'q',
    });
    expect(c.parseInbound({ id: 'a', from: '5511', body: 'ok', timestamp: '2026-11-28T09:00:00Z' })?.respostaA).toBeNull();
    expect(c.parseInbound({ id: 'a', from: '5511', body: 'ok', timestamp: 'lixo' })).toBeNull();
    expect(c.parseInbound({ id: null, from: '5511', body: 'ok' })).toBeNull();
    expect(c.parseInbound(null)).toBeNull();
    expect('fetchInbound' in (c as MessageChannel)).toBe(false);
  });

  it('todo trecho não confirmado está marcado PENDENTE-SPIKE (CON-9)', () => {
    const fonte = readFileSync(new URL('../../src/messaging/zappy-channel.ts', import.meta.url), 'utf8');
    expect(fonte.match(/PENDENTE-SPIKE/g)?.length).toBeGreaterThanOrEqual(8);
    for (const trecho of ['ZAPPY_PATH_ENVIO =', 'Authorization:', 'Idempotency-Key', 'body: JSON.stringify', 'parseInbound(']) {
      const linha = fonte.split('\n').findIndex((l) => l.includes(trecho));
      const vizinhanca = fonte.split('\n').slice(Math.max(0, linha - 2), linha + 2).join('\n');
      expect(vizinhanca, trecho).toContain('PENDENTE-SPIKE');
    }
  });

  it('o CLI não importa o ZappyChannel (R4)', () => {
    const cli = readFileSync(new URL('../../src/cli/index.ts', import.meta.url), 'utf8');
    expect(cli).not.toMatch(/ZappyChannel|zappy-channel/);
  });
});
