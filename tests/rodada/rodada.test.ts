import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { SAIDA, main, type FetchCli } from '#src/cli/index.js';
import type { Mensagem } from '#src/domain/index.js';
import {
  FilaError,
  instanteSaoPaulo,
  aprovar,
  listarDiscordancias,
  avancarStatus,
  chaveEnviando,
  corpoReconhecimento,
  corpoRetorno,
  descartar,
  editar,
  enviarAprovadas,
  listarFila,
  renderEnvio,
  avisarLideres,
  decidirDiscordancias,
} from '#src/rodada/index.js';
import { chaveLivre, comChave } from '#src/messaging/index.js';
import { FileStore, InMemoryStore, type EntradaCadastroTime } from '#src/store/index.js';
import { SEGREDOS_PLANTADOS, expectSemSegredos } from '../helpers/secret-scan.js';

const RAIZ = join(import.meta.dirname, '..', '..');
const FIXTURES = join(RAIZ, 'tests', 'fixtures', 'preview');
const DATA = '2026-11-28';
const ENV = { ZAPPY_BASE_URL: 'https://api-exemplo.zapcontabil.chat', ZAPPY_API_KEY: 'zk-teste-rodada-123' };
const temporarios: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'gv-rodada-'));
  temporarios.push(d);
  return d;
};
afterAll(() => {
  for (const d of temporarios) rmSync(d, { recursive: true, force: true });
});

const CADASTRO: EntradaCadastroTime[] = [
  { acessorias_user_id: '201', whatsapp: '5511900000201', lider_id: '210', modo_envio: 'assistido' },
  { acessorias_user_id: '202', whatsapp: '5511900000202', lider_id: '210', modo_envio: 'assistido' },
  { acessorias_user_id: '204', whatsapp: '5511900000204', lider_id: '210', modo_envio: 'assistido' },
  { acessorias_user_id: '210', whatsapp: '5511900000210', lider_id: null, modo_envio: 'assistido' },
  { acessorias_user_id: '212', whatsapp: null, lider_id: '210', modo_envio: 'assistido' },
];

/** Zappy falso: envio, status (com o contato) e mensagens recebidas. */
function zappyFalso(recebidas: unknown[] = []) {
  const envios: { url: string; body: string }[] = [];
  const fn: FetchCli = (url, init) => {
    const u = new URL(url);
    let corpo: unknown = {};
    if (init.method === 'POST') {
      envios.push({ url, body: init.body ?? '' });
      corpo = { id: `z-${envios.length}` };
    } else if (u.pathname === '/api/messages') {
      corpo = u.searchParams.get('page') === '1' ? { messages: recebidas } : { messages: [] };
    } else if (u.pathname.startsWith('/api/messages/')) {
      // O contato fictício são os dois últimos dígitos do número para o qual a mensagem saiu.
      const envio = envios[Number(u.pathname.split('-').pop()) - 1];
      corpo = { status: 'delivered', contactId: envio?.url.slice(-2) };
    }
    return Promise.resolve({ status: 200, ok: true, text: () => Promise.resolve(JSON.stringify(corpo)) });
  };
  return { fn, envios };
}

async function rodar(argv: string[], fetch: FetchCli, agora = '2026-11-28T11:00:00Z') {
  let stdout = '';
  let stderr = '';
  const codigo = await main(argv, {
    stdout: (t) => (stdout += t),
    stderr: (t) => (stderr += t),
    env: ENV,
    fetch,
    agora: () => new Date(agora),
    aleatorio: () => 'rt',
  });
  return { codigo, stdout, stderr };
}

function prepararPastas() {
  const base = tmp();
  const fotos = join(base, 'coletas', DATA);
  mkdirSync(join(base, 'coletas'), { recursive: true });
  cpSync(FIXTURES, fotos, { recursive: true });
  const dados = join(base, '.dados');
  mkdirSync(dados);
  writeFileSync(join(dados, 'cadastro-time.json'), JSON.stringify({ colaboradores: CADASTRO }));
  return { base, fotos, dados };
}

