import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SAIDA, main } from '#src/cli/index.js';
import { lerFixtures } from '#src/cli/fixtures.js';
import type { Colaborador, Interacao } from '#src/domain/index.js';
import {
  AnthropicConfigError,
  LlmCommentClassifier,
  MODELO_PADRAO,
  PrecomputedCommentClassifier,
  chamadaAnthropicDoAmbiente,
  chaveCache,
  criarChamadaAnthropic,
  promptSistema,
  validarSaida,
  type ChamadaModelo,
  type ClienteParse,
  type PedidoClassificacao,
} from '#src/ia/index.js';
import { mask } from '#src/privacy/index.js';
import { HeuristicCommentClassifier, isElegivel, validarRegras } from '#src/rules/index.js';
import { InMemoryStore } from '#src/store/index.js';
import { SEGREDOS_PLANTADOS, expectSemSegredos } from '../helpers/secret-scan.js';

const RAIZ = join(import.meta.dirname, '..', '..');
const FIXTURES = join(RAIZ, 'tests', 'fixtures', 'preview');
const regras = validarRegras(JSON.parse(readFileSync(join(RAIZ, 'rules', 'regras.v1.json'), 'utf8')));

const colab = (id: string, nome: string): Colaborador => ({
  id,
  acessorias_user_id: id,
  nome,
  email: null,
  whatsapp: null,
  departamento_id: null,
  lider_id: null,
  modo_envio: 'sombra',
});
const COLABS = [colab('201', 'Ana Souza'), colab('202', 'Bruno Lima')];
const int = (id: string, sol: string, texto: string): Interacao => ({
  id,
  solicitacao_id: sol,
  autor_id: '201',
  texto_mascarado: texto,
  criado_em: '2026-11-20T10:00:00-03:00',
});

function chamadaFalsa(respostas: ((p: PedidoClassificacao) => unknown)[] | ((p: PedidoClassificacao) => unknown)) {
  const pedidos: PedidoClassificacao[] = [];
  const fn: ChamadaModelo = async (p) => {
    pedidos.push(p);
    const f = Array.isArray(respostas) ? respostas[pedidos.length - 1] : respostas;
    const saida = f === undefined ? null : await f(p);
    if (saida instanceof Error) throw saida;
    if (saida === 'recusa') return { saida: null, stopReason: 'refusal', tokensEntrada: 10, tokensSaida: 0 };
    return { saida, stopReason: 'end_turn', tokensEntrada: 100, tokensSaida: 20 };
  };
  return { fn, pedidos };
}

const ok = (extra: Record<string, unknown> = {}) => ({
  situacao: 'depende_colega',
  quem_trava_id: '202',
  protocolo: null,
  proxima_data: '2026-12-01',
  evidencias: ['i1'],
  ...extra,
});

describe('validarSaida (AC 1, 5)', () => {
  const lista = [int('i1', 's1', 'aguardando o Bruno'), int('i2', 's1', 'ok')];

  it('aceita saída válida e mantém só os campos que fazem sentido', () => {
    expect(validarSaida(ok(), lista, COLABS)).toEqual({
      situacao_sugerida: 'depende_colega',
      quem_trava_id: '202',
      proxima_data: '2026-12-01',
      evidencias: ['i1'],
    });
    expect(validarSaida(ok({ situacao: 'orgao_publico_protocolo', protocolo: ' 2026/123 ', quem_trava_id: '202' }), lista, COLABS)).toEqual({
      situacao_sugerida: 'orgao_publico_protocolo',
      protocolo: '2026/123',
      proxima_data: '2026-12-01',
      evidencias: ['i1'],
    });
    expect(validarSaida(ok({ situacao: 'nenhuma', evidencias: [], proxima_data: null }), lista, COLABS)).toEqual({
      situacao_sugerida: null,
      evidencias: [],
    });
  });

  it('descarta evidência inexistente, colega desconhecido e data mal formada', () => {
    expect(validarSaida(ok({ evidencias: ['i1', 'x9', 'i1'], quem_trava_id: '999', proxima_data: '01/12' }), lista, COLABS)).toEqual({
      situacao_sugerida: 'depende_colega',
      evidencias: ['i1'],
    });
  });

  it('sem evidência válida, ou fora do schema, devolve null', () => {
    expect(validarSaida(ok({ evidencias: ['x9'] }), lista, COLABS)).toBeNull();
    expect(validarSaida({ situacao: 'parada' }, lista, COLABS)).toBeNull();
    expect(validarSaida(null, lista, COLABS)).toBeNull();
  });
});

