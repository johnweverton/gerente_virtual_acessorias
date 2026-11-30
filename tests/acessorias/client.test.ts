import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { AcessoriasClient, type AcessoriasClientOptions, backoffDelay } from '#src/acessorias/client.js';
import {
  AcessoriasApiError,
  AcessoriasConfigError,
  AcessoriasHttpError,
  AcessoriasQueryError,
  AcessoriasRateLimitError,
} from '#src/acessorias/errors.js';
import { NETWORK_BLOCKED_MESSAGE } from '../setup/block-network.js';
import { type FakeReply, fakeClock, fakeFetch } from './fakes.js';

const TOKEN = 'tok-ficticio-SECRETO-123';
const BASE = 'https://acessorias.exemplo.invalid/api/';
// 2026-11-28 12:00 em São Paulo (15:00 UTC).
const AGORA = Date.UTC(2026, 10, 28, 15, 0);

function criar(respostas: FakeReply[], extra: Partial<AcessoriasClientOptions> = {}) {
  const clock = fakeClock(AGORA);
  const ff = fakeFetch(respostas);
  const client = new AcessoriasClient({
    baseUrl: BASE,
    token: TOKEN,
    fetch: ff.fetch,
    now: clock.now,
    sleep: clock.sleep,
    random: () => 0,
    ...extra,
  });
  return { client, clock, calls: ff.calls };
}

async function capturar<E extends Error>(
  p: Promise<unknown>,
  tipo: abstract new (...args: never[]) => E,
): Promise<E> {
  try {
    await p;
  } catch (erro) {
    if (erro instanceof tipo) return erro;
    throw erro;
  }
  throw new Error('esperava rejeição');
}

