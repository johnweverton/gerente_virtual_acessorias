import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { SAIDA, main, type FetchCli } from '#src/cli/index.js';
import type { Mensagem } from '#src/domain/index.js';
import { ZappyChannel, type AlvoResposta, type InboundMessage, type ZappyFetch } from '#src/messaging/index.js';
import {
  CHAVE_CURSOR,
  CHAVE_PROCESSADAS,
  HeuristicReplyInterpreter,
  dataSaoPaulo,
  decisoesContestadas,
  diaUtilAnterior,
  extrairItens,
  extrairData,
  marcarRespondida,
  processarRespostas,
  renderRespostas,
  type Intencao,
} from '#src/respostas/index.js';
import { abrirDiscordancias, listarDiscordancias, listarRespostasSemEfeito, renderDiscordancias } from '#src/rodada/index.js';
import { FileStore, InMemoryStore, type EntradaCadastroTime } from '#src/store/index.js';

const temporarios: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'gv-resp-'));
  temporarios.push(d);
  return d;
};
afterAll(() => {
  for (const d of temporarios) rmSync(d, { recursive: true, force: true });
});

const HOJE = '2026-11-27'; // sexta-feira

describe('HeuristicReplyInterpreter (AC 4)', () => {
  const casos: [string, Intencao, string?][] = [
    ['Ok, vou resolver', 'concorda'],
    ['Certo, pode deixar', 'concorda'],
    ['Combinado!', 'concorda'],
    ['beleza', 'concorda'],
    ['Ciente, obrigado', 'concorda'],
    ['Sim', 'concorda'],
    ['Discordo, isso já foi resolvido pelo fiscal', 'discorda'],
    ['Não procede, essa solicitação não é minha', 'discorda'],
    ['Não sou o responsável por esse item', 'discorda'],
    ['Cobrança indevida: já tinha comentado de manhã', 'discorda'],
    ['Não está parado, aguardando a prefeitura com protocolo', 'discorda'],
    ['Não depende de mim', 'discorda'],
    ['Já resolvi', 'ja_resolvi'],
    ['Resolvido e anexei o comprovante', 'ja_resolvi'],
    ['Feito!', 'ja_resolvi'],
    ['Já enviei a guia para o cliente', 'ja_resolvi'],
    ['Pago, comprovante na solicitação', 'ja_resolvi'],
    ['Concluído', 'ja_resolvi'],
    ['Consigo entregar amanhã', 'nova_data', '2026-11-28'],
    ['Termino depois de amanhã', 'nova_data', '2026-11-29'],
    ['Fica para segunda', 'nova_data', '2026-11-30'],
    ['Entrego na quarta-feira', 'nova_data', '2026-12-02'],
    ['Até 05/12 fica pronto', 'nova_data', '2026-12-05'],
    ['Previsão 10/01', 'nova_data', '2027-01-10'],
    ['Resolvo ainda hoje', 'nova_data', '2026-11-27'],
    ['Qual solicitação?', 'duvida'],
    ['Como assim? Não entendi', 'duvida'],
    ['', 'duvida'],
    ['hmm', 'duvida'],
    ['Não resolvi ainda, vou ver amanhã', 'nova_data', '2026-11-28'],
    ['Resolvido em 25/11', 'ja_resolvi'],
    ['Ficou para 25/11, foi mal', 'duvida'],
  ];

  it.each(casos)('%j → %s', async (texto, intencao, data) => {
    const r = await new HeuristicReplyInterpreter().interpretar(texto, HOJE);
    expect(r.intencao).toBe(intencao);
    if (data !== undefined) expect(r.novaData).toBe(data);
    else expect(r.novaData).toBeUndefined();
  });

  it('tem pelo menos 25 frases de exemplo', () => {
    expect(casos.length).toBeGreaterThanOrEqual(25);
  });

  it.each<[string, number[]]>([
    ['o item 1 ja foi resolvido', [1]],
    ['itens 1, 2 e 4', [1, 2, 4]],
    ['itens 1 a 3 nao sao meus', [1, 2, 3]],
    ['item 2 e item 4', [2, 4]],
    ['item no 3', [3]],
    ['item 1 ate 05/12', [1]],
    ['resolvo em 2 dias', []],
  ])('extrairItens(%j)', (texto, itens) => {
    expect(extrairItens(texto)).toEqual(itens);
  });

  it('só discordância devolve os itens citados', async () => {
    const h = new HeuristicReplyInterpreter();
    expect(await h.interpretar('Item 2 não procede', HOJE)).toEqual({ intencao: 'discorda', itens: [2] });
    expect(await h.interpretar('Já resolvi', HOJE)).toEqual({ intencao: 'ja_resolvi' });
  });

  it.each<[string, number[] | undefined]>([
    ['itens 1 e 2 não procedem', [1, 2]],
    ['itens 1,2 não procedem', [1, 2]],
    ['Esses não procedem', undefined],
    ['item 1 já foi resolvido', [1]],
    ['Item 2 já resolvi', [2]],
    ['2 não procede', [2]],
    ['o 2 e o 3 não procedem', [2, 3]],
    ['discordo do 3', [3]],
    ['o primeiro item não procede', [1]],
    ['o segundo não procede', [2]],
    ['2º item não procede', [2]],
    ['item um não procede', [1]],
    ['item 2 - 3 pendências não procedem', [2]],
    ['itens 1-3 não procedem', [1, 2, 3]],
    ['não procede, já fiz há 2 dias', undefined],
    ['os itens 1 e 3 já foram resolvidos', [1, 3]],
    ['itens 1 e 2 já concluídos', [1, 2]],
  ])('QA: %j → discorda', async (texto, itens) => {
    const r = await new HeuristicReplyInterpreter().interpretar(texto, HOJE);
    expect(r).toEqual(itens === undefined ? { intencao: 'discorda' } : { intencao: 'discorda', itens });
  });

  it.each(['o item 2 está pronto?', 'o item 2 já foi feito?'])('QA: pergunta %j não suspende', async (texto) => {
    expect((await new HeuristicReplyInterpreter().interpretar(texto, HOJE)).intencao).toBe('duvida');
  });

  it.each([
    'o item 2 não foi resolvido ainda',
    'item 3 ainda não está concluído',
    'item 2 não finalizado',
    'não está resolvido o item 1',
    'nunca enviei o item 2',
    'não discordo, vou resolver',
    'não é indevida não, vou fazer',
    'o item 1 não está errado, resolvo hoje',
    'quem disse que o item 2 está resolvido',
    'item 2 não procede?',
    'só o item 2 procede, os outros não procedem',
    'todos menos o item 1 não procedem',
    'não procede, exceto o item 3',
    'o item 1 eu resolvo hoje. o 2 não procede',
    'não procede o item 1. 2 também não',
    'o item 2 não procede e nem o 3',
    'já enviei email pro cliente sobre o item 1, aguardando retorno',
    'discordo do item 1 e já resolvi o 3',
    'isso é do João, item 2',
    'não concordo, são 3 notas emitidas',
  ])('QA independente: %j é ambígua e não suspende', async (texto) => {
    const r = await new HeuristicReplyInterpreter().interpretar(texto, HOJE);
    expect(r.intencao).not.toBe('discorda');
    expect(r.itens).toBeUndefined();
  });

  it.each([
    'o item 2 será resolvido até sexta',
    'o item 2 vai ser concluído hoje',
    'quando o item 1 for concluído eu aviso',
    'o item 1 está quase pronto',
    'item 3 continua sem ser resolvido',
    'o item 2 precisa ser finalizado pelo cliente',
    'o item 2 ainda falta, o resto foi feito',
    'item 1 em andamento, metade já foi',
    'as 2 não procedem',
    'não procedem as 3',
    'discordo, a nota é a 5, já foi baixada',
    'não procede, o cliente está no 2º andar',
  ])('QA 2ª rodada: %j vai ao gestor sem suspender', async (texto) => {
    const r = await new HeuristicReplyInterpreter().interpretar(texto, HOJE);
    expect(r).toMatchObject({ intencao: 'duvida', revisar: true });
    expect(r.itens).toBeUndefined();
  });

  it.each([
    'o CNPJ do cliente está incorreto, por isso atrasou, vou ajustar',
    'a guia veio com valor incorreto, estou refazendo',
    'ainda não está certo o prazo com o cliente',
    'o cadastro da empresa não está correto, vou corrigir hoje',
  ])('QA 2ª rodada: %j não é contestação', async (texto) => {
    expect((await new HeuristicReplyInterpreter().interpretar(texto, HOJE)).intencao).not.toBe('discorda');
  });

  it.each(['o 2 é do fiscal', 'sobre o 3: quem cuida é a Maria', 'o 2 foi transferido para o João', 'o segundo pertence ao fiscal', '2 é do DP', 'item 2 quem cuida é o João, ok'])(
    'QA 2ª rodada: %j chega ao gestor',
    async (texto) => {
      const r = await new HeuristicReplyInterpreter().interpretar(texto, HOJE);
      expect(r.revisar).toBe(true);
      expect(r.intencao).not.toBe('discorda');
    },
  );

  it.each<[string, number[]]>([
    ['pendência 2 não procede', [2]],
    ['a 2 não procede', [2]],
    ['a segunda não procede', [2]],
    ['a primeira não é minha', [1]],
    ['o 2º não procede', [2]],
    ['itens: 1 e 3 não procedem', [1, 3]],
    ['2) não procede', [2]],
    ['2 - não procede', [2]],
    ['#2 não procede', [2]],
    ['não procede: 2', [2]],
    ['o 5 não procede', [5]],
    ['o quinto não procede', [5]],
    ['item 2 não é comigo', [2]],
    ['o item 2 não é da minha responsabilidade', [2]],
    ['itens 1 e 2 estão incorretos', [1, 2]],
    ['item 1 não é pendência minha', [1]],
    ['o item 1 não está certo', [1]],
  ])('QA independente: %j cita o item', async (texto, itens) => {
    expect(await new HeuristicReplyInterpreter().interpretar(texto, HOJE)).toEqual({ intencao: 'discorda', itens });
  });

  it('extrairData ignora datas impossíveis', () => {
    expect(extrairData('dia 31/02', HOJE)).toBeNull();
    expect(extrairData('em 15/12/2027', HOJE)).toBe('2027-12-15');
    expect(extrairData('em 15/12/27', HOJE)).toBe('2027-12-15');
    expect(extrairData('sexta', HOJE)).toBe('2026-12-04');
  });
});