describe('rodada assistida ponta a ponta (AC 7)', () => {
  it('cobrar → fila → enviar → respostas → conferir, com idempotência, auditoria e sem segredos', async () => {
    const { base, fotos, dados } = prepararPastas();
    const z = zappyFalso([{ id: 'r1', fromMe: false, contactId: '01', body: 'Discordo, não é meu', createdAt: '2026-11-28T12:00:00.000Z' }]);

    // 1. cobrar: rascunhos na fila; 212 fica fora (sem WhatsApp)
    const c1 = await rodar(['cobrar', '--fotos', fotos, '--dados', dados], z.fn);
    expect(c1.stderr).toBe('');
    expect(c1.codigo).toBe(SAIDA.ok);
    expect(c1.stdout).toContain('modo assistido: nada foi enviado');
    expect(c1.stdout).toMatch(/sem WhatsApp/);
    const store = await FileStore.abrir(dados);
    const rascunhos = await store.outbox.listar();
    expect(rascunhos.length).toBeGreaterThan(1);
    expect(rascunhos.every((m) => m.status === 'rascunho' && m.template === null)).toBe(true);
    expect(rascunhos.some((m) => m.destinatario === '212')).toBe(false);
    // Escalonamento (AC 5): o líder 210 recebe mensagem pelos itens grave/sem_retorno.
    expect(rascunhos.some((m) => m.destinatario === '210')).toBe(true);

    // reexecutar não duplica; modo automático é recusado
    const c2 = await rodar(['cobrar', '--fotos', fotos, '--dados', dados], z.fn);
    expect(c2.stdout).toContain(`já existiam: ${rascunhos.length}`);
    expect(await store.outbox.listar()).toHaveLength(rascunhos.length);
    const auto = await rodar(['cobrar', '--fotos', fotos, '--dados', dados, '--modo', 'automatico'], z.fn);
    expect(auto.codigo).toBe(SAIDA.argumentos);
    expect(auto.stderr).toContain('modo automático não está disponível');

    // 2. fila: editar um, descartar outro, aprovar o resto
    const [primeira, segunda] = rascunhos;
    if (primeira === undefined || segunda === undefined) throw new Error('rascunhos insuficientes');
    const arquivo = join(base, 'texto.txt');
    writeFileSync(arquivo, 'Oi! Texto revisado pelo gestor. senha: abc123\n');
    const ed = await rodar(['fila', 'editar', primeira.id, '--texto', arquivo, '--dados', dados, '--usuario', 'gestora'], z.fn);
    expect(ed.codigo).toBe(SAIDA.ok);
    expect((await store.outbox.obter(primeira.id))?.corpo).toBe('Oi! Texto revisado pelo gestor. senha: [REDACTED]');
    expect((await rodar(['fila', 'descartar', segunda.id, '--dados', dados, '--usuario', 'gestora'], z.fn)).codigo).toBe(SAIDA.ok);
    const lista = await rodar(['fila', 'listar', '--dados', dados], z.fn);
    expect(lista.stdout).toContain(primeira.id);
    expect(lista.stdout).not.toContain(segunda.id);
    expect((await rodar(['fila', 'ver', primeira.id, '--dados', dados], z.fn)).stdout).toContain('Texto revisado');
    const ap = await rodar(['fila', 'aprovar', '--todas', '--dados', dados, '--usuario', 'gestora'], z.fn);
    expect(ap.stdout).toContain(`Aprovadas: ${rascunhos.length - 1}`);

    // 3. enviar: prévia não chama o Zappy; --confirmar envia só as aprovadas
    const previa = await rodar(['enviar', '--dados', dados], z.fn);
    expect(previa.stdout).toContain('PRÉVIA');
    expect(z.envios).toHaveLength(0);
    const env = await rodar(['enviar', '--dados', dados, '--confirmar', '--usuario', 'gestora'], z.fn);
    expect(env.stderr).toBe('');
    expect(env.codigo).toBe(SAIDA.ok);
    expect(z.envios).toHaveLength(rascunhos.length - 1);
    expect(z.envios.every((e) => /\/api\/send\/55119000002\d\d$/.test(e.url))).toBe(true);
    const depois = await store.outbox.listar();
    expect(depois.find((m) => m.id === segunda.id)?.status).toBe('descartada');
    expect(depois.filter((m) => m.status === 'entregue')).toHaveLength(rascunhos.length - 1);
    const estado201 = (await store.estado.listar()).filter((e) => e.vezesCobrado > 0);
    expect(estado201.length).toBeGreaterThan(0);
    // reenviar não duplica
    await rodar(['enviar', '--dados', dados, '--confirmar'], z.fn);
    expect(z.envios).toHaveLength(rascunhos.length - 1);

    // 4. respostas: 201 discorda → itens dele em validação
    const resp = await rodar(['respostas', '--dados', dados], z.fn, '2026-11-28T12:30:00Z');
    expect(resp.stdout).toContain('discorda: 1');
    const msg201 = (await store.outbox.listar()).find((m) => m.destinatario === '201');
    expect(msg201?.status).toBe('respondida');

    // 5. conferir: recoleta com um comentário novo e um item concluído
    const recoleta = join(base, 'coletas', 'meio-dia');
    cpSync(fotos, recoleta, { recursive: true });
    const requests = JSON.parse(readFileSync(join(recoleta, 'requests.json'), 'utf8')) as Record<string, unknown>[];
    // Um item de uma cobrança enviada ganha comentário depois do envio; um item de outra é concluído.
    const solicitacoesDe = (dest: string) =>
      depois
        .filter((m) => m.destinatario === dest && m.status === 'entregue')
        .flatMap((m) => m.decisao_ids.map((d) => d.split(':')))
        .filter((p) => p[1] === 'solicitacao')
        .map((p) => p[2]);
    // 204: um item comentado e outro concluído. 201 discordou: seus itens estão em validação.
    const [comentada, concluida] = solicitacoesDe('204');
    expect(comentada).toBeDefined();
    expect(concluida).toBeDefined();
    for (const r of requests) {
      if (String(r.SolID) === comentada) r.SolInteracoes = [r.SolInteracoes, [{ CmtUsuario: 'Diego Rocha', CmtDH: '28/11/2026 10:30', CmtText: 'Enviei a guia hoje.' }]];
      if (String(r.SolID) === concluida) r.SolStatus = 'Concluída';
    }
    writeFileSync(join(recoleta, 'requests.json'), JSON.stringify(requests));
    const conf = await rodar(['conferir', '--fotos', recoleta, '--dados', dados, '--data', DATA], z.fn, '2026-11-28T15:30:00Z');
    expect(conf.stderr).toBe('');
    expect(conf.codigo).toBe(SAIDA.ok);
    expect(conf.stdout).toMatch(/movimentou: [1-9]/);
    expect(conf.stdout).toMatch(/resolvido: [1-9]/);
    // QA REGRA-001: quem discordou não recebe retorno pelos itens em validação.
    expect(conf.stdout).toMatch(/em_validacao: [1-9]/);
    const conferencia = (await store.outbox.listar()).filter((m) => m.template !== null);
    expect(conferencia.length).toBeGreaterThan(0);
    expect(conferencia.some((m) => m.destinatario === '201')).toBe(false);
    // 204 teve os dois itens andando: recebe reconhecimento, não retorno.
    expect(conferencia.find((m) => m.destinatario === '204')?.template).toBe('reconhecimento');
    expect(conferencia.every((m) => m.status === 'rascunho')).toBe(true);
    const conf2 = await rodar(['conferir', '--fotos', recoleta, '--dados', dados, '--data', DATA], z.fn, '2026-11-28T15:31:00Z');
    expect(conf2.stdout).toContain(`já existiam: ${conferencia.length}`);

    // 6. decisão do gestor: aceita um item até uma data e recusa o restante da mensagem
    const lista1 = await rodar(['discordancia', 'listar', '--dados', dados], z.fn);
    expect(lista1.stderr).toBe('');
    expect(lista1.stdout).toContain('Discordo, não é meu');
    expect(lista1.stdout).toContain(`${msg201?.id ?? ''} item 1`);
    const abertos = (await store.estado.listar()).filter((e) => e.discordanciaAberta).map((e) => `${e.itemTipo}:${e.itemId}`);
    const [aceito] = abertos;
    if (aceito === undefined) throw new Error('sem discordância aberta');
    const decidir = (...args: string[]) => rodar(['discordancia', ...args, '--dados', dados, '--usuario', 'gestora'], z.fn, '2026-11-28T16:00:00Z');
    expect((await decidir('aceitar', aceito)).codigo).toBe(SAIDA.argumentos); // sem motivo
    expect((await decidir('aceitar', 'processo:inexistente', '--motivo', 'x')).codigo).toBe(SAIDA.argumentos);
    expect((await decidir('recusar', aceito, '--motivo', 'x', '--ate', '2026-12-10')).codigo).toBe(SAIDA.argumentos);
    expect((await decidir('aceitar', aceito, '--motivo', 'x', '--ate', '2026-11-01')).codigo).toBe(SAIDA.argumentos);
    expect((await decidir('aceitar', aceito, '--motivo', 'x', '--ate', '2026-13-45')).codigo).toBe(SAIDA.argumentos);
    // aviso à liderança de quem contestou (201 → 210), sem duplicar
    const avisar = () => rodar(['discordancia', 'avisar', '--fotos', fotos, '--dados', dados, '--usuario', 'gestora'], z.fn, '2026-11-28T15:50:00Z');
    expect((await rodar(['discordancia', 'avisar', '--dados', dados], z.fn)).codigo).toBe(SAIDA.argumentos);
    const aviso = await avisar();
    expect(aviso.stderr).toBe('');
    expect(aviso.stdout).toContain('Mensagens novas na fila (rascunho): 1');
    expect((await avisar()).stdout).toContain('já existiam: 1');
    const avisoLider = (await store.outbox.listar()).find((m) => m.template === 'aviso_lider');
    expect(avisoLider).toMatchObject({ destinatario: '210', status: 'rascunho', decisao_ids: [] });
    expect(avisoLider?.corpo).toContain('"Discordo, não é meu"');
    expect(avisoLider?.corpo).not.toMatch(/^\*\d\. /mu);

    const aceite = await decidir('aceitar', aceito, '--motivo', 'responsável trocado', '--ate', '2026-12-10', '--fotos', fotos);
    expect(aceite.stderr).toBe('');
    expect(aceite.stdout).toContain('até 2026-12-10');
    const devolutiva = (await store.outbox.listar()).find((m) => m.template === 'devolutiva');
    expect(devolutiva).toMatchObject({ destinatario: '201', status: 'rascunho', decisao_ids: [] });
    expect(devolutiva?.corpo).toContain('foi aceita: o item sai da cobrança até 10/12/2026.');
    expect(devolutiva?.corpo).toContain('*Motivo:* responsável trocado');
    expect((await decidir('aceitar', aceito, '--motivo', 'de novo')).codigo).toBe(SAIDA.argumentos);
    if (abertos.length > 1) {
      const recusa = await decidir('recusar', '--mensagem', msg201?.id ?? '', '--motivo', 'segue pendente');
      expect(recusa.stdout).toContain(`voltam à cobrança): ${abertos.length - 1}`);
      expect(recusa.stdout).toContain('nenhuma devolutiva');
    }
    const estados = await store.estado.listar();
    expect(estados.some((e) => e.discordanciaAberta)).toBe(false);
    expect(estados.filter((e) => e.dispensa !== undefined)).toHaveLength(1);
    expect((await decidir('recusar', aceito, '--motivo', 'reaberto')).codigo).toBe(SAIDA.ok);
    expect((await decidir('listar', aceito)).codigo).toBe(SAIDA.argumentos); // listar não recebe itens
    expect((await rodar(['discordancia', 'listar', '--dados', dados], z.fn)).stdout).toBe('Nenhuma discordância aberta ou aceita.\n');

    // Auditoria e segurança
    const acoes = new Set((await store.auditoria.listar()).map((a) => a.acao));
    for (const a of ['gerar', 'editar', 'descartar', 'aprovar', 'enviar', 'resposta', 'discordancia_aberta']) expect(acoes.has(a), a).toBe(true);
    expect((await store.auditoria.listar()).filter((a) => a.acao === 'aprovar').every((a) => a.quem === 'gestora')).toBe(true);
    const tudo = [
      ...(await store.outbox.listar()).map((m) => m.corpo),
      ...z.envios.map((e) => e.body),
      readFileSync(join(dados, 'auditoria.json'), 'utf8'),
    ];
    expectSemSegredos(tudo, [...SEGREDOS_PLANTADOS, 'abc123']);
    // Nenhuma mensagem pede para mudar o prazo (regra do guia).
    for (const m of await store.outbox.listar()) {
      expect(m.corpo).not.toMatch(/\b(mud|alter|prorrog|adi)\p{L}*\s+(?:\p{L}+\s+){0,3}(?:o\s+|a\s+)?prazo\b/iu);
      expect(m.corpo).not.toMatch(/\bnov[oa]\s+(prazo|data)\b/iu);
    }
  }, 30_000); // ponta a ponta com disco: passa dos 5 s padrão em máquina sob carga
});

