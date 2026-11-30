import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { AcessoriasHttpError, configAcessoriasDoAmbiente, AcessoriasConfigError, type RawRecord } from '#src/acessorias/index.js';
import { SAIDA, main, type FetchCli } from '#src/cli/index.js';
import { semBom } from '#src/cli/fixtures.js';
import {
  RECURSOS,
  coletar as coletarComRegras,
  gravarJsonAtomico,
  lerCursor,
  listarSemRepetir,
  MAX_JANELAS,
  mascararProfundo,
  mesclarEmpresas,
  renderColeta,
  type FonteAcessorias,
  type OpcoesColeta,
} from '#src/coleta/index.js';
import { mask } from '#src/privacy/index.js';
import { SEGREDOS_PLANTADOS, expectSemSegredos } from '../helpers/secret-scan.js';

const FIXTURES = join(import.meta.dirname, '..', 'fixtures', 'preview');
const ler = (nome: string): RawRecord[] => JSON.parse(semBom(readFileSync(join(FIXTURES, nome), 'utf8'))) as RawRecord[];
const temporarios: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'gv-coleta-'));
  temporarios.push(d);
  return d;
};
afterAll(() => {
  for (const d of temporarios) rmSync(d, { recursive: true, force: true });
});

const DATA = '2026-11-28';
const agora = () => new Date('2026-11-28T11:00:00Z');
const ENCERRADOS = { solicitacao: ['Concluída'] };
const coletar = (o: Omit<OpcoesColeta, 'encerrados'>) => coletarComRegras({ encerrados: ENCERRADOS, ...o });
const EXTRAS = { contacts: '', departments: '', registrationData: '' };

/** Detalhe falso: o registro das fixtures já traz os comentários e passos. */
const detalheDe = (arquivo: string, campo: string, id: string): RawRecord => {
  const r = ler(arquivo).find((x) => x[campo] === id);
  if (r === undefined) throw new Error(`sem ${id}`);
  return r;
};

type Listagem = Exclude<keyof FonteAcessorias, 'requestDetail' | 'processDetail'>;

function fonteFalsa(
  sobrescrever: Partial<Record<Listagem, () => Promise<RawRecord[]>>> = {},
  detalhes: Partial<Pick<FonteAcessorias, 'requestDetail' | 'processDetail'>> = {},
) {
  const chamadas: { recurso: string; opcoes: unknown }[] = [];
  const base: Record<Listagem, RawRecord[]> = {
    users: ler('users.json'),
    departments: ler('departments.json'),
    companies: ler('companies.json'),
    requests: ler('requests.json'),
    processes: ler('processes.json'),
    deliveries: ler('deliveries.json'),
  };
  const fonte = Object.fromEntries(
    (Object.keys(base) as Listagem[]).map((k) => [
      k,
      (opcoes?: unknown) => {
        chamadas.push({ recurso: k, opcoes });
        const f = sobrescrever[k];
        return f !== undefined ? f() : Promise.resolve(structuredClone(base[k]));
      },
    ]),
  ) as unknown as FonteAcessorias;
  fonte.requestDetail = (id) => {
    chamadas.push({ recurso: 'requestDetail', opcoes: id });
    return detalhes.requestDetail?.(id) ?? Promise.resolve(detalheDe('requests.json', 'SolID', id));
  };
  fonte.processDetail = (id) => {
    chamadas.push({ recurso: 'processDetail', opcoes: id });
    return detalhes.processDetail?.(id) ?? Promise.resolve(detalheDe('processes.json', 'ProcID', id));
  };
  return { fonte, chamadas };
}