describe('utilitários', () => {
  it('diaUtilAnterior pula o fim de semana', () => {
    expect(diaUtilAnterior('2026-11-30')).toBe('2026-11-27');
    expect(diaUtilAnterior('2026-11-27')).toBe('2026-11-26');
    expect(dataSaoPaulo('2026-11-28T01:00:00Z')).toBe('2026-11-27');
  });

  it('marcarRespondida percorre os estados válidos e ignora os demais', () => {
    const m = (status: Mensagem['status']) => ({ ...msg(), status });
    expect(marcarRespondida(m('enviada')).status).toBe('respondida');
    expect(marcarRespondida(m('lida')).status).toBe('respondida');
    expect(marcarRespondida(m('falhou')).status).toBe('falhou');
  });
});

function msg(extra: Partial<Mensagem> = {}): Mensagem {
  return {
    id: 'm1',
    run_id: 'run-1',
    canal: 'zappy',
    destinatario: '201',
    publico: 'interno',
    corpo: 'cobrança',
    template: null,
    status: 'enviada',
    enviada_em: '2026-11-27T10:30:00.000Z',
    externa_id: 'z1',
    decisao_ids: ['run-1:solicitacao:9101', 'run-1:processo:70'],
    regra_versao_id: 'regras.v1',
    chave_idempotencia: 'k1',
    ...extra,
  };
}

