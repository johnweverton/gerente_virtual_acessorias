import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { SAIDA, main } from '#src/cli/index.js';
import type { Colaborador, Mensagem } from '#src/domain/index.js';
import { MensagemNaoEncontradaError } from '#src/messaging/index.js';
import {
  CadastroTimeError,
  FileStore,
  InMemoryStore,
  StoreError,
  aplicarCadastro,
  aplicarEnvio,
  comTrava,
  itemDaDecisao,
  lerCadastroTime,
  normalizarWhatsappBr,
  validarCadastroTime,
  type Store,
} from '#src/store/index.js';

const temporarios: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'gv-store-'));
  temporarios.push(d);
  return d;
};
afterAll(() => {
  for (const d of temporarios) rmSync(d, { recursive: true, force: true });
});

function msg(extra: Partial<Mensagem> = {}): Mensagem {
  return {
    id: 'm1',
    run_id: 'run-1',
    canal: 'zappy',
    destinatario: '201',
    publico: 'interno',
    corpo: 'Olá',
    template: null,
    status: 'rascunho',
    enviada_em: null,
    externa_id: null,
    decisao_ids: ['run-1:solicitacao:9101', 'run-1:processo:70'],
    regra_versao_id: 'regras.v1',
    chave_idempotencia: 'k1',
    ...extra,
  };
}

const FABRICAS: [string, () => Promise<Store>][] = [
  ['InMemoryStore', () => Promise.resolve(new InMemoryStore())],
  ['FileStore', () => FileStore.abrir(join(tmp(), '.dados'))],
];

describe.each(FABRICAS)('contrato do Store: %s (AC 1, 3, 6, 7)', (_nome, criar) => {
  it('estado: salvar substitui, obter e listar', async () => {
    const s = await criar();
    expect(await s.estado.obter('solicitacao', '1')).toBeUndefined();
    const e = { itemTipo: 'solicitacao' as const, itemId: '1', vezesCobrado: 1, ultimaCobrancaEm: '2026-11-27', discordanciaAberta: false };
    await s.estado.salvar(e);
    await s.estado.salvar({ ...e, vezesCobrado: 2 });
    expect(await s.estado.obter('solicitacao', '1')).toEqual({ ...e, vezesCobrado: 2 });
    expect(await s.estado.listar()).toHaveLength(1);
    expect(await s.estado.obter('processo', '1')).toBeUndefined();
  });

  it('outbox: idempotente por chave, conflito de ID, salvar exige existência e chave fixa', async () => {
    const s = await criar();
    expect((await s.outbox.registrar(msg())).criada).toBe(true);
    const de_novo = await s.outbox.registrar(msg({ id: 'outro' }));
    expect(de_novo).toEqual({ mensagem: msg(), criada: false });
    await expect(s.outbox.registrar(msg({ chave_idempotencia: 'k2' }))).rejects.toThrow('outra chave');
    await s.outbox.salvar(msg({ status: 'aprovada' }));
    expect((await s.outbox.obter('m1'))?.status).toBe('aprovada');
    expect((await s.outbox.porChave('k1'))?.id).toBe('m1');
    expect(await s.outbox.porChave('x')).toBeUndefined();
    await expect(s.outbox.salvar(msg({ id: 'nao' }))).rejects.toThrow(MensagemNaoEncontradaError);
    await expect(s.outbox.salvar(msg({ chave_idempotencia: 'k9' }))).rejects.toThrow('não pode mudar');
    expect(await s.outbox.listar()).toHaveLength(1);
  });

  it('execuções, auditoria mascarada e chave-valor', async () => {
    const s = await criar();
    const ex = { run_id: 'r', comando: 'cobrar', inicio: 'a', fim: 'b', status: 'ok' as const, detalhes: { n: 1 } };
    await s.execucoes.registrar(ex);
    expect(await s.execucoes.listar()).toEqual([ex]);
    await s.auditoria.registrar({ em: 't', quem: 'gestor', acao: 'editar', mensagemId: 'm1', detalhe: 'nova senha: abc123' });
    await s.auditoria.registrar({ em: 't', quem: 'gestor', acao: 'aprovar' });
    const aud = await s.auditoria.listar();
    expect(aud[0]?.detalhe).toBe('nova senha: [REDACTED]');
    expect(JSON.stringify(aud)).not.toContain('abc123');
    expect(await s.kv.obter('x')).toBeUndefined();
    await s.kv.salvar('x', { a: [1] });
    expect(await s.kv.obter('x')).toEqual({ a: [1] });
  });

  it('aplicarEnvio soma uma cobrança por item, uma única vez por mensagem (AC 4)', async () => {
    const s = await criar();
    await s.estado.salvar({ itemTipo: 'solicitacao', itemId: '9101', vezesCobrado: 2, ultimaCobrancaEm: '2026-11-20', discordanciaAberta: true });
    expect(await aplicarEnvio(s, msg({ decisao_ids: [...msg().decisao_ids, 'run-1:solicitacao:9101', 'invalida'] }), '2026-11-28')).toBe(2);
    expect(await aplicarEnvio(s, msg(), '2026-11-28')).toBe(0);
    expect(await s.estado.obter('solicitacao', '9101')).toEqual({
      itemTipo: 'solicitacao',
      itemId: '9101',
      vezesCobrado: 3,
      ultimaCobrancaEm: '2026-11-28',
      discordanciaAberta: true,
    });
    expect(await s.estado.obter('processo', '70')).toMatchObject({ vezesCobrado: 1, ultimaCobrancaEm: '2026-11-28' });
  });
});

