import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { REGRAS_PADRAO, SAIDA, main, type FetchCli } from '#src/cli/index.js';
import { carregarRegras } from '#src/cli/preview.js';
import { criarChamadaGroq, type FetchGroq } from '#src/ia/index.js';
import { listarEquipe, salvarEquipe } from '#src/painel/equipe.js';
import { criarServidor } from '#src/painel/servidor.js';
import { mask } from '#src/privacy/index.js';
import { definirLigada, executarEtapa, lerRotina, passoDoAgendador, vencidos, type ContextoRotina } from '#src/rotina/index.js';
import { FileStore } from '#src/store/index.js';

const FIXTURES = join(import.meta.dirname, '..', 'fixtures', 'preview');
/** Sexta-feira, 08:00 em São Paulo. */
const DIA = '2026-11-27';
const AGORA = new Date(`${DIA}T11:00:00Z`);
const ENV = { ZAPPY_BASE_URL: 'https://api-exemplo.zapcontabil.chat', ZAPPY_API_KEY: 'zk-teste-rotina' };
const temporarios: string[] = [];
afterAll(() => {
  for (const d of temporarios) rmSync(d, { recursive: true, force: true });
});

const CADASTRO = ['201', '202', '204', '210'].map((id) => ({
  acessorias_user_id: id,
  whatsapp: `5511900000${id}`,
  lider_id: id === '210' ? null : '210',
  modo_envio: 'assistido',
}));

function pasta(): string {
  const dados = mkdtempSync(join(tmpdir(), 'gv-rotina-'));
  temporarios.push(dados);
  writeFileSync(join(dados, 'cadastro-time.json'), JSON.stringify({ colaboradores: CADASTRO }));
  mkdirSync(join(dados, 'coletas'));
  cpSync(FIXTURES, join(dados, 'coletas', DIA), { recursive: true });
  return dados;
}

function zappy() {
  const envios: string[] = [];
  const fn: FetchCli = (url, init) => {
    if (init.method === 'POST') envios.push(url);
    const corpo = init.method === 'POST' ? { id: `z-${envios.length}` } : { status: 'delivered', messages: [] };
    return Promise.resolve({ status: 200, ok: true, text: () => Promise.resolve(JSON.stringify(corpo)) });
  };
  return { fn, envios };
}

async function contexto(dados: string, fetch: FetchCli, extra: Partial<ContextoRotina> = {}): Promise<ContextoRotina> {
  return {
    dados,
    env: ENV,
    fetch,
    agora: () => AGORA,
    runId: 'run-teste',
    mask,
    regras: await carregarRegras(REGRAS_PADRAO),
    coletar: () => Promise.resolve('ok'),
    ...extra,
  };
}

