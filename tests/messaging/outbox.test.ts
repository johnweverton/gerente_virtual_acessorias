import { describe, expect, it } from 'vitest';
import { STATUS_MENSAGEM, type Mensagem, type ModoEnvio, type StatusMensagem } from '#src/domain/index.js';
import {
  FakeChannel,
  InMemoryOutboxRepository,
  MensagemNaoEncontradaError,
  ModoSombraError,
  ServicoEnvio,
  TRANSICOES,
  TransicaoInvalidaError,
  chaveIdempotencia,
  transicaoValida,
  transicionar,
} from '#src/messaging/index.js';

function msg(extra: Partial<Mensagem> = {}): Mensagem {
  const chave = chaveIdempotencia('201', '2026-11-28', ['solicitacao:1']);
  return {
    id: 'm1',
    run_id: 'run-1',
    canal: 'whatsapp',
    destinatario: '201',
    publico: 'interno',
    corpo: 'Olá',
    template: null,
    status: 'rascunho',
    enviada_em: null,
    externa_id: null,
    decisao_ids: ['run-1:solicitacao:1'],
    regra_versao_id: 'regras.v1',
    chave_idempotencia: chave,
    ...extra,
  };
}

function servico(modo: ModoEnvio, canal = new FakeChannel()) {
  const repositorio = new InMemoryOutboxRepository();
  return { repositorio, canal, s: new ServicoEnvio({ repositorio, canal, modo, agora: () => '2026-11-28T08:00:00-03:00' }) };
}

const VALIDAS: [StatusMensagem, StatusMensagem][] = [
  ['rascunho', 'aprovada'],
  ['rascunho', 'descartada'],
  ['aprovada', 'enviada'],
  ['aprovada', 'descartada'],
  ['enviada', 'entregue'],
  ['entregue', 'lida'],
  ['lida', 'respondida'],
  // Story 2.1: falha de entrega depois do envio e reaprovação para reenvio.
  ['enviada', 'falhou'],
  ['entregue', 'falhou'],
  ['falhou', 'aprovada'],
];

describe('máquina de estados do outbox (AC 4)', () => {
  it.each(VALIDAS)('%s → %s é válida', (de, para) => {
    expect(transicaoValida(de, para)).toBe(true);
    const dados = para === 'enviada' ? { externaId: 'x1', em: '2026-11-28T08:00:00-03:00' } : {};
    expect(transicionar(msg({ status: de }), para, dados).status).toBe(para);
  });

  const invalidas = STATUS_MENSAGEM.flatMap((de) =>
    STATUS_MENSAGEM.filter((para) => !VALIDAS.some(([a, b]) => a === de && b === para)).map((para) => [de, para] as const),
  );

  it('cobre todas as 64 combinações (10 válidas, 54 inválidas)', () => {
    expect(invalidas).toHaveLength(54);
    expect(Object.values(TRANSICOES).flat()).toHaveLength(10);
  });

  it.each(invalidas)('%s → %s lança TransicaoInvalidaError', (de, para) => {
    expect(transicaoValida(de, para)).toBe(false);
    let erro: unknown = null;
    try {
      transicionar(msg({ status: de }), para);
    } catch (e) {
      erro = e;
    }
    expect(erro).toBeInstanceOf(TransicaoInvalidaError);
    expect(erro).toMatchObject({ mensagemId: 'm1', de, para });
  });

  it('enviada exige externaId e data, que ficam gravados', () => {
    expect(() => transicionar(msg({ status: 'aprovada' }), 'enviada')).toThrow(RangeError);
    const m = transicionar(msg({ status: 'aprovada' }), 'enviada', { externaId: 'z9', em: '2026-11-28T08:00:00-03:00' });
    expect(m).toMatchObject({ status: 'enviada', externa_id: 'z9', enviada_em: '2026-11-28T08:00:00-03:00' });
  });

  it('transicionar não muta a mensagem original', () => {
    const original = msg();
    transicionar(original, 'aprovada');
    expect(original.status).toBe('rascunho');
  });
});