describe('LlmCommentClassifier.classificarLote (AC 1 a 6)', () => {
  const interacoes = [int('i1', 's1', 'aguardando o Bruno'), int('i2', 's2', 'cliente não mandou o extrato'), int('i3', 's3', 'x')];

  it('classifica com o modelo, mede tokens e ignora solicitações sem comentário', async () => {
    const c = chamadaFalsa([() => ok(), () => ok({ situacao: 'depende_cliente', quem_trava_id: null, evidencias: ['i2'] }), () => ok({ evidencias: ['i3'] })]);
    const llm = new LlmCommentClassifier({ chamada: c.fn, modelo: 'm', regras, colaboradores: COLABS, paralelismo: 1 });
    const { resultados, metricas } = await llm.classificarLote(['s1', 's2', 's3', 's-sem-comentario'], interacoes);
    expect(resultados.get('s1')).toMatchObject({ situacao_sugerida: 'depende_colega', quem_trava_id: '202', origem: 'llm' });
    expect(resultados.get('s2')).toMatchObject({ situacao_sugerida: 'depende_cliente', origem: 'llm' });
    expect(resultados.has('s-sem-comentario')).toBe(false);
    expect(metricas).toMatchObject({ modelo: 'm', itens: 3, chamadas: 3, acertosCache: 0, fallbacks: 0, tokensEntrada: 300, tokensSaida: 60 });
    expect(c.pedidos[0]?.sistema).toBe(promptSistema(regras));
    expect(JSON.parse(c.pedidos[0]?.usuario ?? '{}')).toMatchObject({ comentarios: [{ id: 'i1', texto: 'aguardando o Bruno' }] });
  });

  it('cache por hash: a segunda execução não chama o modelo; conteúdo novo reclassifica', async () => {
    const store = new InMemoryStore();
    const c = chamadaFalsa(() => ok());
    const criar = () => new LlmCommentClassifier({ chamada: c.fn, modelo: 'm', regras, colaboradores: COLABS, cache: store.kv });
    await criar().classificarLote(['s1'], [interacoes[0] as Interacao]);
    const segunda = await criar().classificarLote(['s1'], [interacoes[0] as Interacao]);
    expect(c.pedidos).toHaveLength(1);
    expect(segunda.metricas).toMatchObject({ chamadas: 0, acertosCache: 1 });
    expect(segunda.resultados.get('s1')?.origem).toBe('cache');
    await criar().classificarLote(['s1'], [interacoes[0] as Interacao, int('i9', 's1', 'novo comentário')]);
    expect(c.pedidos).toHaveLength(2);
    expect(chaveCache('m', [interacoes[0] as Interacao], mask)).not.toBe(chaveCache('outro', [interacoes[0] as Interacao], mask));
  });

  it('fallback para a heurística: erro de API, recusa, saída inválida e evidência inexistente', async () => {
    const lista = ['s1', 's2', 's3', 's4'];
    const ints = lista.map((s, i) => int(`i${i}`, s, 'depende da Ana Souza para seguir'));
    const c = chamadaFalsa([
      () => new Error('429 rate limit com senha: abc123'),
      () => 'recusa',
      () => ({ situacao: 'qualquer' }),
      () => ok({ evidencias: ['nao-existe'] }),
    ]);
    const llm = new LlmCommentClassifier({ chamada: c.fn, modelo: 'm', regras, colaboradores: COLABS, paralelismo: 1 });
    const { resultados, metricas } = await llm.classificarLote(lista, ints);
    expect(metricas.fallbacks).toBe(4);
    const heur = new HeuristicCommentClassifier(regras, COLABS);
    for (const [i, s] of lista.entries()) {
      expect(resultados.get(s)).toMatchObject({ origem: 'heuristica', ...heur.classificar([ints[i] as Interacao]) });
    }
    expect(resultados.get('s1')?.motivo).toContain('[REDACTED]');
    expect(resultados.get('s1')?.motivo).not.toContain('abc123');
    expect(resultados.get('s2')?.motivo).toBe('recusa do modelo');
  });

  it('varredura de segredos: nenhum segredo plantado nas fixtures chega ao modelo (AC 8, NFR-3)', async () => {
    const dados = await lerFixtures(FIXTURES);
    const c = chamadaFalsa(() => ok({ situacao: 'nenhuma', evidencias: [] }));
    const llm = new LlmCommentClassifier({ chamada: c.fn, modelo: 'm', regras, colaboradores: dados.colaboradores });
    await llm.classificarLote(
      dados.solicitacoes.map((s) => s.id),
      dados.interacoes,
    );
    expect(c.pedidos.length).toBeGreaterThan(0);
    expectSemSegredos(c.pedidos.flatMap((p) => [p.sistema, p.usuario]), SEGREDOS_PLANTADOS);
  });
});