function msg(extra: Partial<Mensagem> = {}): Mensagem {
  return {
    id: 'm1',
    run_id: 'r',
    canal: 'zappy',
    destinatario: '201',
    publico: 'interno',
    corpo: 'x',
    template: null,
    status: 'rascunho',
    enviada_em: null,
    externa_id: null,
    decisao_ids: ['r:solicitacao:1'],
    regra_versao_id: 'v',
    chave_idempotencia: 'k1',
    ...extra,
  };
}

const AUTOR = { usuario: 'g', em: '2026-11-28T11:00:00Z' };

describe('fila (AC 2)', () => {
  it('só rascunhos podem ser aprovados, editados ou descartados; IDs inexistentes falham', async () => {
    const s = new InMemoryStore();
    await s.outbox.registrar(msg());
    await s.outbox.registrar(msg({ id: 'm2', chave_idempotencia: 'k2', status: 'aprovada' }));
    await expect(aprovar(s, ['m2'], AUTOR)).rejects.toThrow(FilaError);
    await expect(aprovar(s, ['nao'], AUTOR)).rejects.toThrow('não encontrada');
    await s.outbox.registrar(msg({ id: 'm3', chave_idempotencia: 'k3', status: 'enviada' }));
    await expect(descartar(s, 'm3', AUTOR)).rejects.toThrow(FilaError);
    await expect(editar(s, 'm2', 'novo', AUTOR)).rejects.toThrow(FilaError);
    await expect(editar(s, 'm1', '   ', AUTOR)).rejects.toThrow('vazio');
    expect((await listarFila(s)).map((m) => m.id).sort()).toEqual(['m1', 'm2']);
    expect(await aprovar(s, 'todas', AUTOR)).toHaveLength(1);
    expect(await listarFila(s, false)).toHaveLength(2);
    // QA-03: uma aprovada que não pode sair é descartável.
    expect((await descartar(s, 'm2', AUTOR)).status).toBe('descartada');
  });

  it('erros da fila no CLI são argumentos inválidos', async () => {
    const { dados } = prepararPastas();
    const z = zappyFalso();
    expect((await rodar(['fila', 'aprovar', 'nao-existe', '--dados', dados], z.fn)).codigo).toBe(SAIDA.argumentos);
    expect((await rodar(['fila', 'aprovar', '--dados', dados], z.fn)).codigo).toBe(SAIDA.argumentos);
    expect((await rodar(['fila', 'outra', '--dados', dados], z.fn)).codigo).toBe(SAIDA.argumentos);
    expect((await rodar(['fila', 'listar', '--dados', dados, '--confirmar'], z.fn)).codigo).toBe(SAIDA.argumentos);
    expect((await rodar(['fila', 'listar', '--dados', dados], z.fn)).stdout).toBe('Fila vazia.\n');
    expect((await rodar(['cobrar', '--dados', dados], z.fn)).codigo).toBe(SAIDA.argumentos);
    expect((await rodar(['cobrar', '--help'], z.fn)).stdout).toContain('Comando respostas');
  });
});