describe('aplicarEnvio com vários destinatários (Story 2.10)', () => {
  it('a mesma rodada conta uma cobrança por item; o retorno do meio-dia conta outra', async () => {
    const s = new InMemoryStore();
    const decisao_ids = ['run-1:solicitacao:9101'];
    expect(await aplicarEnvio(s, msg({ id: 'm1', decisao_ids }), '2026-11-28')).toBe(1);
    expect(await aplicarEnvio(s, msg({ id: 'm2', destinatario: '202', decisao_ids }), '2026-11-28')).toBe(0);
    expect(await s.estado.obter('solicitacao', '9101')).toMatchObject({ vezesCobrado: 1 });
    expect(await aplicarEnvio(s, msg({ id: 'm3', template: 'retorno', decisao_ids }), '2026-11-28')).toBe(1);
    expect(await aplicarEnvio(s, msg({ id: 'm4', destinatario: '202', template: 'retorno', decisao_ids }), '2026-11-28')).toBe(0);
    expect(await s.estado.obter('solicitacao', '9101')).toMatchObject({ vezesCobrado: 2 });
    // QA-07: nova execução no mesmo dia não conta de novo; no dia seguinte, sim.
    expect(await aplicarEnvio(s, msg({ id: 'm5', decisao_ids: ['run-2:solicitacao:9101'] }), '2026-11-28')).toBe(0);
    expect(await aplicarEnvio(s, msg({ id: 'm6', decisao_ids: ['run-3:solicitacao:9101'] }), '2026-11-29')).toBe(1);
  });
});

describe('itemDaDecisao', () => {
  it.each([
    ['run-x:solicitacao:9101', { itemTipo: 'solicitacao', itemId: '9101' }],
    ['run-x:processo:a:b', { itemTipo: 'processo', itemId: 'a:b' }],
    ['run-x:entrega:1', null],
    ['run-x:solicitacao:', null],
    ['sem-separador', null],
  ])('%s', (id, esperado) => {
    expect(itemDaDecisao(id)).toEqual(esperado);
  });
});