describe('PrecomputedCommentClassifier (AC 2)', () => {
  it('usa o resultado pré-calculado, sem o campo origem, e cai na heurística quando não há', () => {
    const heur = new HeuristicCommentClassifier(regras, COLABS);
    const pre = new PrecomputedCommentClassifier(
      new Map([['s1', { situacao_sugerida: 'depende_cliente' as const, evidencias: ['i1'], protocolo: 'p', proxima_data: '2026-12-01', quem_trava_id: '202', origem: 'llm' }]]),
      heur,
    );
    expect(pre.classificar([int('i1', 's1', 'x')])).toEqual({
      situacao_sugerida: 'depende_cliente',
      evidencias: ['i1'],
      protocolo: 'p',
      proxima_data: '2026-12-01',
      quem_trava_id: '202',
    });
    const outra = [int('i2', 's2', 'depende da Ana Souza')];
    expect(pre.classificar(outra)).toEqual(heur.classificar(outra));
    expect(pre.classificar([])).toEqual(heur.classificar([]));
  });
});

describe('adaptador do SDK (AC 1, 7)', () => {
  it('chama beta.messages.parse com saída estruturada, fallback de recusa e esforço baixo', async () => {
    const chamadas: { params: Record<string, unknown>; opcoes: unknown }[] = [];
    const cliente = {
      beta: {
        messages: {
          parse: (params: Record<string, unknown>, opcoes: unknown) => {
            chamadas.push({ params, opcoes });
            return Promise.resolve({
              parsed_output: ok(),
              stop_reason: 'end_turn',
              usage: { input_tokens: 50, cache_read_input_tokens: 30, cache_creation_input_tokens: null, output_tokens: 12 },
            });
          },
        },
      },
    } as unknown as ClienteParse;
    const r = await criarChamadaAnthropic(cliente, { modelo: 'claude-x', timeoutMs: 5000 })({ sistema: 'S', usuario: 'U' });
    expect(r).toEqual({ saida: ok(), stopReason: 'end_turn', tokensEntrada: 80, tokensSaida: 12 });
    const p = chamadas[0]?.params ?? {};
    expect(p).toMatchObject({
      model: 'claude-x',
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      messages: [{ role: 'user', content: 'U' }],
      system: [{ type: 'text', text: 'S', cache_control: { type: 'ephemeral' } }],
    });
    expect((p.output_config as { effort: string; format: unknown }).effort).toBe('low');
    expect((p.output_config as { format: unknown }).format).toBeDefined();
    expect(chamadas[0]?.opcoes).toEqual({ timeout: 5000 });
  });

  it('padrão de modelo e chave só do ambiente', () => {
    expect(MODELO_PADRAO).toBe('claude-opus-5-5');
    expect(() => chamadaAnthropicDoAmbiente({})).toThrow(AnthropicConfigError);
    expect(chamadaAnthropicDoAmbiente({ ANTHROPIC_API_KEY: 'sk-ficticia' }).modelo).toBe('claude-opus-5-5');
    expect(chamadaAnthropicDoAmbiente({ ANTHROPIC_API_KEY: 'sk-ficticia', ANTHROPIC_MODEL: 'claude-sonnet-5-5' }).modelo).toBe('claude-sonnet-5-5');
  });
});

