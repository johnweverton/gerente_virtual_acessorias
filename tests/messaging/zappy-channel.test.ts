import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ERRO_JANELA_24H,
  ZappyApiError,
  ZappyChannel,
  ZappyConfigError,
  configZappyDoAmbiente,
  extrairIdEnvio,
  numeroWhatsapp,
  statusParaOutbox,
  validarBaseUrl,
  zappyBaseUrl,
  type MessageChannel,
  type ZappyFetch,
  type ZappyRequestInit,
  type ZappyResponseLike,
} from '#src/messaging/index.js';
import { expectSemSegredos } from '../helpers/secret-scan.js';

const API_KEY = 'zk-ficticia-0000-chave-de-teste';
const BASE = 'https://api-exemplo.zapcontabil.chat';
const out = { mensagemId: 'm1', para: '+55 (11) 90000-0001', publico: 'interno' as const, corpo: 'Olá', chaveIdempotencia: 'k1' };

function resposta(status: number, corpo: unknown): ZappyResponseLike {
  const texto = typeof corpo === 'string' ? corpo : JSON.stringify(corpo);
  return { status, ok: status >= 200 && status < 300, text: () => Promise.resolve(texto) };
}

function fetchFalso(...respostas: (ZappyResponseLike | Error)[]) {
  const chamadas: { url: string; init: ZappyRequestInit }[] = [];
  const fn: ZappyFetch = (url, init) => {
    chamadas.push({ url, init });
    const r = respostas[Math.min(chamadas.length - 1, respostas.length - 1)];
    if (r === undefined) return Promise.reject(new Error('sem resposta configurada'));
    return r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
  };
  return { fn, chamadas };
}

function canal(f: ZappyFetch, extra: Partial<{ conexaoTime: number; conexaoOficial: number }> = {}) {
  return new ZappyChannel({ baseUrl: BASE, apiKey: API_KEY, fetch: f, ...extra });
}

function corpoJson(init: ZappyRequestInit | undefined): Record<string, unknown> {
  return JSON.parse(init?.body ?? '{}') as Record<string, unknown>;
}

describe('configuração (AC 6)', () => {
  it('monta e valida a URL base', () => {
    expect(zappyBaseUrl(' Meu-Escritorio2 ')).toBe('https://api-meu-escritorio2.zapcontabil.chat');
    expect(validarBaseUrl('https://api-x.zapcontabil.chat/')).toBe('https://api-x.zapcontabil.chat');
    for (const ruim of ['http://api-x.zapcontabil.chat', 'nao-e-url', 'https://u:p@x.com', 'https://x.com/api', 'https://x.com?a=1']) {
      expect(() => validarBaseUrl(ruim), ruim).toThrow(ZappyConfigError);
    }
    for (const s of ['', 'a.b', 'evil.com/x', '-x']) expect(() => zappyBaseUrl(s)).toThrow(ZappyConfigError);
  });

  it('lê o ambiente: ZAPPY_BASE_URL tem prioridade, ZAPPY_SUBDOMINIO é aceito, IDs de conexão opcionais', () => {
    expect(configZappyDoAmbiente({ ZAPPY_BASE_URL: BASE, ZAPPY_API_KEY: API_KEY })).toEqual({ baseUrl: BASE, apiKey: API_KEY });
    expect(
      configZappyDoAmbiente({
        ZAPPY_SUBDOMINIO: 'exemplo',
        ZAPPY_API_KEY: API_KEY,
        ZAPPY_CONNECTION_ID_TIME: '3',
        ZAPPY_CONNECTION_ID_OFICIAL: ' 7 ',
      }),
    ).toEqual({ baseUrl: BASE, apiKey: API_KEY, conexaoTime: 3, conexaoOficial: 7 });
  });

  it('erro claro quando faltam variáveis, sem expor valores', () => {
    expect(() => configZappyDoAmbiente({})).toThrow('Variáveis de ambiente ausentes para o Zappy: ZAPPY_BASE_URL, ZAPPY_API_KEY.');
    expect(() => configZappyDoAmbiente({ ZAPPY_BASE_URL: BASE, ZAPPY_API_KEY: '  ' })).toThrow('ZAPPY_API_KEY');
    try {
      configZappyDoAmbiente({ ZAPPY_BASE_URL: BASE, ZAPPY_API_KEY: API_KEY, ZAPPY_CONNECTION_ID_TIME: 'abc' });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ZappyConfigError);
      expect(String(e)).toContain('ZAPPY_CONNECTION_ID_TIME');
      expect(String(e)).not.toContain(API_KEY);
    }
    expect(() => new ZappyChannel({ baseUrl: BASE, apiKey: '', fetch: fetchFalso().fn })).toThrow(ZappyConfigError);
  });

  it('nunca serializa a chave', () => {
    const c = ZappyChannel.doAmbiente({ ZAPPY_BASE_URL: BASE, ZAPPY_API_KEY: API_KEY }, fetchFalso().fn);
    expect(JSON.stringify(c)).not.toContain(API_KEY);
    expect(c.nome).toBe('zappy');
    expect(c.ticketStrategy).toBe('reuseOrClose');
  });
});