describe('enviar (AC 3)', () => {
  it('falhas ficam aprovadas para reenvio; sem número não envia; código 4 com falha', async () => {
    const s = new InMemoryStore();
    await s.outbox.registrar(msg({ status: 'aprovada' }));
    await s.outbox.registrar(msg({ id: 'm2', chave_idempotencia: 'k2', destinatario: '212', status: 'aprovada' }));
    const r = await enviarAprovadas({
      store: s,
      canal: { send: () => Promise.resolve({ ok: false, motivo: 'janela_24h', erro: 'janela fechada' }) },
      cadastro: CADASTRO,
      hoje: DATA,
      agora: () => new Date('2026-11-28T11:00:00Z'),
      usuario: 'g',
      confirmar: true,
    });
    expect(r.falhas).toEqual([{ id: 'm1', destinatario: '201', motivo: 'janela_24h', erro: 'janela fechada' }]);
    expect(r.semNumero).toEqual([{ id: 'm2', destinatario: '212' }]);
    expect((await s.outbox.obter('m1'))?.status).toBe('aprovada');
  });

  it('mensagem com item que entrou em discordância depois de gerada não sai', async () => {
    const s = new InMemoryStore();
    await s.outbox.registrar(msg({ status: 'aprovada' }));
    await s.estado.salvar({ itemTipo: 'solicitacao', itemId: '1', vezesCobrado: 1, ultimaCobrancaEm: DATA, discordanciaAberta: true });
    const base = {
      store: s,
      canal: { send: () => Promise.reject(new Error('não deveria enviar')) },
      cadastro: CADASTRO,
      agora: () => new Date('2026-11-28T11:00:00Z'),
      usuario: 'g',
      confirmar: true,
    };
    const r = await enviarAprovadas({ ...base, hoje: DATA });
    expect(r.comItemSuspenso).toEqual([{ id: 'm1', destinatario: '201', itens: 1 }]);
    expect(r.enviadas).toEqual([]);
    expect(renderEnvio(r)).toContain('Com item suspenso por discordância');
    // Aceita até uma data: segue suspenso até ela, inclusive.
    await s.estado.salvar({ itemTipo: 'solicitacao', itemId: '1', vezesCobrado: 1, ultimaCobrancaEm: DATA, discordanciaAberta: false, dispensa: { ate: '2026-12-01' } });
    expect((await enviarAprovadas({ ...base, hoje: '2026-12-01' })).comItemSuspenso).toHaveLength(1);
    expect((await enviarAprovadas({ ...base, confirmar: false, hoje: '2026-12-02' })).enviadas).toHaveLength(1);
  });

  it('QA-03: mensagem de outro dia e aviso sobre item já decidido não saem', async () => {
    const s = new InMemoryStore();
    await s.outbox.registrar(msg({ status: 'aprovada', gerada_em: '2026-11-27' }));
    await s.outbox.registrar(msg({ id: 'm2', chave_idempotencia: 'k2', status: 'aprovada', template: 'aviso_lider', decisao_ids: [], gerada_em: DATA, contestados: ['solicitacao:1'] }));
    const base = { store: s, cadastro: CADASTRO, hoje: DATA, agora: () => new Date('2026-11-28T11:00:00Z'), usuario: 'g', confirmar: false, canal: { send: () => Promise.reject(new Error('x')) } };
    const r = await enviarAprovadas(base);
    expect(r.vencidas.map((v) => [v.id, v.motivo])).toEqual([
      ['m1', 'outro_dia'],
      ['m2', 'aviso_decidido'],
    ]);
    expect(renderEnvio(r)).toContain('gerada em outro dia');
    await s.estado.salvar({ itemTipo: 'solicitacao', itemId: '1', vezesCobrado: 0, ultimaCobrancaEm: null, discordanciaAberta: true });
    expect((await enviarAprovadas(base)).enviadas.map((e) => e.id)).toEqual(['m2']);
  });

  it('N-03 e N-05: sem gerada_em vale o dia do run_id; devolutiva de ontem ainda sai', async () => {
    const s = new InMemoryStore();
    await s.outbox.registrar(msg({ status: 'aprovada', run_id: 'run-20261125T100000Z-x' }));
    await s.outbox.registrar(msg({ id: 'm2', chave_idempotencia: 'k2', status: 'aprovada', template: 'devolutiva', decisao_ids: [], gerada_em: '2026-11-25' }));
    const r = await enviarAprovadas({
      store: s,
      canal: { send: () => Promise.reject(new Error('x')) },
      cadastro: CADASTRO,
      hoje: DATA,
      agora: () => new Date('2026-11-28T11:00:00Z'),
      usuario: 'g',
      confirmar: false,
    });
    expect(r.vencidas.map((v) => v.id)).toEqual(['m1']);
    expect(r.enviadas.map((e) => e.id)).toEqual(['m2']);
  });

  it('N-02: mensagem descartada não impede gerar de novo no mesmo dia', async () => {
    const s = new InMemoryStore();
    const m = msg({ status: 'descartada' });
    await s.outbox.registrar(m);
    const chave = await chaveLivre(s.outbox, m.chave_idempotencia);
    expect(chave).not.toBe(m.chave_idempotencia);
    const nova = comChave({ ...m, status: 'rascunho' }, chave);
    expect((await s.outbox.registrar(nova)).criada).toBe(true);
    expect(await chaveLivre(s.outbox, m.chave_idempotencia)).toBe(chave);
    expect((await s.outbox.registrar(nova)).criada).toBe(false);
  });

  it('N-01: o aviso de um item que continua aberto é gerado depois de decidir o outro', async () => {
    const s = new InMemoryStore();
    const colab = (id: string, lider: string | null) => ({ id, acessorias_user_id: id, nome: `Pessoa ${id}`, email: null, whatsapp: null, departamento_id: null, lider_id: lider, modo_envio: 'sombra' as const });
    const ctx = {
      store: s,
      cadastro: CADASTRO,
      fotos: { colaboradores: [colab('201', '210'), colab('210', null)], departamentos: [], empresas: [], solicitacoes: [], interacoes: [], processos: [], estado: null },
      hoje: DATA,
      runId: 'run-1',
      agora: () => new Date('2026-11-28T11:00:00Z'),
      usuario: 'g',
    };
    await s.outbox.registrar(msg({ status: 'enviada', enviada_em: '2026-11-28T10:00:00.000Z', externa_id: 'z1', decisao_ids: ['r:processo:1', 'r:processo:2'] }));
    for (const id of ['1', '2']) {
      await s.estado.salvar({ itemTipo: 'processo', itemId: id, vezesCobrado: 1, ultimaCobrancaEm: DATA, discordanciaAberta: true });
      await s.auditoria.registrar({ em: '2026-11-28T10:30:00.000Z', quem: '201', acao: 'discordancia_aberta', mensagemId: 'm1', itemTipo: 'processo', itemId: id, detalhe: 'discorda: não é meu' });
    }
    expect((await avisarLideres(ctx, await listarDiscordancias(s))).criadas).toHaveLength(1);
    expect((await avisarLideres(ctx, await listarDiscordancias(s))).jaExistentes).toBe(1);
    await decidirDiscordancias({ store: s, veredito: 'recusar', itens: ['processo:1'], motivo: 'x', ate: null, usuario: 'g', agora: ctx.agora });
    const r = await avisarLideres(ctx, await listarDiscordancias(s));
    expect(r.criadas).toHaveLength(1);
    const novo = (await s.outbox.obter(r.criadas[0]?.id ?? ''))?.contestados;
    expect(novo).toEqual(['processo:2']);
  });

  it('QA-10: falha sem confirmação fica pendente em vez de reenviar', async () => {
    const s = new InMemoryStore();
    await s.outbox.registrar(msg({ status: 'aprovada' }));
    let envios = 0;
    const base = {
      store: s,
      cadastro: CADASTRO,
      hoje: DATA,
      agora: () => new Date('2026-11-28T11:00:00Z'),
      usuario: 'g',
      confirmar: true,
      canal: {
        send: () => {
          envios++;
          return Promise.resolve({ ok: false as const, motivo: 'retentavel' as const, incerta: true as const, erro: 'rede' });
        },
      },
    };
    expect(renderEnvio(await enviarAprovadas(base))).toContain('pode ter saído');
    expect((await enviarAprovadas(base)).pendentes).toHaveLength(1);
    expect(envios).toBe(1);
  });

  it('ENVIO-001: envio interrompido fica pendente de verificação e só sai de novo com --liberar', async () => {
    const s = new InMemoryStore();
    await s.outbox.registrar(msg({ status: 'aprovada' }));
    const base = { store: s, cadastro: CADASTRO, hoje: DATA, agora: () => new Date('2026-11-28T11:00:00Z'), usuario: 'g', confirmar: true };
    // O processo "cai" durante o envio (a exceção escapa antes de gravar "enviada").
    await expect(enviarAprovadas({ ...base, canal: { send: () => Promise.reject(new Error('queda')) } })).rejects.toThrow('queda');
    let envios = 0;
    const canal = {
      send: () => {
        envios++;
        return Promise.resolve({ ok: true as const, externaId: 'z9' });
      },
    };
    const pendente = await enviarAprovadas({ ...base, canal });
    expect(pendente.pendentes).toEqual([{ id: 'm1', destinatario: '201' }]);
    expect(envios).toBe(0);
    const previa = await enviarAprovadas({ ...base, confirmar: false, canal });
    expect(previa.pendentes).toHaveLength(1);
    const liberado = await enviarAprovadas({ ...base, canal, liberar: ['m1'] });
    expect(liberado.enviadas).toEqual([{ id: 'm1', destinatario: '201' }]);
    expect(envios).toBe(1);
    expect((await s.outbox.obter('m1'))?.status).toBe('enviada');
    expect((await s.auditoria.listar()).some((a) => a.acao === 'liberar_envio')).toBe(true);
    expect(await s.kv.obter(chaveEnviando('m1'))).toBe(false);
  });

  it('falha respondida pelo canal não deixa marcador (pode reenviar)', async () => {
    const s = new InMemoryStore();
    await s.outbox.registrar(msg({ status: 'aprovada' }));
    await enviarAprovadas({
      store: s,
      canal: { send: () => Promise.resolve({ ok: false, motivo: 'retentavel', erro: 'HTTP 500' }) },
      cadastro: CADASTRO,
      hoje: DATA,
      agora: () => new Date('2026-11-28T11:00:00Z'),
      usuario: 'g',
      confirmar: true,
    });
    expect(await s.kv.obter(chaveEnviando('m1'))).toBe(false);
  });

  it('avancarStatus percorre enviada → entregue → lida e aceita falha', () => {
    expect(avancarStatus(msg({ status: 'enviada' }), 'lida').status).toBe('lida');
    expect(avancarStatus(msg({ status: 'lida' }), 'entregue').status).toBe('lida');
    expect(avancarStatus(msg({ status: 'entregue' }), 'falhou').status).toBe('falhou');
    expect(avancarStatus(msg({ status: 'lida' }), 'falhou').status).toBe('lida');
  });
});

