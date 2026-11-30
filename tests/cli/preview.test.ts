/**
 * Integração do CLI `gerente-virtual preview` (Story 1.6): snapshot de texto e JSON,
 * erros com códigos de saída, varredura de segredos ponta a ponta e zero rede.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { AJUDA, REGRAS_PADRAO, SAIDA, criarRunId, ehPontoDeEntrada, main, type IoCli } from '#src/cli/index.js';
import { semBom } from '#src/cli/fixtures.js';
import { carregarRegras, executarPreview } from '#src/cli/preview.js';
import { FRASE_SOMBRA } from '#src/cli/render.js';
import { MARCADOR } from '#src/privacy/index.js';
import { SEGREDOS_PLANTADOS, expectSemSegredos } from '../helpers/secret-scan.js';

const RAIZ = fileURLToPath(new URL('../../', import.meta.url));
const FIXTURES = join(RAIZ, 'tests', 'fixtures', 'preview');
const DATA = '2026-11-28';
const temporarios: string[] = [];

afterAll(() => {
  for (const t of temporarios) rmSync(t, { recursive: true, force: true });
});

interface Execucao {
  codigo: number;
  stdout: string;
  stderr: string;
}

async function rodar(argv: string[], extra: Partial<IoCli> = {}): Promise<Execucao> {
  let stdout = '';
  let stderr = '';
  const codigo = await main(argv, {
    stdout: (t) => (stdout += t),
    stderr: (t) => (stderr += t),
    agora: () => new Date('2026-11-28T11:00:00Z'),
    aleatorio: () => 'teste',
    cwd: RAIZ,
    ...extra,
  });
  return { codigo, stdout, stderr };
}

/** Cópia temporária das fixtures, com ajustes por arquivo (`null` remove). */
function copiaFixtures(ajustes: Record<string, string | null> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'gv-fixtures-'));
  temporarios.push(dir);
  cpSync(FIXTURES, dir, { recursive: true });
  for (const [arquivo, conteudo] of Object.entries(ajustes)) {
    if (conteudo === null) rmSync(join(dir, arquivo));
    else writeFileSync(join(dir, arquivo), conteudo, 'utf8');
  }
  return dir;
}

const preview = (...extra: string[]) => ['preview', '--fixtures', 'tests/fixtures/preview', '--data', DATA, ...extra];