const CADASTRO: EntradaCadastroTime[] = [
  { acessorias_user_id: '201', whatsapp: '5511900000201', lider_id: null, modo_envio: 'assistido' },
  { acessorias_user_id: '202', whatsapp: '5511900000202', lider_id: '201', modo_envio: 'assistido' },
];

function fonte(recebidas: InboundMessage[]) {
  const desdes: Date[] = [];
  const alvos: AlvoResposta[][] = [];
  return {
    desdes,
    alvos,
    fetchInbound: (since: Date, pedidos: readonly AlvoResposta[]) => {
      desdes.push(since);
      alvos.push([...pedidos]);
      return Promise.resolve(recebidas);
    },
  };
}

const resp = (id: string, de: string, texto: string, recebidaEm = '2026-11-27T13:00:00.000Z'): InboundMessage => ({
  externaId: id,
  de,
  texto,
  recebidaEm,
  respostaA: null,
});

describe('processarRespostas (AC 2, 3, 5)', () => {
  it('vincula, marca respondida, abre discordância e registra a auditoria; reexecutar não reprocessa', async () => {
    const store = new InMemoryStore();
    await store.outbox.registrar(msg());
    await store.outbox.registrar(msg({ id: 'm-velha', chave_idempotencia: 'k0', enviada_em: '2026-11-20T10:00:00.000Z' }));
    const f = fonte([resp('r1', '+55 11 90000-0201', 'Discordo, já tinha comentado com senha: abc123')]);
    const agora = () => new Date('2026-11-27T15:00:00Z');
    const r = await processarRespostas({ fonte: f, store, cadastro: CADASTRO, hoje: HOJE, agora });
    expect(r).toMatchObject({ recebidas: 1, novas: 1, semVinculo: 0, semCadastro: 0, discordanciasAbertas: 2 });
    expect(r.porIntencao.discorda).toBe(1);
    expect((await store.outbox.obter('m1'))?.status).toBe('respondida');
    expect((await store.outbox.obter('m-velha'))?.status).toBe('enviada');
    expect(await store.estado.obter('solicitacao', '9101')).toMatchObject({ discordanciaAberta: true });
    expect(await store.estado.obter('processo', '70')).toMatchObject({ discordanciaAberta: true });
    const aud = await store.auditoria.listar();
    expect(aud.map((a) => a.acao)).toEqual(['resposta', 'discordancia_aberta', 'discordancia_aberta']);
    expect(aud[1]?.detalhe).toContain('Discordo');
    expect(JSON.stringify(aud)).not.toContain('abc123');
    // Sem cursor: começa no início do dia útil anterior.
    expect(f.desdes[0]?.toISOString()).toBe('2026-11-26T03:00:00.000Z');

    const de_novo = await processarRespostas({ fonte: f, store, cadastro: CADASTRO, hoje: HOJE, agora });
    expect(de_novo.novas).toBe(0);
    expect(await store.kv.obter(CHAVE_PROCESSADAS)).toEqual(['r1']);
    expect(f.desdes[1]?.toISOString()).toBe('2026-11-27T13:00:00.000Z');
  });

  it('consulta só quem recebeu mensagem na janela; sem envio, não lê nada', async () => {
    const store = new InMemoryStore();
    const f = fonte([resp('a', '5511900000201', 'ok')]);
    const agora = () => new Date('2026-11-27T15:00:00Z');
    await store.outbox.registrar(msg({ id: 'rascunho', chave_idempotencia: 'k-r', status: 'rascunho', enviada_em: null, externa_id: null }));
    await store.outbox.registrar(msg({ id: 'velha', chave_idempotencia: 'k-v', destinatario: '202', enviada_em: '2026-11-20T10:00:00.000Z' }));
    const vazio = await processarRespostas({ fonte: f, store, cadastro: CADASTRO, hoje: HOJE, agora });
    expect(vazio.recebidas).toBe(0);
    expect(f.desdes).toEqual([]);

    await store.outbox.registrar(msg({ id: 'antes', chave_idempotencia: 'k-a', externa_id: 'z-antes', enviada_em: '2026-11-26T10:00:00.000Z' }));
    await store.outbox.registrar(msg({ id: 'nova', chave_idempotencia: 'k-n', externa_id: 'z-nova', status: 'respondida' }));
    await processarRespostas({ fonte: f, store, cadastro: CADASTRO, hoje: HOJE, agora });
    expect(f.alvos[0]).toEqual([{ externaId: 'z-nova', numero: '5511900000201' }]);
  });

  it.each<[string, string[], number]>([
    ['Não concordo, o item 2 já foi resolvido', ['processo:70'], 0],
    ['Itens 1 e 2 não procedem, discordo', ['solicitacao:9101', 'processo:70'], 0],
    ['Discordo do item 7', [], 1],
  ])('discordância por item: %j', async (texto, suspensos, semItem) => {
    const store = new InMemoryStore();
    await store.outbox.registrar(msg());
    const r = await processarRespostas({
      fonte: fonte([resp('r1', '5511900000201', texto)]),
      store,
      cadastro: CADASTRO,
      hoje: HOJE,
      agora: () => new Date('2026-11-27T15:00:00Z'),
    });
    expect((await store.estado.listar()).filter((e) => e.discordanciaAberta).map((e) => `${e.itemTipo}:${e.itemId}`)).toEqual(suspensos);
    expect(r.discordanciasSemItem).toBe(semItem);
  });

  const devolutiva = () =>
    msg({ id: 'devolutiva', chave_idempotencia: 'kd', externa_id: 'zd', template: 'devolutiva', decisao_ids: [], enviada_em: '2026-11-27T12:00:00.000Z' });

  it.each<[string, string | null, string, string[]]>([
    ['discordo do item 1', null, 'devolutiva', []],
    ['discordo do item 1', 'zd', 'devolutiva', []],
    ['discordo do item 1', 'z1', 'm1', ['9101']],
    ['ok, obrigado', null, 'devolutiva', []],
  ])('depois de uma devolutiva: %j citando %s vincula a %s', async (texto, citada, vinculada, suspensos) => {
    const store = new InMemoryStore();
    await store.outbox.registrar(msg());
    await store.outbox.registrar(devolutiva());
    const r = await processarRespostas({
      fonte: fonte([{ ...resp('r1', '5511900000201', texto), respostaA: citada }]),
      store,
      cadastro: CADASTRO,
      hoje: HOJE,
      agora: () => new Date('2026-11-27T15:00:00Z'),
    });
    expect((await store.outbox.obter(vinculada))?.status).toBe('respondida');
    expect((await store.estado.listar()).filter((e) => e.discordanciaAberta).map((e) => e.itemId)).toEqual(suspensos);
    expect(r.discordanciasSemItem).toBe(0);
    const semEfeito = await listarRespostasSemEfeito(store);
    expect(semEfeito.map((x) => x.mensagemId)).toEqual(vinculada === 'devolutiva' ? ['devolutiva'] : []);
    if (semEfeito.length > 0) expect(renderDiscordancias([], semEfeito)).toContain(texto);
  });

  it('conversa não localizada não impede as demais nem avança o cursor', async () => {
    const store = new InMemoryStore();
    await store.outbox.registrar(msg());
    const r = await processarRespostas({
      fonte: {
        fetchInbound: (_desde, alvos, opcoes) => {
          for (const a of alvos) opcoes?.aoFalhar?.(a);
          return Promise.resolve([]);
        },
      },
      store,
      cadastro: CADASTRO,
      hoje: HOJE,
      agora: () => new Date('2026-11-27T15:00:00Z'),
    });
    expect(r.alvosComFalha).toBe(1);
    expect(await store.kv.obter(CHAVE_CURSOR)).toBeUndefined();
    expect(renderRespostas(r)).toContain('Conversas não localizadas');
  });

  it('resposta ambígua não suspende e vai para o gestor, que pode suspender', async () => {
    const store = new InMemoryStore();
    await store.outbox.registrar(msg());
    const r = await processarRespostas({
      fonte: fonte([resp('r1', '5511900000201', 'todos menos o item 1 não procedem')]),
      store,
      cadastro: CADASTRO,
      hoje: HOJE,
      agora: () => new Date('2026-11-27T15:00:00Z'),
    });
    expect(r.paraRevisao).toBe(1);
    expect(await store.estado.listar()).toEqual([]);
    expect(renderRespostas(r)).toContain('para você decidir');
    const lista = renderDiscordancias([], await listarRespostasSemEfeito(store));
    expect(lista).toContain('item 2: processo:70');
    const base = { store, mensagemId: 'm1', motivo: 'confirmado por telefone', usuario: 'gestora', agora: () => new Date('2026-11-27T16:00:00Z') };
    await expect(abrirDiscordancias({ ...base, itens: ['processo:999'] })).rejects.toThrow('não está na mensagem');
    await expect(abrirDiscordancias({ ...base, itens: [] })).rejects.toThrow('Informe');
    await expect(abrirDiscordancias({ ...base, itens: ['processo:70'], motivo: ' ' })).rejects.toThrow('motivo');
    await expect(abrirDiscordancias({ ...base, itens: ['processo:70'], mensagemId: 'x' })).rejects.toThrow('não encontrada');
    expect(await abrirDiscordancias({ ...base, itens: ['processo:70'] })).toEqual(['processo:70']);
    const [d] = await listarDiscordancias(store);
    expect(d).toMatchObject({ item: 'processo:70', quem: '201', situacao: 'aberta' });
    expect(d?.argumento).toContain('todos menos o item 1');
  });

  it('N-04: abrir usa o texto da resposta ambígua, não o da última conversa', async () => {
    const store = new InMemoryStore();
    await store.outbox.registrar(msg());
    await processarRespostas({
      fonte: fonte([resp('a', '5511900000201', 'só o item 1 procede, os outros não procedem'), resp('b', '5511900000201', 'ok obrigado', '2026-11-27T13:05:00.000Z')]),
      store,
      cadastro: CADASTRO,
      hoje: HOJE,
      agora: () => new Date('2026-11-27T15:00:00Z'),
    });
    await abrirDiscordancias({ store, mensagemId: 'm1', itens: ['processo:70'], motivo: 'ok', usuario: 'g', agora: () => new Date('2026-11-27T16:00:00Z') });
    expect((await listarDiscordancias(store))[0]?.argumento).toContain('só o item 1 procede');
  });

  it('QA-04: duas pessoas contestando o mesmo item aparecem as duas', async () => {
    const store = new InMemoryStore();
    await store.outbox.registrar(msg());
    await store.outbox.registrar(msg({ id: 'm2', chave_idempotencia: 'k2', externa_id: 'z2', destinatario: '202' }));
    await processarRespostas({
      fonte: fonte([resp('a', '5511900000201', 'item 1 não procede'), resp('b', '5511900000202', 'item 1 não é meu')]),
      store,
      cadastro: CADASTRO,
      hoje: HOJE,
      agora: () => new Date('2026-11-27T15:00:00Z'),
    });
    const lista = await listarDiscordancias(store);
    expect(lista.map((d) => [d.item, d.quem])).toEqual([
      ['solicitacao:9101', '201'],
      ['solicitacao:9101', '202'],
    ]);
    expect(renderDiscordancias(lista)).toContain('1 aberta(s)');
  });

  it('QA-05, QA-06 e QA-13: janela limitada, cursor com folga e conversa sem vínculo sem texto', async () => {
    const store = new InMemoryStore();
    await store.kv.salvar(CHAVE_CURSOR, '2026-11-16T10:00:00.000Z');
    await store.outbox.registrar(msg({ enviada_em: '2026-11-27T14:00:00.000Z' }));
    const f = fonte([resp('a', '5511900000201', 'assunto pessoal', '2026-11-27T13:00:00.000Z'), resp('b', '5511900000201', 'ok', '2026-11-27T14:59:00.000Z')]);
    await processarRespostas({ fonte: f, store, cadastro: CADASTRO, hoje: HOJE, agora: () => new Date('2026-11-27T15:00:00Z') });
    expect(f.desdes[0]?.toISOString()).toBe('2026-11-26T03:00:00.000Z');
    expect(await store.kv.obter(CHAVE_CURSOR)).toBe('2026-11-27T14:55:00.000Z');
    expect(JSON.stringify(await store.auditoria.listar())).not.toContain('assunto pessoal');
  });

  it('número de item só vale para os itens numerados (4); sem número, valem todos', () => {
    const m = msg({ decisao_ids: [1, 2, 3, 4, 5].map((n) => `run-1:processo:${n}`) });
    expect(decisoesContestadas(m, [4, 5])).toEqual(['run-1:processo:4']);
    expect(decisoesContestadas(m, undefined)).toHaveLength(5);
    const agrupada = { ...m, numeracao: [m.decisao_ids.slice(0, 3), m.decisao_ids.slice(3, 4)] };
    expect(decisoesContestadas(agrupada, [1])).toEqual(m.decisao_ids.slice(0, 3));
    expect(decisoesContestadas(agrupada, [3])).toEqual([]);
  });

  it('sem cadastro e sem vínculo vão só para a auditoria', async () => {
    const store = new InMemoryStore();
    await store.outbox.registrar(msg({ destinatario: '202', enviada_em: '2026-11-20T10:00:00.000Z' }));
    await store.outbox.registrar(msg({ id: 'm2', chave_idempotencia: 'k2', status: 'enviada', enviada_em: '2026-11-27T14:00:00.000Z' }));
    const r = await processarRespostas({
      fonte: fonte([resp('a', '5599999999999', 'oi'), resp('b', '5511900000202', 'ok')]),
      store,
      cadastro: CADASTRO,
      hoje: HOJE,
      agora: () => new Date('2026-11-27T15:00:00Z'),
    });
    expect(r).toMatchObject({ novas: 2, semCadastro: 1, semVinculo: 1 });
    const aud = await store.auditoria.listar();
    expect(aud.map((a) => a.acao)).toEqual(['resposta_sem_vinculo']);
    expect(JSON.stringify(aud)).not.toContain('5599999999999');
    expect(renderRespostas(r)).toContain('De números fora do cadastro do time: 1');
  });

  it('resposta anterior ao envio não se vincula; aceita envio do dia útil anterior', async () => {
    const store = new InMemoryStore();
    await store.outbox.registrar(msg({ enviada_em: '2026-11-26T12:00:00.000Z' }));
    const r = await processarRespostas({
      fonte: fonte([resp('x', '5511900000201', 'Feito', '2026-11-27T12:00:00.000Z')]),
      store,
      cadastro: CADASTRO,
      hoje: HOJE,
      agora: () => new Date('2026-11-27T15:00:00Z'),
      desde: new Date('2026-11-27T00:00:00-03:00'),
    });
    expect(r.porIntencao.ja_resolvi).toBe(1);
    expect((await store.outbox.obter('m1'))?.status).toBe('respondida');
  });
});