describe('FileStore: persistência, atomicidade e corrupção (AC 2, 3)', () => {
  it('outra instância na mesma pasta enxerga os dados (idempotência entre processos)', async () => {
    const pasta = join(tmp(), '.dados');
    const a = await FileStore.abrir(pasta);
    await a.outbox.registrar(msg());
    const b = await FileStore.abrir(pasta);
    expect((await b.outbox.registrar(msg({ id: 'm2' }))).criada).toBe(false);
    expect(await b.outbox.listar()).toHaveLength(1);
  });

  it('grava backup da versão anterior e não deixa temporários', async () => {
    const pasta = join(tmp(), '.dados');
    const s = await FileStore.abrir(pasta);
    await s.kv.salvar('a', 1);
    await s.kv.salvar('a', 2);
    expect(JSON.parse(readFileSync(join(pasta, 'kv.json.bak'), 'utf8'))).toEqual({ a: 1 });
    expect(JSON.parse(readFileSync(join(pasta, 'kv.json'), 'utf8'))).toEqual({ a: 2 });
    expect(readFileSync(join(pasta, 'kv.json'), 'utf8')).not.toContain('tmp');
  });

  it('operações concorrentes no mesmo processo não se perdem', async () => {
    const s = await FileStore.abrir(join(tmp(), '.dados'));
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        s.estado.salvar({ itemTipo: 'solicitacao', itemId: String(i), vezesCobrado: i, ultimaCobrancaEm: null, discordanciaAberta: false }),
      ),
    );
    expect(await s.estado.listar()).toHaveLength(20);
  });

  it('arquivo corrompido é erro claro (nunca é sobrescrito em silêncio)', async () => {
    const pasta = join(tmp(), '.dados');
    mkdirSync(pasta, { recursive: true });
    writeFileSync(join(pasta, 'outbox.json'), '{quebrado');
    const s = await FileStore.abrir(pasta);
    await expect(s.outbox.listar()).rejects.toThrow(StoreError);
    await expect(s.outbox.registrar(msg())).rejects.toThrow('Arquivo corrompido');
    expect(readFileSync(join(pasta, 'outbox.json'), 'utf8')).toBe('{quebrado');
  });

  it('aceita BOM no início do arquivo', async () => {
    const pasta = join(tmp(), '.dados');
    mkdirSync(pasta, { recursive: true });
    writeFileSync(join(pasta, 'kv.json'), `${String.fromCharCode(0xfeff)}{"a":1}`);
    expect(await (await FileStore.abrir(pasta)).kv.obter('a')).toBe(1);
  });
});

describe('comTrava (AC 2)', () => {
  it('executa com a trava e a libera, inclusive em erro', async () => {
    const pasta = tmp();
    expect(await comTrava(pasta, () => Promise.resolve(existsSync(join(pasta, '.lock'))))).toBe(true);
    expect(existsSync(join(pasta, '.lock'))).toBe(false);
    await expect(comTrava(pasta, () => Promise.reject(new Error('x')))).rejects.toThrow('x');
    expect(existsSync(join(pasta, '.lock'))).toBe(false);
  });

  it('recusa trava válida de outro processo vivo', async () => {
    const pasta = tmp();
    writeFileSync(join(pasta, '.lock'), JSON.stringify({ pid: 4242, expira: Date.now() + 60_000 }));
    await expect(comTrava(pasta, () => Promise.resolve(1), { processoVivo: () => true })).rejects.toThrow('PID 4242');
  });

  it('assume trava vencida, de processo morto ou ilegível', async () => {
    for (const conteudo of [
      JSON.stringify({ pid: 4242, expira: Date.now() - 1 }),
      JSON.stringify({ pid: 4242, expira: Date.now() + 60_000 }),
      'lixo',
    ]) {
      const pasta = tmp();
      writeFileSync(join(pasta, '.lock'), conteudo);
      expect(await comTrava(pasta, () => Promise.resolve('ok'), { processoVivo: () => false })).toBe('ok');
    }
  });
});