describe('discordâncias antigas (Story 2.12)', () => {
  it('busca o argumento no evento da resposta quando a abertura não o repete', async () => {
    const s = new InMemoryStore();
    await s.estado.salvar({ itemTipo: 'solicitacao', itemId: '1', vezesCobrado: 1, ultimaCobrancaEm: DATA, discordanciaAberta: true });
    const base = { em: '2026-11-28T11:00:00Z', quem: '201', mensagemId: 'm1' };
    await s.auditoria.registrar({ ...base, acao: 'resposta', detalhe: 'discorda: não é meu' });
    await s.auditoria.registrar({ ...base, acao: 'discordancia_aberta', itemTipo: 'solicitacao', itemId: '1' });
    expect((await listarDiscordancias(s))[0]?.argumento).toBe('discorda: não é meu');
  });
});

describe('instanteSaoPaulo', () => {
  it('data sem fuso é horário de São Paulo, independentemente do fuso da máquina', () => {
    expect(new Date(instanteSaoPaulo('2026-11-28T10:30:00')).toISOString()).toBe('2026-11-28T13:30:00.000Z');
    expect(new Date(instanteSaoPaulo('2026-11-28 10:30:00')).toISOString()).toBe('2026-11-28T13:30:00.000Z');
    expect(new Date(instanteSaoPaulo('2026-11-28')).toISOString()).toBe('2026-11-28T03:00:00.000Z');
    expect(new Date(instanteSaoPaulo('2026-11-28T10:30:00Z')).toISOString()).toBe('2026-11-28T10:30:00.000Z');
    expect(new Date(instanteSaoPaulo('2026-11-28T10:30:00-02:00')).toISOString()).toBe('2026-11-28T12:30:00.000Z');
  });
});