describe('ZappyChannel.fetchInbound (AC 1; Story 2.11)', () => {
  const BASE = 'https://api-exemplo.zapcontabil.chat';
  function fetchZappy(paginas: unknown[][], rotas: Record<string, unknown>) {
    const urls: string[] = [];
    const fn: ZappyFetch = (url) => {
      urls.push(url);
      const u = new URL(url);
      const corpo = u.pathname === '/api/messages' ? (paginas[Number(u.searchParams.get('page')) - 1] ?? []) : (rotas[u.pathname] ?? {});
      return Promise.resolve({ status: 200, ok: true, text: () => Promise.resolve(JSON.stringify(corpo)) });
    };
    return { fn, urls };
  }
  const canal = (fn: ZappyFetch) => new ZappyChannel({ baseUrl: BASE, apiKey: 'zk-teste-123', fetch: fn });
  const desde = new Date('2026-11-27T00:00:00-03:00');

  it('lê só o contato do atendimento enviado, descarta outros contatos e mascara o texto', async () => {
    const m = (id: number, fromMe: boolean, contactId: number | null, createdAt = '2026-11-27T13:00:00.000Z') => ({
      id,
      fromMe,
      contactId,
      body: `resposta ${id} senha: abc123`,
      createdAt,
      quotedMsgId: id === 3 ? 'z1' : null,
    });
    const f = fetchZappy(
      [[m(1, true, null), m(2, false, 10), m(3, false, 10)], [m(4, false, 10, '2026-11-25T00:00:00.000Z'), m(5, false, 99)]],
      { '/api/messages/z1': { id: 'z1', contactId: null, ticketId: 500 }, '/api/tickets/500': { id: 500, contactId: 10 } },
    );
    const alvo = { externaId: 'z1', numero: '5511900000201' };
    const r = await canal(f.fn).fetchInbound(desde, [alvo, alvo], { tamanhoPagina: 3 });
    expect(r).toEqual([
      { externaId: '2', de: '5511900000201', texto: 'resposta 2 senha: [REDACTED]', recebidaEm: '2026-11-27T13:00:00.000Z', respostaA: null },
      { externaId: '3', de: '5511900000201', texto: 'resposta 3 senha: [REDACTED]', recebidaEm: '2026-11-27T13:00:00.000Z', respostaA: 'z1' },
    ]);
    const listagens = f.urls.filter((u) => u.includes('/api/messages?'));
    expect(listagens[0]).toBe(`${BASE}/api/messages?contactId=10&dateFrom=2026-11-26&page=1&pageSize=3`);
    expect(listagens).toHaveLength(2);
    expect(f.urls.some((u) => u.includes('/api/contacts'))).toBe(false);
  });

  it('com aoFalhar, pula o alvo não localizado e lê os demais; erro de credencial segue fatal', async () => {
    const urls: string[] = [];
    const comStatus = (ruim: number): ZappyFetch => (url) => {
      urls.push(url);
      const p = new URL(url).pathname;
      const falha = p === '/api/messages/z-ruim';
      const corpo = p === '/api/messages' ? [] : { contactId: 10 };
      return Promise.resolve({ status: falha ? ruim : 200, ok: !falha, text: () => Promise.resolve(JSON.stringify(corpo)) });
    };
    const alvos = [
      { externaId: 'z-ruim', numero: '5511900000201' },
      { externaId: 'z-bom', numero: '5511900000202' },
    ];
    const falhas: string[] = [];
    const aoFalhar = (a: AlvoResposta) => falhas.push(a.externaId);
    await canal(comStatus(404)).fetchInbound(desde, alvos, { aoFalhar });
    expect(falhas).toEqual(['z-ruim']);
    expect(urls.some((u) => u.includes('contactId=10'))).toBe(true);
    await expect(canal(comStatus(401)).fetchInbound(desde, alvos, { aoFalhar })).rejects.toThrow('ZAPPY_API_KEY');
  });

  it('sem alvos não chama a API; sem contato identificável falha sem listar', async () => {
    const f = fetchZappy([], { '/api/messages/z1': { id: 'z1' } });
    expect(await canal(f.fn).fetchInbound(desde, [])).toEqual([]);
    expect(f.urls).toEqual([]);
    await expect(canal(f.fn).fetchInbound(desde, [{ externaId: 'z1', numero: '5511900000201' }])).rejects.toThrow('contato');
    expect(f.urls.some((u) => u.includes('/api/messages?'))).toBe(false);
  });
});