describe('rotina automática', () => {
  it('nasce desligada e desligada não coleta nem envia', async () => {
    const dados = pasta();
    const z = zappy();
    let coletas = 0;
    expect((await lerRotina(dados)).ligada).toBe(false);
    const r = await executarEtapa('manha', await contexto(dados, z.fn, { coletar: () => Promise.resolve((coletas++, 'ok')) }));
    expect(r.status).toBe('ignorada');
    expect(coletas).toBe(0);
    expect(z.envios).toHaveLength(0);
  });

  it('ligada: envia sem aprovação e não repete a cobrança no mesmo dia', async () => {
    const dados = pasta();
    const z = zappy();
    await definirLigada(dados, true);
    const primeira = await executarEtapa('manha', await contexto(dados, z.fn));
    expect(primeira.status).toBe('ok');
    expect(primeira.enviadas).toBeGreaterThan(1);
    expect(z.envios).toHaveLength(primeira.enviadas);
    const segunda = await executarEtapa('manha', await contexto(dados, z.fn));
    expect(segunda.enviadas).toBe(0);
    expect(z.envios).toHaveLength(primeira.enviadas);
  });

  it('respeita o limite diário: o excedente fica como rascunho', async () => {
    const dados = pasta();
    const z = zappy();
    writeFileSync(join(dados, 'rotina.json'), JSON.stringify({ ligada: true, max_mensagens_dia: 1 }));
    const r = await executarEtapa('manha', await contexto(dados, z.fn));
    expect(r.enviadas).toBe(1);
    expect(r.retidas).toBeGreaterThan(0);
    expect(z.envios).toHaveLength(1);
    const store = await FileStore.abrir(dados);
    expect((await store.outbox.listar()).filter((m) => m.status === 'rascunho')).toHaveLength(r.retidas);
  });

  it('coleta incompleta não cobra ninguém', async () => {
    const dados = pasta();
    const z = zappy();
    await definirLigada(dados, true);
    const r = await executarEtapa('manha', await contexto(dados, z.fn, { coletar: () => Promise.resolve('parcial') }));
    expect(r.status).toBe('falhou');
    expect(z.envios).toHaveLength(0);
  });

  it('desligar durante a coleta impede o envio', async () => {
    const dados = pasta();
    const z = zappy();
    await definirLigada(dados, true);
    const r = await executarEtapa('manha', await contexto(dados, z.fn, { coletar: () => definirLigada(dados, false).then(() => 'ok') }));
    expect(r.enviadas).toBe(0);
    expect(z.envios).toHaveLength(0);
  });

  it('não roda no fim de semana nem fora da tolerância', async () => {
    const config = { ...(await lerRotina(pasta())), ligada: true };
    expect(vencidos(config, AGORA).devidos.map((h) => h.etapa)).toEqual(['manha']);
    expect(vencidos(config, new Date('2026-11-28T11:00:00Z')).devidos).toEqual([]);
    expect(vencidos(config, new Date(`${DIA}T23:30:00Z`)).devidos).toEqual([]);
    expect(vencidos({ ...config, feriados: [DIA] }, AGORA).devidos).toEqual([]);
  });

  it('o agendador dispara cada horário uma única vez', async () => {
    const dados = pasta();
    await definirLigada(dados, true);
    const rodadas: string[] = [];
    const executar = (e: string) => Promise.resolve(rodadas.push(e));
    await passoDoAgendador(dados, AGORA, executar);
    await passoDoAgendador(dados, AGORA, executar);
    expect(rodadas).toEqual(['manha']);
  });

  it('CLI: status, ligar e desligar', async () => {
    const dados = pasta();
    const rodar = async (argv: string[]) => {
      let saida = '';
      const codigo = await main(argv, { stdout: (t) => (saida += t), stderr: (t) => (saida += t), env: ENV });
      return { codigo, saida };
    };
    expect((await rodar(['rotina', 'status', '--dados', dados])).saida).toContain('desligada');
    expect((await rodar(['rotina', 'ligar', '--dados', dados])).saida).toContain('LIGADA');
    expect((await rodar(['rotina', 'desligar', '--dados', dados])).saida).toContain('desligada');
    expect((await rodar(['rotina', 'executar', 'noite', '--dados', dados])).codigo).toBe(SAIDA.argumentos);
  });
});

describe('painel', () => {
  it('serve os dados sem telefones e protege a chave liga/desliga', async () => {
    const dados = pasta();
    const servidor = criarServidor({ dados, regras: await carregarRegras(REGRAS_PADRAO), agora: () => AGORA, mask });
    await new Promise<void>((ok) => servidor.listen(0, '127.0.0.1', ok));
    const { port } = servidor.address() as AddressInfo;
    const pedir = (method: string, path: string, headers: Record<string, string> = {}, body?: string) =>
      new Promise<{ status: number; corpo: string }>((ok, falha) => {
        const req = request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
          let corpo = '';
          res.on('data', (p) => (corpo += String(p)));
          res.on('end', () => {
            ok({ status: res.statusCode ?? 0, corpo });
          });
        });
        req.on('error', falha);
        req.end(body);
      });
    try {
      const r = await pedir('GET', '/api/painel');
      expect(r.status).toBe(200);
      const painel = JSON.parse(r.corpo) as { totais: { pendencias: number }; pessoas: unknown[] };
      expect(painel.totais.pendencias).toBeGreaterThan(0);
      expect(painel.pessoas.length).toBeGreaterThan(0);
      expect(r.corpo).not.toContain('5511900000');

      expect((await pedir('GET', '/api/painel', { host: 'site-malicioso.example' })).status).toBe(403);
      expect((await pedir('POST', '/api/rotina', {}, '{"ligada":true}')).status).toBe(403);
      expect((await lerRotina(dados)).ligada).toBe(false);
      expect((await pedir('POST', '/api/rotina', { 'x-gerente-virtual': '1' }, '{"ligada":"sim"}')).status).toBe(400);
      expect((await pedir('POST', '/api/rotina', { 'x-gerente-virtual': '1' }, '{"ligada":true}')).status).toBe(200);
      expect((await lerRotina(dados)).ligada).toBe(true);
      expect((await pedir('GET', '/')).corpo).toContain('Gerente Virtual');

      const seguro = { 'x-gerente-virtual': '1' };
      expect((await pedir('POST', '/api/equipe', {}, '{"pessoas":[]}')).status).toBe(403);
      const ajustes = { horarios: { manha: '08:00', meio_dia: '13:00', respostas: [] }, max_mensagens_dia: 3, feriados: ['2026-12-25'] };
      expect((await pedir('POST', '/api/ajustes', seguro, JSON.stringify(ajustes))).status).toBe(200);
      expect(await lerRotina(dados)).toMatchObject({ ligada: true, max_mensagens_dia: 3, feriados: ['2026-12-25'] });
      expect((await pedir('POST', '/api/ajustes', seguro, JSON.stringify({ ...ajustes, ligada: false }))).status).toBe(400);
    } finally {
      servidor.close();
    }
  });
});