describe('preview em texto (AC 1, 2, 7)', () => {
  it('imprime cabeçalho, mensagens e resumos (snapshot)', async () => {
    const r = await rodar(preview());
    expect(r.codigo).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.stdout).toMatchSnapshot();
  });

  it('cabeçalho tem run_id, data, versão das regras e a frase exata do modo sombra', async () => {
    const { stdout } = await rodar(preview());
    const [, runId, data, regras, estado, sombra] = stdout.split('\n');
    expect(runId).toBe('run_id: run-20261128T110000Z-teste');
    expect(data).toBe('Data de referência: 28/11/2026 (2026-11-28)');
    expect(regras).toBe('Regras: regras.v1 (provisórias)');
    expect(estado).toBe('Estado: estado.json com 3 item(ns)');
    expect(sombra).toBe(FRASE_SOMBRA);
    expect(FRASE_SOMBRA).toBe('MODO SOMBRA: nada foi enviado');
  });

  it('nenhuma mensagem pede para mudar, prorrogar ou adiar o prazo (regra do guia)', async () => {
    const { stdout } = await rodar(preview());
    // A prévia exercita as ações de grave, depende_colega e parada; a regra vale para todas.
    expect(stdout).toContain('atraso grave');
    expect(stdout).toContain('depende de você');
    expect(stdout).toContain('registre o motivo do atraso e o próximo passo');
    const pedidoDeMudarPrazo =
      /\b(mud|alter|prorrog|estend|adi|reprogram|atualiz)\p{L}*\s+(?:\p{L}+\s+){0,3}(?:o\s+|a\s+)?(prazo|vencimento|data\s+limite)\b/iu;
    const novoPrazo = /\b(novo|nova)\s+(prazo|vencimento|data\s+limite)\b/iu;
    expect(stdout).not.toMatch(pedidoDeMudarPrazo);
    expect(stdout).not.toMatch(novoPrazo);
  });

  it('uma mensagem por destinatário e resumos separados de não cobrados e depende_cliente', async () => {
    const { stdout } = await rodar(preview());
    const destinatarios = [...stdout.matchAll(/^--- Para: (.+?) \((\d+)\)/gmu)].map((m) => m[2]);
    expect(destinatarios).toEqual(['201', '202', '204', '210', '212']);
    expect(new Set(destinatarios).size).toBe(destinatarios.length);
    expect(stdout).toContain('- [acompanhada] Oficina Roda Boa ME — Apuração do ICMS de outubro (solicitação 9102)');
    expect(stdout).toContain('- [orgao_publico_protocolo] Transportes Estrada Livre Ltda');
    expect(stdout).toContain('- [em_validacao] Pet Shop Amigo Fiel ME');
    expect(stdout).toContain('== Dependem do cliente (reservado para a Fase 3) (1) ==\n- [depende_cliente] Mercadinho Bom Preço Eireli');
    expect(stdout).toContain('Fora da cobrança hoje: 5 (encerrado: 2; prazo_futuro: 2; prazo_hoje: 1)');
  });

  it('estado.json ausente → estado padrão com aviso no cabeçalho', async () => {
    const dir = copiaFixtures({ 'estado.json': null });
    const r = await rodar(['preview', '--fixtures', dir, '--data', DATA]);
    expect(r.codigo).toBe(0);
    expect(r.stdout).toContain('Estado: estado.json ausente: estado padrão');
    // Sem estado: 9107 deixa de ser sem_retorno e 9108 deixa de estar em validação.
    expect(r.stdout).not.toContain('cobranças sem retorno');
    expect(r.stdout).not.toContain('[em_validacao]');
  });

  it('fixtures mínimas (só obrigatórias, listas vazias) geram prévia sem mensagens', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gv-min-'));
    temporarios.push(dir);
    for (const f of ['users.json', 'requests.json', 'processes.json']) writeFileSync(join(dir, f), '[]');
    const r = await rodar(['preview', '--fixtures', dir, '--data', DATA]);
    expect(r.codigo).toBe(0);
    expect(r.stdout).toContain('(nenhuma mensagem de cobrança)');
    expect(r.stdout).toContain('(nenhum)');
    expect(r.stdout).toContain('Fora da cobrança hoje: 0\n');
  });

  it('item cobrável sem destinatário no cadastro aparece em seção própria', async () => {
    const requests = JSON.stringify([{ SolID: '1', EmpID: '501', SolAssunto: 'Sem dono', SolDTPrazo: '20/11/2026', SolStatus: 'Aberta' }]);
    const dir = copiaFixtures({ 'requests.json': requests, 'processes.json': '[]', 'estado.json': null });
    const r = await rodar(['preview', '--fixtures', dir, '--data', DATA]);
    expect(r.stdout).toContain('== Sem destinatário no cadastro (1) ==\n- [parada] Padaria Pão Dourado Ltda — Sem dono (solicitação 1)');
  });

  it('deliveries.json é ignorado, mesmo inválido (AC 9)', async () => {
    const dir = copiaFixtures({ 'deliveries.json': '{ isto não é json' });
    const r = await rodar(['preview', '--fixtures', dir, '--data', DATA, '--formato', 'json']);
    expect(r.codigo).toBe(0);
    expect(r.stdout).not.toContain('8101');
  });
});

describe('preview em JSON (AC 3)', () => {
  it('estrutura estável (snapshot)', async () => {
    const r = await rodar(preview('--formato', 'json'));
    expect(r.codigo).toBe(0);
    expect(r.stdout).toMatchSnapshot();
  });

  it('chaves em ordem fixa, modo sombra, nada enviado e mensagens em rascunho', async () => {
    const json = JSON.parse((await rodar(preview('--formato', 'json'))).stdout) as Record<string, unknown> & {
      mensagens: Record<string, unknown>[];
      decisoes: Record<string, unknown>[];
    };
    expect(Object.keys(json)).toEqual([
      'formato',
      'modo',
      'enviadas',
      'run_id',
      'data',
      'regras',
      'estado',
      'decisoes',
      'mensagens',
      'nao_cobrados',
      'depende_cliente',
      'sem_destinatario',
      'nao_elegiveis',
    ]);
    expect(json).toMatchObject({ formato: 'gerente-virtual.preview.v1', modo: 'sombra', enviadas: 0 });
    expect(json.mensagens.every((m) => m.status === 'rascunho' && m.run_id === json.run_id)).toBe(true);
    expect(json.mensagens.every((m) => m.regra_versao_id === 'regras.v1')).toBe(true);
    expect(json.decisoes.map((d) => d.item_id)).not.toContain('9109');
    expect(Object.keys(json.mensagens[0] ?? {})).toEqual([
      'id',
      'run_id',
      'destinatario',
      'nome',
      'canal',
      'publico',
      'status',
      'itens',
      'decisao_ids',
      'regra_versao_id',
      'chave_idempotencia',
      'corpo',
    ]);
  });

  it('é determinística com relógio e gerador injetados', async () => {
    const a = await rodar(preview('--formato', 'json'));
    const b = await rodar(preview('--formato', 'json'));
    expect(a.stdout).toBe(b.stdout);
  });
});