describe('mascararProfundo / mesclarEmpresas / gravarJsonAtomico', () => {
  it('mascara só strings, em qualquer profundidade', () => {
    const r = mascararProfundo({ a: 'senha: abc123', n: 5, l: [{ t: 'token: xyz98765' }, null, true] }, mask);
    expect(r).toEqual({ a: 'senha: [REDACTED]', n: 5, l: [{ t: 'token: [REDACTED]' }, null, true] });
  });

  it('mescla empresas por ID: a nova substitui a anterior; sem ID entra como veio', () => {
    const [a, b] = ler('companies.json');
    if (a === undefined || b === undefined) throw new Error('fixtures sem empresas');
    const nova = { ...a, Razao: 'Nova' };
    expect(mesclarEmpresas([a, b], [nova, { semId: true }])).toEqual([nova, b, { semId: true }]);
  });

  it('gravação atômica não deixa temporário para trás', async () => {
    const d = tmp();
    await gravarJsonAtomico(join(d, 'x.json'), { a: 1 });
    expect(JSON.parse(readFileSync(join(d, 'x.json'), 'utf8'))).toEqual({ a: 1 });
    await expect(gravarJsonAtomico(join(d, 'nao-existe', 'x.json'), {})).rejects.toThrow();
  });

  it('cursor ausente ou inválido vira cursor vazio', async () => {
    const d = tmp();
    expect((await lerCursor(d)).recursos).toEqual({});
    writeFileSync(join(d, 'cursor.json'), JSON.stringify({ recursos: { companies: 'x', users: '2026-11-27' } }));
    expect((await lerCursor(d)).recursos).toEqual({ users: '2026-11-27' });
  });
});

describe('coletar (AC 1 a 6)', () => {
  it('primeira coleta: completa, grava os 6 recursos mascarados, execucao.json e cursor', async () => {
    const d = tmp();
    const { fonte, chamadas } = fonteFalsa();
    const r = await coletar({ fonte, pasta: d, data: DATA, runId: 'run-1', agora });
    expect(r.status).toBe('ok');
    expect(r.recursos.companies).toEqual({ modo: 'completo', registros: ler('companies.json').length });
    for (const rec of RECURSOS) expect(existsSync(join(d, DATA, `${rec}.json`)), rec).toBe(true);
    const execucao = JSON.parse(readFileSync(join(d, DATA, 'execucao.json'), 'utf8')) as { run_id: string; status: string };
    expect(execucao).toMatchObject({ run_id: 'run-1', status: 'ok' });
    expect((await lerCursor(d)).recursos).toEqual(Object.fromEntries(RECURSOS.map((x) => [x, DATA])));
    const deliveries = chamadas.find((c) => c.recurso === 'deliveries')?.opcoes;
    expect(deliveries).toEqual({ dtLastDH: '2026-11-27', query: { DtInitial: '2026-10-28', DtFinal: '2026-12-29', config: '' } });
    // Nenhum segredo plantado nas fixtures chega ao disco (FR-8).
    const gravado = RECURSOS.map((rec) => readFileSync(join(d, DATA, `${rec}.json`), 'utf8'));
    expectSemSegredos(gravado, SEGREDOS_PLANTADOS);
  });

  it('segunda coleta: empresas incrementais com DtLastDH, mescladas com a foto anterior', async () => {
    const d = tmp();
    await coletar({ fonte: fonteFalsa().fonte, pasta: d, data: '2026-11-27', runId: 'run-0', agora: () => new Date('2026-11-27T11:00:00Z') });
    const total = ler('companies.json').length;
    const alterada = { ...ler('companies.json')[0], Razao: 'Nome Atualizado' };
    const { fonte, chamadas } = fonteFalsa({ companies: () => Promise.resolve([alterada]) });
    const r = await coletar({ fonte, pasta: d, data: DATA, runId: 'run-2', agora });
    expect(r.recursos.companies).toEqual({ modo: 'incremental', registros: total });
    expect(chamadas.find((c) => c.recurso === 'companies')?.opcoes).toEqual({ query: { ...EXTRAS, DtLastDH: '2026-11-27' } });
    const empresas = JSON.parse(readFileSync(join(d, DATA, 'companies.json'), 'utf8')) as RawRecord[];
    expect(empresas.filter((e) => e.Razao === 'Nome Atualizado')).toHaveLength(1);
    expect(r.avisos).toEqual([]);
  });

  it('--completo ignora o cursor', async () => {
    const d = tmp();
    await coletar({ fonte: fonteFalsa().fonte, pasta: d, data: DATA, runId: 'a', agora });
    const { fonte, chamadas } = fonteFalsa();
    const r = await coletar({ fonte, pasta: d, data: DATA, runId: 'b', agora, completo: true });
    expect(r.recursos.companies?.modo).toBe('completo');
    expect(chamadas.find((c) => c.recurso === 'companies')?.opcoes).toEqual({ query: EXTRAS });
  });

  it('avisa quando a janela de deliveries (CON-3) foi perdida', async () => {
    const d = tmp();
    writeFileSync(join(d, 'cursor.json'), JSON.stringify({ recursos: { deliveries: '2026-11-20' } }));
    const r = await coletar({ fonte: fonteFalsa().fonte, pasta: d, data: DATA, runId: 'x', agora });
    expect(r.avisos.join(' ')).toContain('CON-3');
  });

  it('falha parcial: grava o resto, status parcial e erro mascarado', async () => {
    const d = tmp();
    const { fonte } = fonteFalsa({ processes: () => Promise.reject(new Error('timeout com senha: abc123')) });
    const r = await coletar({ fonte, pasta: d, data: DATA, runId: 'x', agora });
    expect(r.status).toBe('parcial');
    expect(r.recursos.processes?.erro).toContain('[REDACTED]');
    expect(r.recursos.processes?.erro).not.toContain('abc123');
    expect(existsSync(join(d, DATA, 'requests.json'))).toBe(true);
    expect((await lerCursor(d)).recursos.processes).toBeUndefined();
    expect(renderColeta(r)).toContain('processes: FALHOU');
  });

  it('falha de autenticação interrompe a coleta', async () => {
    const d = tmp();
    const { fonte, chamadas } = fonteFalsa({ users: () => Promise.reject(new AcessoriasHttpError('HTTP 401 em /users.', '/users', 401)) });
    const r = await coletar({ fonte, pasta: d, data: DATA, runId: 'x', agora });
    expect(r.status).toBe('falhou');
    expect(chamadas.map((c) => c.recurso)).toEqual(['users']);
    expect(r.avisos.join(' ')).toContain('ACESSORIAS_API_TOKEN');
    expect(renderColeta(r)).toContain('departments: não coletado');
  });

  it('rejeita data inválida', async () => {
    await expect(coletar({ fonte: fonteFalsa().fonte, pasta: tmp(), data: '28/11/2026', runId: 'x', agora })).rejects.toThrow(RangeError);
  });

  it('usa a foto anterior mais recente que tenha companies.json', async () => {
    const d = tmp();
    await coletar({ fonte: fonteFalsa().fonte, pasta: d, data: '2026-11-26', runId: 'a', agora: () => new Date('2026-11-26T11:00:00Z') });
    mkdirSync(join(d, '2026-11-27'));
    const { fonte } = fonteFalsa({ companies: () => Promise.resolve([]) });
    const r = await coletar({ fonte, pasta: d, data: DATA, runId: 'b', agora });
    expect(r.recursos.companies).toEqual({ modo: 'incremental', registros: ler('companies.json').length });
  });
});