describe('cadastro pela tela', () => {
  const alterar = (p: { id: string; whatsapp: string; liderId: string; recebe: boolean }) => ({
    id: p.id,
    whatsapp: p.whatsapp,
    liderId: p.liderId,
    recebe: p.recebe,
  });

  it('lista as pessoas da Acessórias e grava preservando campos desconhecidos', async () => {
    const dados = pasta();
    const arquivo = join(dados, 'cadastro-time.json');
    writeFileSync(arquivo, JSON.stringify({ _comentario: 'manter', colaboradores: CADASTRO.map((e) => ({ ...e, nota: 'x' })) }));
    const equipe = await listarEquipe(dados, mask);
    expect(equipe.length).toBeGreaterThan(CADASTRO.length);
    await salvarEquipe(dados, { pessoas: equipe.map((p) => alterar(p.id === '201' ? { ...p, whatsapp: '(11) 98888-7777', recebe: false } : p)) }, mask);
    const depois = JSON.parse(readFileSync(arquivo, 'utf8')) as { _comentario: string; colaboradores: Record<string, unknown>[] };
    expect(depois._comentario).toBe('manter');
    expect(depois.colaboradores).toHaveLength(CADASTRO.length);
    expect(depois.colaboradores[0]).toMatchObject({ nota: 'x', whatsapp: '(11) 98888-7777', modo_envio: 'sombra' });
    expect((await listarEquipe(dados, mask)).find((p) => p.id === '201')?.whatsapp).toBe('5511988887777');
    expect(readFileSync(`${arquivo}.bak`, 'utf8')).toContain('manter');
  });

  it('recusa número inválido ou líder de si mesmo, sem alterar o arquivo', async () => {
    const dados = pasta();
    const antes = readFileSync(join(dados, 'cadastro-time.json'), 'utf8');
    const equipe = await listarEquipe(dados, mask);
    const um = equipe.find((p) => p.id === '201');
    if (um === undefined) throw new Error('fixture sem 201');
    await expect(salvarEquipe(dados, { pessoas: [alterar({ ...um, whatsapp: '123' })] }, mask)).rejects.toThrow(/número inválido/);
    await expect(salvarEquipe(dados, { pessoas: [alterar({ ...um, liderId: '201' })] }, mask)).rejects.toThrow(/líder de si mesmo/);
    await expect(salvarEquipe(dados, { pessoas: [alterar({ ...um, id: '999' })] }, mask)).rejects.toThrow(/desconhecida/);
    expect(readFileSync(join(dados, 'cadastro-time.json'), 'utf8')).toBe(antes);
  });
});

describe('Groq', () => {
  const resposta = (status: number, corpo: unknown) => ({ status, ok: status < 300, text: () => Promise.resolve(JSON.stringify(corpo)) });

  it('repete após 429 e lê a saída estruturada', async () => {
    const saida = { situacao: 'nenhuma', quem_trava_id: null, protocolo: null, proxima_data: null, evidencias: [] };
    const pedidos: string[] = [];
    const fetch: FetchGroq = (_url, init) => {
      pedidos.push(init.body);
      return Promise.resolve(
        pedidos.length === 1
          ? resposta(429, {})
          : resposta(200, { choices: [{ message: { content: JSON.stringify(saida) }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } }),
      );
    };
    const r = await criarChamadaGroq({ chave: 'gsk-teste', fetch, esperar: () => Promise.resolve() })({ sistema: 's', usuario: 'u' });
    expect(r).toEqual({ saida, stopReason: 'stop', tokensEntrada: 10, tokensSaida: 5 });
    expect(pedidos).toHaveLength(2);
    expect(pedidos[0]).toContain('"json_schema"');
  });

  it('erro não expõe a chave nem o corpo', async () => {
    const chamada = criarChamadaGroq({ chave: 'gsk-segredo', fetch: () => Promise.resolve(resposta(401, { error: 'gsk-segredo' })) });
    await expect(chamada({ sistema: 's', usuario: 'u' })).rejects.toThrow('Groq respondeu 401.');
  });
});