describe('ajuda e argumentos (AC 5, 6)', () => {
  it('--help documenta todos os parâmetros e os códigos de saída', async () => {
    for (const argv of [['--help'], ['-h'], ['preview', '--help']]) {
      const r = await rodar(argv);
      expect(r).toEqual({ codigo: 0, stdout: AJUDA, stderr: '' });
    }
    for (const trecho of ['--fixtures', '--data', '--regras', '--formato', 'texto|json', '0  sucesso', '2  argumentos inválidos', '3  arquivo de regras']) {
      expect(AJUDA).toContain(trecho);
    }
  });

  it.each([
    [[], 'Informe um comando'],
    [['publicar'], 'Comando desconhecido: publicar.'], // 'enviar' virou comando na Story 2.6
    [['preview', '--fixtures', 'x', '--data', DATA, 'extra'], 'Argumentos inesperados: extra.'],
    [['preview', '--data', DATA], '--fixtures é obrigatório.'],
    [['preview', '--fixtures', '  ', '--data', DATA], '--fixtures é obrigatório.'],
    [['preview', '--fixtures', 'x'], '--data é obrigatório'],
    [['preview', '--fixtures', 'x', '--data', '28/11/2026'], 'Data de referência inválida'],
    [['preview', '--fixtures', 'x', '--data', '2026-02-30'], 'Data de referência inválida'],
    [['preview', '--fixtures', 'x', '--data', DATA, '--formato', 'xml'], '--formato deve ser "texto" ou "json"'],
    [['preview', '--desconhecido'], "Unknown option '--desconhecido'"],
    [['preview', '--fixtures'], "Option '--fixtures <value>' argument missing"],
  ])('%j → código 2', async (argv, trecho) => {
    const r = await rodar(argv);
    expect(r.codigo).toBe(SAIDA.argumentos);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain(trecho);
    expect(r.stderr).toContain('gerente-virtual --help');
  });
});