describe('detalhes e paginação instável (Story 2.7)', () => {
  const idsDe = (chamadas: { recurso: string; opcoes: unknown }[], recurso: string) =>
    chamadas.filter((c) => c.recurso === recurso).map((c) => c.opcoes);
  const lerFoto = (d: string, arquivo: string) => JSON.parse(readFileSync(join(d, DATA, arquivo), 'utf8')) as RawRecord[];

  it('busca o detalhe só das solicitações abertas e dos processos em andamento atrasados, e anexa', async () => {
    const d = tmp();
    const semDetalhe = (arquivo: string, campo: string) => () =>
      Promise.resolve(ler(arquivo).map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== campo))));
    const { fonte, chamadas } = fonteFalsa({
      requests: semDetalhe('requests.json', 'SolInteracoes'),
      processes: semDetalhe('processes.json', 'ProcPassos'),
    });
    const r = await coletar({ fonte, pasta: d, data: DATA, runId: 'x', agora });
    const sols = idsDe(chamadas, 'requestDetail');
    expect(sols).toContain('9101');
    expect(sols).not.toContain('9109');
    // 7103 está concluído e 7104 tem previsão futura.
    expect(idsDe(chamadas, 'processDetail')).toEqual(['7101', '7102']);
    expect(r.recursos.requests?.detalhes).toBe(sols.length);
    expect(r.recursos.processes?.detalhes).toBe(2);
    expect(renderColeta(r)).toContain('2 detalhe(s)');
    expect(lerFoto(d, 'requests.json').find((x) => x.SolID === '9101')?.SolInteracoes).toBeDefined();
    expect(lerFoto(d, 'processes.json').find((x) => x.ProcID === '7101')?.ProcPassos).toBeDefined();
  });

  it('falha no detalhe de uma solicitação derruba só o recurso requests', async () => {
    const d = tmp();
    const { fonte } = fonteFalsa({}, { requestDetail: () => Promise.reject(new Error('timeout')) });
    const r = await coletar({ fonte, pasta: d, data: DATA, runId: 'x', agora });
    expect(r.status).toBe('parcial');
    expect(r.recursos.requests?.erro).toContain('timeout');
    expect(existsSync(join(d, DATA, 'requests.json'))).toBe(false);
    expect(existsSync(join(d, DATA, 'processes.json'))).toBe(true);
  });

  it('falha no detalhe de processo vira aviso e mantém o registro', async () => {
    const d = tmp();
    const { fonte } = fonteFalsa({}, { processDetail: () => Promise.reject(new Error('timeout')) });
    const r = await coletar({ fonte, pasta: d, data: DATA, runId: 'x', agora });
    expect(r.status).toBe('ok');
    expect(r.avisos.join(' ')).toContain('2 processo(s) ficaram sem o passo atual');
    expect(lerFoto(d, 'processes.json')).toHaveLength(ler('processes.json').length);
  });

  it('401 no detalhe de processo interrompe a coleta', async () => {
    const { fonte, chamadas } = fonteFalsa({}, { processDetail: () => Promise.reject(new AcessoriasHttpError('HTTP 401', '/processes/1', 401)) });
    const r = await coletar({ fonte, pasta: tmp(), data: DATA, runId: 'x', agora });
    expect(r.status).toBe('falhou');
    expect(chamadas.map((c) => c.recurso)).not.toContain('deliveries');
  });

  it('semPassos não busca detalhe de processo', async () => {
    const { fonte, chamadas } = fonteFalsa();
    const r = await coletar({ fonte, pasta: tmp(), data: DATA, runId: 'x', agora, semPassos: true });
    expect(r.status).toBe('ok');
    expect(idsDe(chamadas, 'processDetail')).toEqual([]);
  });

  describe('listarSemRepetir (AC 8)', () => {
    const p = (...ids: number[]) => ids.map((i) => ({ ProcID: String(i) }));
    const idsDeLista = (l: RawRecord[]) => l.map((r) => r.ProcID).sort();

    /** Fonte que reproduz o defeito: a listagem geral troca itens por repetidos; janelas pequenas não. */
    function fonteComJanelas(geral: RawRecord[], janela: (de: string, ate: string) => RawRecord[]) {
      const consultas: [string, string][] = [];
      const listar = (o?: { query?: Record<string, string | number> }) => {
        if (o?.query === undefined) return Promise.resolve(geral);
        const de = String(o.query.ProcInicioIni);
        const ate = String(o.query.ProcInicioFim);
        consultas.push([de, ate]);
        return Promise.resolve(janela(de, ate));
      };
      return { listar, consultas };
    }

    it('sem repetidos: uma leitura só, sem aviso', async () => {
      const f = fonteComJanelas([...p(1, 2), { semId: true }], () => []);
      const avisos: string[] = [];
      expect(await listarSemRepetir('processes', f.listar, DATA, avisos)).toEqual([...p(1, 2), { semId: true }]);
      expect(f.consultas).toEqual([]);
      expect(avisos).toEqual([]);
    });

    it('com repetidos: divide as janelas até recuperar todos', async () => {
      const dias: Record<string, number> = { '2026-01-10': 1, '2026-11-01': 2, '2026-11-02': 3, '2026-11-03': 4 };
      // Janela com mais de 2 itens também omite um (repetindo o primeiro).
      const f = fonteComJanelas([...p(1, 1, 2, 2), { semId: true }], (de, ate) => {
        const dentro = p(...Object.entries(dias).filter(([d]) => d >= de && d <= ate).map(([, i]) => i));
        const [primeiro] = dentro;
        return dentro.length > 2 && primeiro !== undefined ? [...dentro.slice(0, -1), primeiro] : dentro;
      });
      const avisos: string[] = [];
      const r = await listarSemRepetir('processes', f.listar, DATA, avisos);
      expect(idsDeLista(r.filter((x) => 'ProcID' in x))).toEqual(['1', '2', '3', '4']);
      expect(r).toHaveLength(5);
      expect(avisos).toEqual(['processes: a listagem repete registros; 2 item(ns) omitidos foram recuperados por consultas por data.']);
      expect(f.consultas[0]?.[0]).toBe('2000-01-01');
    });

    it('o que não puder ser recuperado é informado com a quantidade', async () => {
      const f = fonteComJanelas(p(1, 1, 1), () => []);
      const avisos: string[] = [];
      expect(await listarSemRepetir('processes', f.listar, DATA, avisos)).toEqual(p(1));
      expect(f.consultas).toHaveLength(1);
      expect(avisos[0]).toContain('2 de 3 item(ns) não foram recuperados');
    });

    it('janela de um dia que repete não é dividida, e há um teto de consultas', async () => {
      const f = fonteComJanelas(p(...Array.from({ length: 400 }, () => 1)), () => p(1, 1));
      const avisos: string[] = [];
      await listarSemRepetir('processes', f.listar, DATA, avisos);
      expect(f.consultas).toHaveLength(MAX_JANELAS);
      expect(f.consultas.some(([de, ate]) => de === ate)).toBe(true);
      expect(avisos[0]).toContain('399 de 400');
    });

    it('solicitações usam o filtro de data de abertura', async () => {
      const consultas: unknown[] = [];
      const listar = (o?: unknown) => {
        consultas.push(o);
        return Promise.resolve(o === undefined ? [{ SolID: 'a' }, { SolID: 'a' }] : [{ SolID: 'b' }]);
      };
      await listarSemRepetir('requests', listar, DATA, []);
      expect(consultas[1]).toMatchObject({ query: { SolAberturaIni: '2000-01-01' } });
    });
  });
});