describe('numeroWhatsapp', () => {
  it('deixa só os dígitos e rejeita números implausíveis', () => {
    expect(numeroWhatsapp('+55 (11) 90000-0001')).toBe('5511900000001');
    expect(() => numeroWhatsapp('201')).toThrow(ZappyConfigError);
    expect(() => numeroWhatsapp('1'.repeat(16))).toThrow(ZappyConfigError);
  });
});

describe('envio de texto (AC 1, 3)', () => {
  it('POST /api/send/{to} com Bearer, body, connectionFrom e ticketStrategy', async () => {
    const f = fetchFalso(resposta(200, { id: 987 }));
    expect(await canal(f.fn, { conexaoTime: 3 }).send(out)).toEqual({ ok: true, externaId: '987' });
    const [c] = f.chamadas;
    expect(c?.url).toBe(`${BASE}/api/send/5511900000001`);
    expect(c?.init.method).toBe('POST');
    expect(c?.init.headers.Authorization).toBe(`Bearer ${API_KEY}`);
    expect(c?.init.headers['Content-Type']).toBe('application/json');
    expect(corpoJson(c?.init)).toEqual({ body: 'Olá', ticketStrategy: 'reuseOrClose', connectionFrom: 3 });
  });

  it('sem conexão configurada, não envia connectionFrom (o Zappy usa a padrão)', async () => {
    const f = fetchFalso(resposta(200, { id: 'abc' }));
    await canal(f.fn).send(out);
    expect(corpoJson(f.chamadas[0]?.init)).not.toHaveProperty('connectionFrom');
  });

  it.each([
    [{ id: 1 }, '1'],
    [{ messageId: 'x-2' }, 'x-2'],
    [{ message: { id: 3 } }, '3'],
    [{ data: { id: '4' } }, '4'],
    [{ outro: 5 }, null],
    [[1], null],
    ['texto', null],
  ])('extrairIdEnvio(%j) = %j', (corpo, esperado) => {
    expect(extrairIdEnvio(corpo)).toBe(esperado);
  });

  it('2xx sem ID é falha definitiva', async () => {
    const r = await canal(fetchFalso(resposta(200, 'não-json')).fn).send(out);
    expect(r).toEqual({ ok: false, motivo: 'definitiva', incerta: true, erro: 'Zappy: resposta de envio sem ID da mensagem.' });
  });

  it('400 OfficialApiWindowError → janela_24h', async () => {
    const r = await canal(
      fetchFalso(resposta(400, { error: 'ERR_OFFICIAL_WINDOW', message: 'Janela de 24 horas fechada' })).fn,
    ).send(out);
    expect(r).toMatchObject({ ok: false, motivo: 'janela_24h' });
  });

  it.each([
    [400, 'definitiva'],
    [401, 'definitiva'],
    [404, 'definitiva'],
    [429, 'retentavel'],
    [500, 'retentavel'],
    [503, 'retentavel'],
  ])('HTTP %i → %s', async (status, motivo) => {
    const r = await canal(fetchFalso(resposta(status, { message: `falhou com ${API_KEY}` })).fn).send(out);
    expect(r).toMatchObject({ ok: false, motivo });
    expect(JSON.stringify(r)).not.toContain(API_KEY);
    expect(JSON.stringify(r)).toContain(`HTTP ${status}`);
  });

  it('erro de rede é retentável e não expõe a chave', async () => {
    const r = await canal(fetchFalso(new Error(`ECONNRESET ${API_KEY}`)).fn).send(out);
    expect(r).toMatchObject({ ok: false, motivo: 'retentavel' });
    expect(JSON.stringify(r)).not.toContain(API_KEY);
  });

  it('destinatário sem número válido falha sem chamar a API', async () => {
    const f = fetchFalso(resposta(200, { id: 1 }));
    expect(await canal(f.fn).send({ ...out, para: '201' })).toMatchObject({ ok: false, motivo: 'definitiva' });
    expect(f.chamadas).toHaveLength(0);
  });

  it('falha ao ler o corpo de erro é tratada', async () => {
    const quebrado: ZappyResponseLike = { status: 500, ok: false, text: () => Promise.reject(new Error('x')) };
    expect(await canal(fetchFalso(quebrado).fn).send(out)).toMatchObject({ ok: false, motivo: 'retentavel' });
  });
});