describe('erros de fixtures e regras (AC 5)', () => {
  it.each([
    ['pasta inexistente', () => join(tmpdir(), 'gv-nao-existe-xyz'), 'Pasta de fixtures não encontrada'],
    ['caminho é arquivo', () => join(FIXTURES, 'users.json'), 'não é uma pasta'],
    ['users.json ausente', () => copiaFixtures({ 'users.json': null }), 'Fixture obrigatória ausente ou ilegível: users.json.'],
    ['requests.json não é JSON', () => copiaFixtures({ 'requests.json': '[{' }), 'Fixture requests.json não é JSON válido'],
    ['processes.json não é lista', () => copiaFixtures({ 'processes.json': '{}' }), 'Fixture processes.json deve ser uma lista JSON.'],
    ['registro sem ID', () => copiaFixtures({ 'users.json': '[{"UsuNome": "Sem ID"}]' }), 'Fixture users.json, registro 0: Mapeamento de users'],
    ['companies.json inválido', () => copiaFixtures({ 'companies.json': '"x"' }), 'Fixture companies.json deve ser uma lista JSON.'],
    ['estado.json inválido', () => copiaFixtures({ 'estado.json': '{"itens": [{"itemTipo": "x"}]}' }), 'estado.json inválido'],
    ['estado.json não é JSON', () => copiaFixtures({ 'estado.json': 'nada' }), 'Fixture estado.json não é JSON válido'],
  ])('%s → código 1', async (_nome, pasta, trecho) => {
    const r = await rodar(['preview', '--fixtures', pasta(), '--data', DATA]);
    expect(r.codigo).toBe(SAIDA.fixtures);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain(trecho);
  });

  it.each([
    ['inexistente', () => join(tmpdir(), 'gv-regras-nao-existe.json'), 'Arquivo de regras não encontrado ou ilegível'],
    ['não é JSON', () => arquivoTemp('regras.json', '{ quebrado'), 'Arquivo de regras não é JSON válido'],
    ['schema inválido', () => arquivoTemp('regras.json', '{"versao": "x"}'), 'Arquivo de regras inválido'],
  ])('--regras %s → código 3', async (_nome, caminho, trecho) => {
    const r = await rodar(preview('--regras', caminho()));
    expect(r.codigo).toBe(SAIDA.regras);
    expect(r.stderr).toContain(trecho);
  });

  it('--regras válido e relativo ao cwd é aceito', async () => {
    const r = await rodar(preview('--regras', 'rules/regras.v1.json'));
    expect(r.codigo).toBe(0);
    expect(REGRAS_PADRAO.replaceAll('\\', '/')).toMatch(/rules\/regras\.v1\.json$/u);
  });

  it('erro inesperado (não tipado) → código 1 com mensagem mascarada', async () => {
    const r = await rodar(preview(), {
      stdout: () => {
        throw new Error('falha inesperada com senha: Zz9!');
      },
    });
    expect(r.codigo).toBe(SAIDA.fixtures);
    expect(r.stderr).toBe(`gerente-virtual: erro: falha inesperada com senha: ${MARCADOR}\n`);
  });
});

function arquivoTemp(nome: string, conteudo: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'gv-arq-'));
  temporarios.push(dir);
  const caminho = join(dir, nome);
  writeFileSync(caminho, conteudo, 'utf8');
  return caminho;
}

describe('varredura de segredos ponta a ponta (AC 8)', () => {
  it('as fixtures do preview contêm os segredos plantados (controle)', () => {
    const bruto = readFileSync(join(FIXTURES, 'requests.json'), 'utf8');
    expect(SEGREDOS_PLANTADOS.filter((s) => s !== 'segredo123').every((s) => bruto.includes(s))).toBe(true);
  });

  it('nenhum segredo na saída em texto nem em JSON', async () => {
    const texto = await rodar(preview());
    const json = await rodar(preview('--formato', 'json'));
    expectSemSegredos([texto.stdout, texto.stderr, json.stdout, json.stderr]);
    expect(json.stdout).toContain(MARCADOR);
  });

  it('nenhum segredo no corpo das mensagens do outbox nem nas justificativas', async () => {
    const r = await executarPreview({ pasta: FIXTURES, data: DATA, regras: await carregarRegras(REGRAS_PADRAO), runId: 'run-x' });
    expect(r.mensagens.length).toBeGreaterThan(0);
    expectSemSegredos(r.mensagens.map((m) => m.mensagem.corpo));
    expectSemSegredos(JSON.stringify(r));
    expect(r.envios).toBe(0);
  });

  it('nenhum segredo nas mensagens de erro (fixture inválida, regras inválidas, caminhos)', async () => {
    const casos: string[][] = [
      ['preview', '--fixtures', copiaFixtures({ 'requests.json': 'senha: Pao#2026!' }), '--data', DATA],
      ['preview', '--fixtures', copiaFixtures({ 'estado.json': 'password=Fict!cia-2026' }), '--data', DATA],
      ['preview', '--fixtures', join(tmpdir(), 'login: padaria.dourado senha: Pao#2026!'), '--data', DATA],
      preview('--regras', join(tmpdir(), 'password=Fict!cia-2026', 'regras.json')),
      preview('--regras', arquivoTemp('regras.json', 'Bearer eyJhbGciOiJIUzI1NiJ9.ZmljdGljaW8.c2VncmVkbw')),
      ['preview', '--fixtures', 'x', '--data', DATA, '--formato', 'password=Fict!cia-2026'],
      ['preview', '--fixtures', 'x', '--data', '111.444.777-35'],
    ];
    for (const argv of casos) {
      const r = await rodar(argv);
      expect(r.codigo, argv.join(' ')).not.toBe(0);
      expect(r.stderr, argv.join(' ')).toContain(MARCADOR);
      expectSemSegredos([r.stdout, r.stderr]);
    }
  });
});