describe('configuração (AC 1)', () => {
  it('lê e valida o ambiente sem expor valores', () => {
    expect(configAcessoriasDoAmbiente({ ACESSORIAS_BASE_URL: 'https://api.exemplo.invalid/', ACESSORIAS_API_TOKEN: ' t0k ' })).toEqual({
      baseUrl: 'https://api.exemplo.invalid',
      token: 't0k',
    });
    expect(() => configAcessoriasDoAmbiente({})).toThrow('ACESSORIAS_BASE_URL, ACESSORIAS_API_TOKEN');
    for (const url of ['http://x.invalid', 'nada', 'https://u:p@x.invalid', 'https://x.invalid?a=1']) {
      expect(() => configAcessoriasDoAmbiente({ ACESSORIAS_BASE_URL: url, ACESSORIAS_API_TOKEN: 'segredo-xyz' }), url).toThrow(
        AcessoriasConfigError,
      );
    }
  });
});

describe('CLI coletar → preview (AC 8)', () => {
  const ENV = { ACESSORIAS_BASE_URL: 'https://api.exemplo.invalid', ACESSORIAS_API_TOKEN: 'token-ficticio-coleta-123' };
  const ROTAS: Record<string, string> = {
    '/users/ListAll': 'users.json',
    '/departments/ListAll': 'departments.json',
    '/companies/ListAll': 'companies.json',
    '/requests/ListAll': 'requests.json',
    '/processes/ListAll': 'processes.json',
    '/deliveries/ListAll': 'deliveries.json',
  };

  function fetchApi(status = 200) {
    const urls: string[] = [];
    const fn: FetchCli = (url, init) => {
      urls.push(url);
      expect(init.headers.Authorization).toBe(`Bearer ${ENV.ACESSORIAS_API_TOKEN}`);
      const u = new URL(url);
      const arquivo = ROTAS[u.pathname];
      const pagina = Number(u.searchParams.get('Pagina') ?? '1');
      const detalhe = /^\/(requests|processes)\/(\d+)$/u.exec(u.pathname);
      const corpo =
        detalhe !== null
          ? [detalheDe(`${detalhe[1] ?? ''}.json`, detalhe[1] === 'requests' ? 'SolID' : 'ProcID', detalhe[2] ?? '')]
          : arquivo === undefined || pagina > 1
            ? []
            : ler(arquivo);
      return Promise.resolve({ status, ok: status < 300, text: () => Promise.resolve(JSON.stringify(corpo)) });
    };
    return { fn, urls };
  }

  async function rodar(argv: string[], fetch: FetchCli, env: Record<string, string> = ENV) {
    let stdout = '';
    let stderr = '';
    const codigo = await main(argv, {
      stdout: (t) => (stdout += t),
      stderr: (t) => (stderr += t),
      env,
      fetch,
      agora,
      aleatorio: () => 'teste',
    });
    return { codigo, stdout, stderr };
  }

  it('coleta pela API falsa e o preview sobre a saída decide igual às fixtures', async () => {
    const d = tmp();
    const { fn, urls } = fetchApi();
    const c = await rodar(['coletar', '--saida', d, '--data', DATA], fn);
    expect(c.stderr).toBe('');
    expect(c.codigo).toBe(SAIDA.ok);
    expect(c.stdout).toContain('Status: ok');
    expect(urls.every((u) => u.startsWith('https://api.exemplo.invalid/'))).toBe(true);
    expect(c.stdout + readFileSync(join(d, DATA, 'execucao.json'), 'utf8')).not.toContain(ENV.ACESSORIAS_API_TOKEN);

    // estado.json e cadastro-time.json não vêm da Acessórias: copia os das fixtures para comparar.
    writeFileSync(join(d, DATA, 'cadastro-time.json'), readFileSync(join(FIXTURES, 'cadastro-time.json')));
    writeFileSync(join(d, DATA, 'estado.json'), readFileSync(join(FIXTURES, 'estado.json')));
    const sobreColeta = await rodar(['preview', '--fixtures', join(d, DATA), '--data', DATA, '--formato', 'json'], fn);
    const sobreFixtures = await rodar(['preview', '--fixtures', FIXTURES, '--data', DATA, '--formato', 'json'], fn);
    expect(sobreColeta.codigo).toBe(SAIDA.ok);
    const decisoes = (s: string) => (JSON.parse(s) as { decisoes: unknown; mensagens: { corpo: string }[] }).decisoes;
    expect(decisoes(sobreColeta.stdout)).toEqual(decisoes(sobreFixtures.stdout));
  });

  it('data padrão é hoje em São Paulo; --formato json; argumentos inválidos', async () => {
    const d = tmp();
    const j = await rodar(['coletar', '--saida', d, '--formato', 'json'], fetchApi().fn);
    expect(JSON.parse(j.stdout)).toMatchObject({ formato: 'gerente-virtual.coleta.v1', data: DATA, status: 'ok' });
    for (const argv of [['coletar'], ['coletar', '--saida', d, '--fixtures', 'x'], ['preview', '--fixtures', 'x', '--data', DATA, '--completo']]) {
      expect((await rodar(argv, fetchApi().fn)).codigo, argv.join(' ')).toBe(SAIDA.argumentos);
    }
  });

  it('--sem-passos não consulta detalhe de processo; só vale para coletar', async () => {
    const { fn, urls } = fetchApi();
    const r = await rodar(['coletar', '--saida', tmp(), '--data', DATA, '--sem-passos'], fn);
    expect(r.codigo).toBe(SAIDA.ok);
    const caminhos = urls.map((u) => new URL(u).pathname);
    expect(caminhos.some((c) => /^\/processes\/\d+$/u.test(c))).toBe(false);
    expect(caminhos).toContain('/requests/9101');
    const errado = await rodar(['preview', '--fixtures', 'x', '--data', DATA, '--sem-passos'], fn);
    expect(errado.codigo).toBe(SAIDA.argumentos);
  });

  it('401 → falhou, código 4; sem variáveis → código 4', async () => {
    const r = await rodar(['coletar', '--saida', tmp(), '--data', DATA], fetchApi(401).fn);
    expect(r.codigo).toBe(SAIDA.integracao);
    expect(r.stdout).toContain('Status: falhou');
    const semEnv = await rodar(['coletar', '--saida', tmp(), '--data', DATA], fetchApi().fn, {});
    expect(semEnv.codigo).toBe(SAIDA.integracao);
    expect(semEnv.stderr).toContain('ACESSORIAS_BASE_URL');
  });
});