describe('documento e template (AC 2)', () => {
  it('documento: POST /api/send/document/{to} com url e caption', async () => {
    const f = fetchFalso(resposta(200, { id: 10 }));
    expect(await canal(f.fn, { conexaoTime: 3 }).enviarDocumento('5511900000001', 'https://x/guia.pdf', 'Guia')).toEqual({
      ok: true,
      externaId: '10',
    });
    expect(f.chamadas[0]?.url).toBe(`${BASE}/api/send/document/5511900000001`);
    expect(corpoJson(f.chamadas[0]?.init)).toEqual({
      url: 'https://x/guia.pdf',
      caption: 'Guia',
      connectionFrom: 3,
      ticketStrategy: 'reuseOrClose',
    });
  });

  it('template: exige a conexão oficial e envia os parâmetros', async () => {
    const f = fetchFalso(resposta(200, { id: 11 }));
    await expect(canal(f.fn).enviarTemplate('5511900000001', 'tpl')).rejects.toThrow(ZappyConfigError);
    await canal(f.fn, { conexaoOficial: 7 }).enviarTemplate('5511900000001', 'tpl', {
      corpo: { nome: 'Ana' },
      cabecalho: { h: 1 },
      botoes: { b: 2 },
    });
    expect(f.chamadas[0]?.url).toBe(`${BASE}/api/send-template/5511900000001`);
    expect(corpoJson(f.chamadas[0]?.init)).toEqual({
      templateId: 'tpl',
      connectionFrom: 7,
      ticketStrategy: 'reuseOrClose',
      bodyParams: { nome: 'Ana' },
      headerParams: { h: 1 },
      buttonParams: { b: 2 },
    });
  });
});

describe('status de entrega (AC 4)', () => {
  it.each([
    ['pending', 'enviada'],
    ['sent', 'enviada'],
    ['delivered', 'entregue'],
    ['read', 'lida'],
    ['played', 'lida'],
    ['failed', 'falhou'],
    ['unconfirmed', 'falhou'],
    [null, null],
    ['outro', null],
  ])('%j → %j', (zappy, outbox) => {
    expect(statusParaOutbox(zappy)).toBe(outbox);
  });

  it('GET /api/messages/{id} e janela de 24h pelo código 131047', async () => {
    const f = fetchFalso(resposta(200, { id: '55', status: 'failed', statusError: { code: 131047 } }));
    const s = await canal(f.fn).consultarStatus('55');
    expect(f.chamadas[0]?.url).toBe(`${BASE}/api/messages/55`);
    expect(f.chamadas[0]?.init.method).toBe('GET');
    expect(f.chamadas[0]?.init.body).toBeUndefined();
    expect(s).toEqual({ externaId: '55', statusZappy: 'failed', statusOutbox: 'falhou', errorCode: ERRO_JANELA_24H, janela24hFechada: true });
  });

  it('aceita a mensagem envelopada e errorCode direto', async () => {
    const s = await canal(fetchFalso(resposta(200, { message: { status: 'read', errorCode: null } })).fn).consultarStatus('9');
    expect(s).toMatchObject({ statusOutbox: 'lida', errorCode: null, janela24hFechada: false });
  });

  it('rejeita ID inválido e propaga HTTP/rede/JSON como ZappyApiError sem a chave', async () => {
    await expect(canal(fetchFalso().fn).consultarStatus('../x')).rejects.toThrow(ZappyApiError);
    await expect(canal(fetchFalso(resposta(401, {})).fn).consultarStatus('1')).rejects.toThrow('Verifique a ZAPPY_API_KEY');
    await expect(canal(fetchFalso(resposta(200, 'x')).fn).consultarStatus('1')).rejects.toThrow('não é JSON');
    const erro = await canal(fetchFalso(new Error(`timeout ${API_KEY}`)).fn)
      .consultarStatus('1')
      .catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ZappyApiError);
    expect(String(erro)).not.toContain(API_KEY);
  });
});