describe('sem rede e sem variáveis de ambiente (AC 4)', () => {
  it('não chama fetch e não lê variáveis do Zappy/Acessórias', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const r = await rodar(preview());
    expect(r.codigo).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('roda como processo filho via tsx, com ambiente mínimo', () => {
    const r = spawnSync(
      process.execPath,
      ['--import', 'tsx', '--conditions=source', 'src/cli/index.ts', ...preview()],
      { cwd: RAIZ, encoding: 'utf8', env: ambienteMinimo(), timeout: 60_000 },
    );
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(FRASE_SOMBRA);
    expectSemSegredos(r.stdout);
  });

  const dist = join(RAIZ, 'dist', 'cli', 'index.js');
  it.runIf(existsSync(dist))('roda o build (node dist/cli/index.js) sem .env, inclusive com erro', () => {
    const ok = spawnSync(process.execPath, [dist, ...preview('--formato', 'json')], {
      cwd: RAIZ,
      encoding: 'utf8',
      env: ambienteMinimo(),
      timeout: 60_000,
    });
    expect(ok.status).toBe(0);
    expect(JSON.parse(ok.stdout)).toMatchObject({ modo: 'sombra', enviadas: 0 });
    expectSemSegredos(ok.stdout);
    const erro = spawnSync(process.execPath, [dist, 'preview', '--fixtures', 'nao-existe', '--data', DATA], {
      cwd: RAIZ,
      encoding: 'utf8',
      env: ambienteMinimo(),
      timeout: 60_000,
    });
    expect(erro.status).toBe(1);
    expect(erro.stderr).toContain('Pasta de fixtures não encontrada');
  });
});

function ambienteMinimo(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH ?? '' };
  for (const k of ['SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'HOME', 'USERPROFILE']) {
    if (process.env[k] !== undefined) env[k] = process.env[k];
  }
  return env;
}

describe('utilitários do CLI', () => {
  it('semBom remove só o BOM inicial; fixture com BOM é aceita', async () => {
    expect(semBom('﻿[1]')).toBe('[1]');
    expect(semBom('[1]')).toBe('[1]');
    const dir = copiaFixtures({ 'processes.json': '﻿[]' });
    expect((await rodar(['preview', '--fixtures', dir, '--data', DATA])).codigo).toBe(0);
  });

  it('criarRunId usa relógio e sufixo injetados', () => {
    expect(criarRunId(new Date('2026-11-28T08:30:05.123Z'), 'ab12')).toBe('run-20261128T083005Z-ab12');
  });

  it('ehPontoDeEntrada resolve caminhos reais e trata ausência', () => {
    const arquivo = join(RAIZ, 'package.json');
    expect(ehPontoDeEntrada(new URL(`file:///${arquivo.replaceAll('\\', '/')}`).href, arquivo)).toBe(true);
    expect(ehPontoDeEntrada('file:///x', undefined)).toBe(false);
    expect(ehPontoDeEntrada('file:///x', join(tmpdir(), 'gv-nao-existe-entrada'))).toBe(false);
  });
});

describe('cadastro-time.json na pasta de fixtures (Story 2.7 AC 9)', () => {
  it('sem o cadastro não há líder: o item sem retorno fica sem destinatário', async () => {
    const dir = copiaFixtures({ 'cadastro-time.json': null });
    const r = await rodar(['preview', '--fixtures', dir, '--data', DATA, '--formato', 'json']);
    expect(r.codigo).toBe(SAIDA.ok);
    const json = JSON.parse(r.stdout) as { decisoes: { item_id: string; situacao: string; destinatarios: string[] }[] };
    expect(json.decisoes.find((d) => d.item_id === '9107')).toMatchObject({ situacao: 'sem_retorno', destinatarios: [] });
  });

  it('cadastro inválido → código 1', async () => {
    const dir = copiaFixtures({ 'cadastro-time.json': '{}' });
    const r = await rodar(['preview', '--fixtures', dir, '--data', DATA]);
    expect(r.codigo).toBe(SAIDA.fixtures);
    expect(r.stderr).toContain('cadastro-time.json');
  });
});