describe('chave de idempotência (AC 5)', () => {
  it('é estável, independe da ordem e de repetição dos itens', () => {
    const a = chaveIdempotencia('201', '2026-11-28', ['solicitacao:2', 'processo:1']);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(chaveIdempotencia('201', '2026-11-28', ['processo:1', 'solicitacao:2', 'processo:1'])).toBe(a);
  });

  it('muda com destinatário, data ou itens', () => {
    const base = chaveIdempotencia('201', '2026-11-28', ['solicitacao:1']);
    expect(chaveIdempotencia('202', '2026-11-28', ['solicitacao:1'])).not.toBe(base);
    expect(chaveIdempotencia('201', '2026-11-29', ['solicitacao:1'])).not.toBe(base);
    expect(chaveIdempotencia('201', '2026-11-28', ['solicitacao:1', 'solicitacao:2'])).not.toBe(base);
    expect(chaveIdempotencia('2', '01-2026-11-28', [])).not.toBe(chaveIdempotencia('20', '1-2026-11-28', []));
  });
});

describe('repositório em memória', () => {
  it('registrar duas vezes a mesma chave não cria duplicata', async () => {
    const repo = new InMemoryOutboxRepository();
    expect((await repo.registrar(msg())).criada).toBe(true);
    const segunda = await repo.registrar(msg({ id: 'outro-id', corpo: 'diferente' }));
    expect(segunda).toEqual({ mensagem: msg(), criada: false });
    expect(await repo.listar()).toHaveLength(1);
    expect(await repo.porChave(msg().chave_idempotencia)).toEqual(msg());
    expect(await repo.porChave('nada')).toBeUndefined();
  });

  it('rejeita id repetido com outra chave, salvar inexistente e troca de chave', async () => {
    const repo = new InMemoryOutboxRepository();
    await repo.registrar(msg());
    await expect(repo.registrar(msg({ chave_idempotencia: 'outra' }))).rejects.toThrow('já existe');
    await expect(repo.salvar(msg({ id: 'x' }))).rejects.toBeInstanceOf(MensagemNaoEncontradaError);
    await expect(repo.salvar(msg({ chave_idempotencia: 'outra' }))).rejects.toThrow('não pode mudar');
  });

  it('devolve cópias (mutação externa não altera o outbox)', async () => {
    const repo = new InMemoryOutboxRepository();
    const { mensagem } = await repo.registrar(msg());
    mensagem.corpo = 'alterado';
    expect((await repo.obter('m1'))?.corpo).toBe('Olá');
    expect(await repo.obter('nada')).toBeUndefined();
  });
});

describe('modo sombra (AC 6)', () => {
  it('registra em rascunho e nunca chama send', async () => {
    const { s, canal, repositorio } = servico('sombra');
    const saida = await s.processar([msg(), msg({ id: 'm2', chave_idempotencia: 'k2' })]);
    expect(saida.map((m) => m.status)).toEqual(['rascunho', 'rascunho']);
    await expect(s.aprovar('m1')).rejects.toBeInstanceOf(ModoSombraError);
    await expect(s.enviar('m1')).rejects.toBeInstanceOf(ModoSombraError);
    expect(canal.chamadas).toBe(0);
    expect((await repositorio.listar()).every((m) => m.status === 'rascunho')).toBe(true);
  });

  it('descartar continua permitido (rascunho → descartada)', async () => {
    const { s } = servico('sombra');
    await s.registrar(msg());
    expect((await s.descartar('m1')).status).toBe('descartada');
  });
});