describe('conexões e templates (AC 5)', () => {
  it('lista conexões em array cru ou envelopado', async () => {
    const lista = [
      { id: 1, name: 'Time', status: 'CONNECTED', platform: 'whatsapp', number: '5511', isDefault: true },
      { id: 'x' },
      null,
    ];
    for (const corpo of [lista, { connections: lista }, { data: lista }]) {
      expect(await canal(fetchFalso(resposta(200, corpo)).fn).listarConexoes()).toEqual([
        { id: 1, nome: 'Time', status: 'CONNECTED', plataforma: 'whatsapp', numero: '5511', padrao: true },
      ]);
    }
    expect(await canal(fetchFalso(resposta(200, { outro: 1 })).fn).listarConexoes()).toEqual([]);
  });

  it('formato real: platform null usa type e connectionSubType', async () => {
    const real = [
      { id: 6, name: 'Escritório', status: 'CONNECTED', isDefault: true, type: 'whatsapp', platform: null, connectionSubType: null },
      { id: 8, name: 'Oficial', status: 'CONNECTED', isDefault: false, type: 'whatsapp', platform: null, connectionSubType: 'official' },
    ];
    const conexoes = await canal(fetchFalso(resposta(200, real)).fn).listarConexoes();
    expect(conexoes.map((c) => c.plataforma)).toEqual(['whatsapp', 'whatsapp/official']);
  });

  it('lista templates com variáveis', async () => {
    const f = fetchFalso(
      resposta(200, [
        { id: 3, name: 'pedido_documento', language: 'pt_BR', status: 'approved', variableType: 'NAMED', variables: ['nome', { name: 'doc' }, 5, {}], body: 'Olá {{nome}}' },
        { externalId: 'ext', name: 'x', status: 'rejected', variableType: 'OUTRO' },
        {},
      ]),
    );
    expect(await canal(f.fn).listarTemplates(2)).toEqual([
      { id: '3', nome: 'pedido_documento', idioma: 'pt_BR', status: 'approved', tipoVariavel: 'NAMED', variaveis: ['nome', 'doc', '5'], corpo: 'Olá {{nome}}' },
      { id: 'ext', nome: 'x', idioma: null, status: 'rejected', tipoVariavel: null, variaveis: [], corpo: null },
    ]);
    expect(f.chamadas[0]?.url).toBe(`${BASE}/api/connections/2/templates`);
    await expect(canal(f.fn).listarTemplates(-1)).rejects.toThrow(ZappyApiError);
  });
});

describe('recebimento e contrato (AC 8)', () => {
  it('parseInbound não reconhece payloads até o webhook ser documentado (Decisão D3)', () => {
    const c: MessageChannel = canal(fetchFalso().fn);
    expect(c.parseInbound({ id: 1, from: '5511', body: 'ok', timestamp: '2026-11-28T10:00:00Z' })).toBeNull();
  });

  it('não há mais trechos PENDENTE-SPIKE', () => {
    const fonte = readFileSync(new URL('../../src/messaging/zappy-channel.ts', import.meta.url), 'utf8');
    expect(fonte).not.toContain('PENDENTE-SPIKE');
  });

  it('o preview não importa o Zappy; o CLI só o carrega por import dinâmico', () => {
    const preview = readFileSync(new URL('../../src/cli/preview.ts', import.meta.url), 'utf8');
    const index = readFileSync(new URL('../../src/cli/index.ts', import.meta.url), 'utf8');
    expect(preview).not.toMatch(/ZappyChannel|zappy/i);
    expect(index).not.toMatch(/^import .*zappy/im);
    expect(index).toContain("await import('./zappy.js')");
  });

  it('mensagens de erro passam na varredura de segredos', async () => {
    const r = await canal(fetchFalso(resposta(500, { message: `senha: abc123 ${API_KEY}` })).fn).send(out);
    expect(r.ok).toBe(false);
    expectSemSegredos([JSON.stringify(r)], [API_KEY, 'abc123']);
  });
});