describe('preview --classificador (AC 7, 9)', () => {
  async function rodar(argv: string[], extra: Partial<Parameters<typeof main>[1]> = {}) {
    let stdout = '';
    let stderr = '';
    const codigo = await main(argv, {
      stdout: (t) => (stdout += t),
      stderr: (t) => (stderr += t),
      agora: () => new Date('2026-11-28T11:00:00Z'),
      aleatorio: () => 't',
      env: {},
      ...extra,
    });
    return { codigo, stdout, stderr };
  }
  const base = ['preview', '--fixtures', FIXTURES, '--data', '2026-11-28'];

  it('llm com chamada injetada: usa o resultado do modelo e mostra as métricas', async () => {
    const c = chamadaFalsa(() => ({ situacao: 'nenhuma', quem_trava_id: null, protocolo: null, proxima_data: null, evidencias: [] }));
    const r = await rodar([...base, '--classificador', 'llm', '--formato', 'json'], { chamadaModelo: c.fn });
    expect(r.codigo).toBe(SAIDA.ok);
    const json = JSON.parse(r.stdout) as { classificacao: Record<string, unknown> };
    expect(json.classificacao).toMatchObject({ tipo: 'llm', modelo: 'injetado', fallbacks: 0 });
    expect(Number(json.classificacao.chamadas)).toBe(c.pedidos.length);
    const texto = await rodar([...base, '--classificador', 'llm'], { chamadaModelo: c.fn });
    expect(texto.stdout).toMatch(/^Classificação: tipo=llm, modelo=injetado/m);
  });

  it('CUSTO-001: só solicitações elegíveis (atrasadas ou sem prazo, não encerradas) vão ao modelo', async () => {
    // Nas fixtures as não elegíveis não têm comentário: a cópia dá um comentário a uma solicitação encerrada.
    const pasta = mkdtempSync(join(tmpdir(), 'gv-custo-'));
    cpSync(FIXTURES, pasta, { recursive: true });
    const requests = JSON.parse(readFileSync(join(pasta, 'requests.json'), 'utf8')) as Record<string, unknown>[];
    const encerrada = requests.find((r) => r.SolStatus === 'Concluída');
    if (encerrada === undefined) throw new Error('fixture sem solicitação concluída');
    encerrada.SolInteracoes = [{ IntID: 777, IntAutorID: 201, IntTexto: 'Concluído e arquivado.', IntData: '27/11/2026 09:00' }];
    writeFileSync(join(pasta, 'requests.json'), JSON.stringify(requests));
    const base = ['preview', '--fixtures', pasta, '--data', '2026-11-28'];
    const dados = await lerFixtures(pasta);
    const comComentario = new Set(dados.interacoes.map((i) => i.solicitacao_id));
    const elegiveis = dados.solicitacoes.filter((s) => comComentario.has(s.id) && isElegivel(s, '2026-11-28', regras.status_encerrados.solicitacao));
    const naoElegiveis = dados.solicitacoes.filter((s) => comComentario.has(s.id) && !elegiveis.includes(s));
    expect(naoElegiveis.length).toBeGreaterThan(0);
    const c = chamadaFalsa(() => ({ situacao: 'nenhuma', quem_trava_id: null, protocolo: null, proxima_data: null, evidencias: [] }));
    const r = await rodar([...base, '--classificador', 'llm', '--formato', 'json'], { chamadaModelo: c.fn });
    expect((JSON.parse(r.stdout) as { classificacao: { itens: number } }).classificacao.itens).toBe(elegiveis.length);
    expect(c.pedidos).toHaveLength(elegiveis.length);
    const enviados = new Set(c.pedidos.flatMap((p) => (JSON.parse(p.usuario) as { comentarios: { id: string }[] }).comentarios.map((x) => x.id)));
    for (const s of naoElegiveis) {
      for (const i of dados.interacoes.filter((x) => x.solicitacao_id === s.id)) expect(enviados.has(i.id), `${s.id}/${i.id}`).toBe(false);
    }
  });

  it('llm sem ANTHROPIC_API_KEY: avisa e segue com a heurística', async () => {
    const r = await rodar([...base, '--classificador', 'llm']);
    expect(r.codigo).toBe(SAIDA.ok);
    expect(r.stderr).toContain('ANTHROPIC_API_KEY ausente');
    expect(r.stdout).not.toContain('Classificação:');
    expect(r.stdout).toBe((await rodar(base)).stdout);
  });

  it('valor inválido e uso em coletar são argumentos inválidos', async () => {
    expect((await rodar([...base, '--classificador', 'gpt'])).codigo).toBe(SAIDA.argumentos);
    expect((await rodar(['coletar', '--saida', 'x', '--classificador', 'llm'])).codigo).toBe(SAIDA.argumentos);
  });
});