describe('serviço de envio fora do modo sombra (AC 5)', () => {
  it('exige rascunho no registro e mensagem existente', async () => {
    const { s } = servico('assistido');
    await expect(s.registrar(msg({ status: 'aprovada' }))).rejects.toThrow('rascunho');
    await expect(s.aprovar('nada')).rejects.toBeInstanceOf(MensagemNaoEncontradaError);
  });

  it('assistido: processar só registra; envio exige aprovação', async () => {
    const { s, canal } = servico('assistido');
    expect((await s.processar([msg()]))[0]?.status).toBe('rascunho');
    await expect(s.enviar('m1')).rejects.toBeInstanceOf(TransicaoInvalidaError);
    await s.aprovar('m1');
    const r = await s.enviar('m1');
    expect(r).toMatchObject({
      ok: true,
      mensagem: { status: 'enviada', externa_id: 'fake-1', enviada_em: '2026-11-28T08:00:00-03:00' },
    });
    expect(canal.enviadas[0]).toEqual({
      mensagemId: 'm1',
      para: '201',
      publico: 'interno',
      corpo: 'Olá',
      chaveIdempotencia: msg().chave_idempotencia,
    });
  });

  it('falha de envio mantém a mensagem aprovada e reenviável, sem duplicar', async () => {
    const canal = new FakeChannel().proximas('erro', 'excecao');
    const { s, repositorio } = servico('assistido', canal);
    await s.registrar(msg());
    await s.aprovar('m1');
    expect(await s.enviar('m1')).toMatchObject({ ok: false, erro: 'FakeChannel: erro simulado', mensagem: { status: 'aprovada' } });
    expect(await s.enviar('m1')).toMatchObject({ ok: false, erro: 'FakeChannel: falha simulada de transporte' });
    expect((await s.enviar('m1')).ok).toBe(true);
    expect(await repositorio.listar()).toHaveLength(1);
    expect(canal.chamadas).toBe(3);
    // Já enviada: novo `enviar` não chama o canal de novo.
    expect((await s.enviar('m1')).ok).toBe(true);
    expect(canal.chamadas).toBe(3);
    expect((await s.processar([msg()]))[0]?.status).toBe('enviada');
  });

  it('erro do canal passa pela mask injetada', async () => {
    const repositorio = new InMemoryOutboxRepository();
    const canal = new FakeChannel('erro');
    const s = new ServicoEnvio({
      repositorio,
      canal,
      modo: 'assistido',
      agora: () => 'x',
      mask: (t) => t.replace('erro', '[REDACTED]'),
    });
    await s.registrar(msg());
    await s.aprovar('m1');
    expect(await s.enviar('m1')).toMatchObject({ ok: false, erro: 'FakeChannel: [REDACTED] simulado' });
  });

  it('erro não-Error lançado pelo canal vira texto', async () => {
    const canal = new FakeChannel();
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- simula canal que rejeita com não-Error
    canal.send = () => Promise.reject('texto cru');
    const { s } = servico('assistido', canal);
    await s.registrar(msg());
    await s.aprovar('m1');
    expect(await s.enviar('m1')).toMatchObject({ ok: false, erro: 'texto cru' });
  });

  it('automatico: registra, aprova e envia uma vez; reprocessar não reenvia', async () => {
    const { s, canal } = servico('automatico');
    expect((await s.processar([msg()]))[0]?.status).toBe('enviada');
    expect((await s.processar([msg()]))[0]?.status).toBe('enviada');
    expect(canal.chamadas).toBe(1);
  });

  it('atualizarStatus avança entregue → lida → respondida', async () => {
    const { s } = servico('automatico');
    await s.processar([msg()]);
    expect((await s.atualizarStatus('m1', 'entregue')).status).toBe('entregue');
    expect((await s.atualizarStatus('m1', 'lida')).status).toBe('lida');
    expect((await s.atualizarStatus('m1', 'respondida')).status).toBe('respondida');
    await expect(s.atualizarStatus('m1', 'lida')).rejects.toBeInstanceOf(TransicaoInvalidaError);
  });
});

describe('FakeChannel (AC 2)', () => {
  it('registra chamadas, alterna comportamentos e interpreta inbound', async () => {
    const c = new FakeChannel('erro').proximas('sucesso');
    const out = { mensagemId: 'm', para: 'p', publico: 'interno' as const, corpo: 'c', chaveIdempotencia: 'k' };
    expect(await c.send(out)).toEqual({ ok: true, externaId: 'fake-1' });
    expect(await c.send(out)).toEqual({ ok: false, erro: 'FakeChannel: erro simulado' });
    c.definirPadrao('sucesso');
    expect(await c.send(out)).toEqual({ ok: true, externaId: 'fake-2' });
    expect(c.chamadas).toBe(3);
    expect(c.nome).toBe('fake');
    expect(c.parseInbound({ externaId: 'e', de: 'd', texto: 't', recebidaEm: '2026-11-28T09:00:00-03:00' })).toEqual({
      externaId: 'e',
      de: 'd',
      texto: 't',
      recebidaEm: '2026-11-28T09:00:00-03:00',
      respostaA: null,
    });
    expect(c.parseInbound({ externaId: 'e', de: 'd', texto: 't', recebidaEm: 'x', respostaA: 'r' })?.respostaA).toBe('r');
    expect(c.parseInbound({ externaId: 1 })).toBeNull();
    expect(c.parseInbound(null)).toBeNull();
    expect(c.parseInbound('x')).toBeNull();
  });
});