describe('CLI respostas (AC 6)', () => {
  const ENV = { ZAPPY_BASE_URL: 'https://api-exemplo.zapcontabil.chat', ZAPPY_API_KEY: 'zk-teste-cli-123' };

  async function rodar(argv: string[], fetch: FetchCli) {
    let stdout = '';
    let stderr = '';
    const codigo = await main(argv, {
      stdout: (t) => (stdout += t),
      stderr: (t) => (stderr += t),
      env: ENV,
      fetch,
      agora: () => new Date('2026-11-27T15:00:00Z'),
    });
    return { codigo, stdout, stderr };
  }

  const fetchFalso: FetchCli = (url) => {
    const u = new URL(url);
    const corpo =
      u.pathname === '/api/messages'
        ? u.searchParams.get('page') === '1'
          ? [{ id: 7, fromMe: false, contactId: 1, body: 'Ok, vou resolver', createdAt: '2026-11-27T14:00:00.000Z' }]
          : []
        : { contactId: 1 };
    return Promise.resolve({ status: 200, ok: true, text: () => Promise.resolve(JSON.stringify(corpo)) });
  };

  it('processa as respostas na pasta de dados', async () => {
    const pasta = join(tmp(), '.dados');
    mkdirSync(pasta, { recursive: true });
    writeFileSync(join(pasta, 'cadastro-time.json'), JSON.stringify({ colaboradores: CADASTRO }));
    const store = await FileStore.abrir(pasta);
    await store.outbox.registrar(msg());
    const r = await rodar(['respostas', '--dados', pasta], fetchFalso);
    expect(r.stderr).toBe('');
    expect(r.codigo).toBe(SAIDA.ok);
    expect(r.stdout).toContain('concorda: 1');
    expect((await store.outbox.obter('m1'))?.status).toBe('respondida');
    expect(await store.execucoes.listar()).toHaveLength(1);
    const json = await rodar(['respostas', '--dados', pasta, '--formato', 'json'], fetchFalso);
    expect(JSON.parse(json.stdout)).toMatchObject({ recebidas: 1, novas: 0 });
  });

  it('erros: sem --dados, pasta inexistente, opção de outro comando, sem cadastro', async () => {
    expect((await rodar(['respostas'], fetchFalso)).codigo).toBe(SAIDA.argumentos);
    expect((await rodar(['respostas', '--dados', join(tmp(), 'nao')], fetchFalso)).codigo).toBe(SAIDA.argumentos);
    expect((await rodar(['respostas', '--dados', tmp(), '--fixtures', 'x'], fetchFalso)).codigo).toBe(SAIDA.argumentos);
    const semCadastro = await rodar(['respostas', '--dados', tmp()], fetchFalso);
    expect(semCadastro.codigo).not.toBe(SAIDA.ok);
    expect(semCadastro.stderr).toContain('cadastro-time.json não encontrado');
  });
});