describe('textos da conferência (AC 4)', () => {
  const item = (n: number) => ({ decisaoId: `r:solicitacao:${n}`, itemTipo: 'solicitacao' as const, itemId: String(n), situacao: 'igual' as const, empresa: `Empresa ${n}`, titulo: `Título ${n}`, assunto: `Título ${n}`, passo: null });

  it('retorno lista até 4 itens, agradece o andamento e abre a porta para discordar', () => {
    const t = corpoRetorno('Ana Souza', [1, 2, 3, 4, 5].map(item), 2);
    expect(t).toMatch(/^\*Oi, Ana!\*\nDe manhã te mandei as pendências, não tive retorno e conferi agora: \*seguem iguais\*\./);
    expect(t).toContain('*4. Empresa 4*\nTítulo 4');
    expect(t).not.toContain('Empresa 5');
    expect(t).toContain('E mais 1 pendência.');
    expect(t).toContain('Obrigado pelo andamento em 2 itens.');
    expect(t).toContain('me responda aqui com o número dele');
    expect(corpoRetorno('Bruno', [item(1)], 0)).toContain('a pendência, não tive retorno e conferi agora: *segue igual*.');
  });

  it('QA-11: o retorno reconhece quem respondeu e pede apoio a quem não é responsável', () => {
    expect(corpoRetorno('Ana', [item(1)], 0, 4, { respondeu: true })).toContain('Obrigado pela resposta!');
    expect(corpoRetorno('Ana', [item(1)], 0, 4, { respondeu: true })).not.toContain('não tive retorno');
    expect(corpoRetorno('Líder', [item(1)], 0, 4, { apoio: true })).toContain('*Consegue apoiar hoje?*');
  });

  it('reconhecimento no singular e no plural', () => {
    expect(corpoReconhecimento('Paula Lima', 1)).toBe('*Oi, Paula!*\nConferi e vi movimentação na sua pendência de hoje. Obrigado!');
    expect(corpoReconhecimento('Paula Lima', 6)).toBe('*Oi, Paula!*\nConferi e vi movimentação nas suas 6 pendências de hoje. Obrigado!');
  });
});