describe('cadastro do time (AC 8)', () => {
  it('normaliza WhatsApp brasileiro', () => {
    expect(normalizarWhatsappBr('(11) 90000-0201')).toBe('5511900000201');
    expect(normalizarWhatsappBr('+55 11 3000-0000')).toBe('551130000000');
    expect(normalizarWhatsappBr('123')).toBeNull();
    expect(normalizarWhatsappBr('1 555 000 0000 000')).toBeNull();
  });

  it('valida e aplica o modelo versionado', () => {
    const modelo = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'cadastro-time.example.json'), 'utf8')) as unknown;
    const cadastro = validarCadastroTime(modelo);
    expect(cadastro.map((c) => c.whatsapp)).toEqual(['5511900000201', '5511900000202', '5511900000210', null]);
    const colab = (id: string): Colaborador => ({
      id,
      acessorias_user_id: id,
      nome: `P${id}`,
      email: null,
      whatsapp: '5599999999999',
      departamento_id: null,
      lider_id: 'velho',
      modo_envio: 'sombra',
    });
    const [a, , , d, fora] = aplicarCadastro([colab('201'), colab('202'), colab('210'), colab('212'), colab('999')], cadastro);
    expect(a).toMatchObject({ whatsapp: '5511900000201', lider_id: '210', modo_envio: 'assistido' });
    expect(d).toMatchObject({ whatsapp: null, modo_envio: 'sombra' });
    expect(fora).toMatchObject({ whatsapp: null, modo_envio: 'sombra', lider_id: 'velho' });
  });

  it('junta todos os erros numa mensagem clara', () => {
    const json = {
      colaboradores: [
        { acessorias_user_id: '1', whatsapp: '123', lider_id: '9' },
        { acessorias_user_id: '1' },
        { acessorias_user_id: '2', lider_id: '2', modo_envio: 'automatico' },
        { whatsapp: '11900000000' },
        'x',
        { acessorias_user_id: 3, lider_id: { a: 1 }, whatsapp: true },
      ],
    };
    try {
      validarCadastroTime(json);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(CadastroTimeError);
      const erros = (e as CadastroTimeError).erros.join(' | ');
      for (const trecho of ['número inválido', 'ID duplicado', 'modo automático', 'obrigatório', 'deve ser objeto', 'lider_id: inválido', 'líder 9', 'líder de si mesmo']) {
        expect(erros, trecho).toContain(trecho);
      }
    }
    expect(() => validarCadastroTime({})).toThrow('"colaboradores" deve ser uma lista');
    expect(() => validarCadastroTime([])).toThrow(CadastroTimeError);
  });

  it('lerCadastroTime: ausente → null; JSON inválido → erro', async () => {
    const pasta = tmp();
    expect(await lerCadastroTime(pasta)).toBeNull();
    writeFileSync(join(pasta, 'cadastro-time.json'), '{');
    await expect(lerCadastroTime(pasta)).rejects.toThrow('não é um JSON válido');
  });
});

describe('preview --dados (AC 5, 8)', () => {
  const FIXTURES = join(import.meta.dirname, '..', 'fixtures', 'preview');

  async function rodar(argv: string[]) {
    let stdout = '';
    let stderr = '';
    const codigo = await main(argv, { stdout: (t) => (stdout += t), stderr: (t) => (stderr += t), agora: () => new Date('2026-11-28T11:00:00Z'), aleatorio: () => 't' });
    return { codigo, stdout, stderr };
  }

  it('usa o estado do Store e o cadastro do time, sem gravar nada', async () => {
    const pasta = join(tmp(), '.dados');
    const store = await FileStore.abrir(pasta);
    await store.estado.salvar({ itemTipo: 'solicitacao', itemId: '9101', vezesCobrado: 0, ultimaCobrancaEm: null, discordanciaAberta: true });
    writeFileSync(join(pasta, 'cadastro-time.json'), readFileSync(join(import.meta.dirname, '..', '..', 'cadastro-time.example.json')));
    const antes = readFileSync(join(pasta, 'estado.json'), 'utf8');
    const r = await rodar(['preview', '--fixtures', FIXTURES, '--data', '2026-11-28', '--dados', pasta, '--formato', 'json']);
    expect(r.stderr).toBe('');
    expect(r.codigo).toBe(SAIDA.ok);
    const json = JSON.parse(r.stdout) as { estado: unknown; decisoes: { item_id: string; situacao: string }[] };
    expect(json.estado).toEqual({ origem: 'dados', itens: 1 });
    expect(json.decisoes.find((d) => d.item_id === '9101')?.situacao).toBe('em_validacao');
    expect(readFileSync(join(pasta, 'estado.json'), 'utf8')).toBe(antes);
    const texto = await rodar(['preview', '--fixtures', FIXTURES, '--data', '2026-11-28', '--dados', pasta]);
    expect(texto.stdout).toContain('Estado: pasta de dados com 1 item(ns)');
  });

  it('pasta de dados inexistente → argumentos inválidos; --dados não vale para coletar', async () => {
    expect((await rodar(['preview', '--fixtures', FIXTURES, '--data', '2026-11-28', '--dados', join(tmp(), 'nao')])).codigo).toBe(SAIDA.argumentos);
    expect((await rodar(['coletar', '--saida', tmp(), '--dados', tmp()])).codigo).toBe(SAIDA.argumentos);
  });
});