describe('AcessoriasClient: configuração e autenticação', () => {
  it('envia Authorization Bearer e monta a URL a partir da baseUrl', async () => {
    const { client, calls } = criar([{ body: { ok: true } }]);
    await client.get('/companies/123', { DtLastDH: '2026-11-28' });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://acessorias.exemplo.invalid/api/companies/123?DtLastDH=2026-11-28');
    expect(calls[0]?.init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(calls[0]?.init.method).toBe('GET');
  });

  it('aceita path sem barra inicial', async () => {
    const { client, calls } = criar([{ body: {} }]);
    await client.get('users');
    expect(calls[0]?.url).toBe('https://acessorias.exemplo.invalid/api/users');
  });

  it.each([
    [{ baseUrl: '' }, 'baseUrl é obrigatória'],
    [{ baseUrl: '   ' }, 'baseUrl é obrigatória'],
    [{ baseUrl: 'sem-esquema' }, 'baseUrl inválida'],
    [{ token: '' }, 'token é obrigatório'],
    [{ maxRetries: -1 }, 'maxRetries'],
    [{ rateLimit: 0 }, 'rateLimit'],
    [{ maxPages: 0 }, 'maxPages'],
  ])('rejeita configuração inválida %j', (extra, mensagem) => {
    expect(() => new AcessoriasClient({ baseUrl: BASE, token: TOKEN, ...extra })).toThrow(AcessoriasConfigError);
    expect(() => new AcessoriasClient({ baseUrl: BASE, token: TOKEN, ...extra })).toThrow(mensagem);
  });

  it('o token não aparece em toString, JSON nem inspect', () => {
    const { client } = criar([]);
    expect(String(client)).not.toContain(TOKEN);
    expect(JSON.stringify(client)).not.toContain(TOKEN);
    expect(inspect(client, { showHidden: true, depth: 5 })).not.toContain(TOKEN);
  });

  it('sem fetch injetado usa o fetch global (bloqueado nos testes)', async () => {
    const client = new AcessoriasClient({ baseUrl: BASE, token: TOKEN, now: () => AGORA, sleep: () => Promise.resolve() });
    const erro = await capturar(client.get('/users'), AcessoriasHttpError);
    expect(erro.message).toContain(NETWORK_BLOCKED_MESSAGE);
  });
});

describe('AcessoriasClient: rate limit integrado', () => {
  it('a 91ª requisição dentro de 60 s espera a janela liberar', async () => {
    const { client, clock, calls } = criar([]);
    for (let i = 0; i < 90; i++) await client.get('/users');
    expect(clock.sleeps).toEqual([]);
    await client.get('/users');
    expect(clock.sleeps).toEqual([60_000]);
    expect(calls).toHaveLength(91);
  });
});

describe('AcessoriasClient: HTTP 429', () => {
  it('backoff exponencial com jitter limitado pelo teto', () => {
    expect([0, 1, 2, 3].map((a) => backoffDelay(a, 1000, 30_000, () => 0))).toEqual([500, 1000, 2000, 4000]);
    expect(backoffDelay(2, 1000, 30_000, () => 1)).toBe(4000);
    expect(backoffDelay(10, 1000, 30_000, () => 0.5)).toBe(22_500);
    expect(backoffDelay(0, 1000, 30_000, () => 7)).toBe(1000);
  });

  it('sucesso após 429 repetido', async () => {
    const { client, clock, calls } = criar([{ status: 429 }, { status: 429 }, { body: [{ id: 1 }] }]);
    await expect(client.get('/users')).resolves.toEqual([{ id: 1 }]);
    expect(calls).toHaveLength(3);
    expect(clock.sleeps).toEqual([500, 1000]);
  });

  it('esgotado o limite, lança AcessoriasRateLimitError', async () => {
    const { client, calls, clock } = criar(
      [{ status: 429 }, { status: 429 }, { status: 429 }, { status: 429 }],
      { maxRetries: 2, random: () => 0.5 },
    );
    const erro = await capturar(client.get('/requests/ListAll'), AcessoriasRateLimitError);
    expect(erro.attempts).toBe(3);
    expect(calls).toHaveLength(3);
    expect(clock.sleeps).toEqual([750, 1500]);
  });

  it('maxRetries = 0 falha na primeira 429', async () => {
    const { client, calls } = criar([{ status: 429 }], { maxRetries: 0 });
    await expect(client.get('/users')).rejects.toBeInstanceOf(AcessoriasRateLimitError);
    expect(calls).toHaveLength(1);
  });
});

describe('AcessoriasClient: erros', () => {
  it('HTTP 200 com chave "Erro" lança AcessoriasApiError com a mensagem original', async () => {
    const { client } = criar([{ body: { Erro: 'Empresa não encontrada' } }]);
    const erro = await capturar(client.get('/companies/999'), AcessoriasApiError);
    expect(erro.message).toBe('Empresa não encontrada');
    expect(erro.path).toBe('/companies/999');
  });

  it('a mensagem de "Erro" passa pelo mask injetado e nunca expõe o token', async () => {
    const { client } = criar([{ body: { Erro: `Token ${TOKEN} inválido; senha: abc` } }], {
      mask: (t) => t.replace(/senha: \S+/g, 'senha: [REDACTED]'),
    });
    const erro = await capturar(client.get('/users'), AcessoriasApiError);
    expect(erro.message).toBe('Token [REDACTED] inválido; senha: [REDACTED]');
  });

  it('"Erro" não textual é serializado', async () => {
    const { client } = criar([{ body: { Erro: { codigo: 7 } } }]);
    await expect(client.get('/users')).rejects.toThrow('{"codigo":7}');
  });

  it('JSON malformado vira AcessoriasApiError', async () => {
    const { client } = criar([{ raw: '<html>' }]);
    await expect(client.get('/users')).rejects.toBeInstanceOf(AcessoriasApiError);
  });

  it('status HTTP inesperado vira AcessoriasHttpError sem retry', async () => {
    const { client, calls } = criar([{ status: 500 }]);
    const erro = await capturar(client.get('/users'), AcessoriasHttpError);
    expect(erro.status).toBe(500);
    expect(calls).toHaveLength(1);
  });

  it('falha de rede vira AcessoriasHttpError com status nulo e sem token', async () => {
    const { client } = criar([new Error(`conexão recusada para ${TOKEN}`)]);
    const erro = await capturar(client.get('/users'), AcessoriasHttpError);
    expect(erro.status).toBeNull();
    expect(erro.message).not.toContain(TOKEN);
  });

  it('falha de rede não-Error também é tratada', async () => {
    const client = new AcessoriasClient({
      baseUrl: BASE,
      token: TOKEN,
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      fetch: () => Promise.reject('texto'),
    });
    await expect(client.get('/users')).rejects.toThrow('Falha de rede em /users: texto');
  });

  it('corpo vazio é tratado como null', async () => {
    const { client } = criar([{ raw: '' }]);
    await expect(client.get('/users')).resolves.toBeNull();
  });
});

describe('AcessoriasClient: paginação por Pagina', () => {
  it('3 páginas + página vazia retorna todos os registros na ordem', async () => {
    const { client, calls } = criar([
      { body: [{ id: 1 }, { id: 2 }] },
      { body: [{ id: 3 }] },
      { body: [{ id: 4 }, { id: 5 }] },
      { body: [] },
    ]);
    const registros = await client.listAll('/requests/ListAll', { Filtro: 'x' });
    expect(registros.map((r) => r.id)).toEqual([1, 2, 3, 4, 5]);
    expect(calls.map((c) => new URL(c.url).searchParams.get('Pagina'))).toEqual(['1', '2', '3', '4']);
    expect(new URL(calls[0]?.url ?? '').searchParams.get('Filtro')).toBe('x');
  });

  it('corpo vazio encerra a paginação', async () => {
    const { client } = criar([{ body: [{ id: 1 }] }, { raw: '' }]);
    await expect(client.listAll('/users')).resolves.toEqual([{ id: 1 }]);
  });

  it('página repetida (endpoint que ignora Pagina) encerra sem duplicar', async () => {
    const { client, calls } = criar([{ body: [{ id: 1 }] }, { body: [{ id: 1 }] }]);
    await expect(client.listAll('/users')).resolves.toEqual([{ id: 1 }]);
    expect(calls).toHaveLength(2);
  });

  it('"Erro" no meio da paginação é propagado', async () => {
    const { client } = criar([{ body: [{ id: 1 }] }, { body: { Erro: 'Falha interna' } }]);
    await expect(client.listAll('/users')).rejects.toThrow('Falha interna');
  });

  it('resposta que não é lista é rejeitada', async () => {
    const { client } = criar([{ body: { id: 1 } }]);
    await expect(client.listAll('/users')).rejects.toThrow('esperava lista');
  });

  it('item que não é objeto é rejeitado', async () => {
    const { client } = criar([{ body: [1] }]);
    await expect(client.listAll('/users')).rejects.toThrow('esperava objeto');
  });

  it('excesso de páginas é interrompido', async () => {
    const { client } = criar([{ body: [{ id: 1 }] }, { body: [{ id: 2 }] }], { maxPages: 2 });
    await expect(client.listAll('/users')).rejects.toThrow('excedeu 2 páginas');
  });
});

describe('AcessoriasClient: recursos', () => {
  it.each([
    ['users', '/users/ListAll'],
    ['departments', '/departments/ListAll'],
    ['companies', '/companies/ListAll'],
    ['requests', '/requests/ListAll'],
    ['processes', '/processes/ListAll'],
  ] as const)('%s consulta %s paginado', async (metodo, caminho) => {
    const { client, calls } = criar([{ body: [{ id: 1 }] }, { body: [] }]);
    await expect(client[metodo]({ query: { X: 1 } })).resolves.toEqual([{ id: 1 }]);
    const url = new URL(calls[0]?.url ?? '');
    expect(url.pathname).toBe(`/api${caminho}`);
    expect(url.searchParams.get('X')).toBe('1');
  });

  it('métodos sem opções funcionam', async () => {
    const { client } = criar([]);
    await expect(client.users()).resolves.toEqual([]);
    await expect(client.departments()).resolves.toEqual([]);
    await expect(client.companies()).resolves.toEqual([]);
    await expect(client.requests()).resolves.toEqual([]);
    await expect(client.processes()).resolves.toEqual([]);
  });

  it.each(['2026-11-28', '28/11/2026', '2026-11-27', '27/11/2026 08:00'])(
    'deliveries aceita DtLastDH de hoje ou ontem (%s)',
    async (dt) => {
      const { client, calls } = criar([{ body: [{ EntID: 1 }] }, { body: [] }]);
      await expect(client.deliveries({ dtLastDH: dt })).resolves.toEqual([{ EntID: 1 }]);
      const url = new URL(calls[0]?.url ?? '');
      expect(url.pathname).toBe('/api/deliveries/ListAll');
      expect(url.searchParams.get('DtLastDH')).toBe(dt);
    },
  );

  it.each(['2026-11-26', '2026-11-29', '01/01/2026'])(
    'deliveries rejeita localmente DtLastDH fora de hoje/ontem (%s) sem gastar requisição',
    async (dt) => {
      const { client, calls } = criar([]);
      await expect(client.deliveries({ dtLastDH: dt })).rejects.toBeInstanceOf(AcessoriasQueryError);
      expect(calls).toHaveLength(0);
    },
  );

  it('deliveries rejeita DtLastDH inválido', async () => {
    const { client, calls } = criar([]);
    await expect(client.deliveries({ dtLastDH: 'ontem' })).rejects.toThrow('DtLastDH inválido');
    expect(calls).toHaveLength(0);
  });

  it('"hoje" de deliveries segue o fuso de São Paulo, não o UTC', async () => {
    // 2026-11-29T01:00Z ainda é 28/11 em São Paulo: 29/11 seria "amanhã".
    const { client, calls } = criar([], { now: () => Date.UTC(2026, 10, 29, 1, 0) });
    await expect(client.deliveries({ dtLastDH: '2026-11-29' })).rejects.toBeInstanceOf(AcessoriasQueryError);
    await expect(client.deliveries({ dtLastDH: '2026-11-27' })).resolves.toEqual([]);
    expect(calls).toHaveLength(1);
  });
});

describe('AcessoriasClient: página de entregas com uma só empresa (Story 2.7)', () => {
  it('objeto com Entregas conta como página de um registro e a paginação segue', async () => {
    const uma = { ID: '2', Entregas: [{ Nome: 'b' }] };
    const { client, calls } = criar([{ body: [{ ID: '1', Entregas: [] }] }, { body: uma }, { status: 204, raw: '' }]);
    await expect(client.deliveries({ dtLastDH: '2026-11-28' })).resolves.toEqual([{ ID: '1', Entregas: [] }, uma]);
    expect(calls).toHaveLength(3);
  });

  it('outro objeto em deliveries, ou objeto nas demais listas, continua sendo erro', async () => {
    await expect(criar([{ body: { qualquer: 1 } }]).client.deliveries({ dtLastDH: '2026-11-28' })).rejects.toThrow('esperava lista');
    await expect(criar([{ body: { Entregas: [] } }]).client.users()).rejects.toThrow('esperava lista');
  });
});

describe('AcessoriasClient: detalhe (Story 2.7)', () => {
  it.each([
    ['requestDetail', '/requests/9%2F1'],
    ['processDetail', '/processes/9%2F1'],
  ] as const)('%s consulta o item e devolve o registro da lista de um', async (metodo, caminho) => {
    const { client, calls } = criar([{ body: [{ id: 1 }] }, { body: { id: 2 } }]);
    await expect(client[metodo]('9/1')).resolves.toEqual({ id: 1 });
    await expect(client[metodo]('9/1')).resolves.toEqual({ id: 2 });
    expect(new URL(calls[0]?.url ?? '').pathname).toBe(`/api${caminho}`);
    expect(new URL(calls[0]?.url ?? '').search).toBe('');
  });

  it.each([[{ body: [] }], [{ raw: '' }], [{ body: ['x'] }]])('resposta sem registro é erro (%j)', async (resposta) => {
    const { client } = criar([resposta]);
    await expect(client.requestDetail('1')).rejects.toThrow('Detalhe vazio ou inesperado');
  });
});
