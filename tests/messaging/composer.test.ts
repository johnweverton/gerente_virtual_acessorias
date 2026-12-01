import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Colaborador, Empresa, Interacao, Processo, Solicitacao } from '#src/domain/index.js';
import { GRAVIDADE_COBRANCA, compor, dataBr, paraMensagem, type EntradaCompositor } from '#src/messaging/index.js';
import { MARCADOR } from '#src/privacy/index.js';
import { avaliar, validarEstado, validarRegras, type ResultadoMotor } from '#src/rules/index.js';

const regras = validarRegras(JSON.parse(readFileSync(new URL('../../rules/regras.v1.json', import.meta.url), 'utf8')));
const HOJE = '2026-11-28';

function colab(id: string, nome: string, lider: string | null): Colaborador {
  return { id, acessorias_user_id: id, nome, email: null, whatsapp: null, departamento_id: '10', lider_id: lider, modo_envio: 'sombra' };
}
const colaboradores = [colab('201', 'Ana Souza', '210'), colab('202', 'Bruno Lima', '210'), colab('210', 'Fernanda Alves', null)];
const empresas: Empresa[] = [
  { id: '501', cnpj: '12.345.678/0001-90', nome: 'Padaria Pão Dourado Ltda', regime: null, ativa: true, contato_whatsapp: null, opt_out: false },
  { id: '502', cnpj: '23.456.789/0001-01', nome: 'Oficina Roda Boa ME', regime: null, ativa: true, contato_whatsapp: null, opt_out: false },
];

function sol(id: string, prazo: string | null, extra: Partial<Solicitacao> = {}): Solicitacao {
  return { id, acessorias_id: id, empresa_id: '501', titulo: `Solicitação ${id}`, responsavel_id: '201', prazo, status: 'Aberta', atualizado_em: null, ...extra };
}
function int(id: string, sid: string, criado: string, texto: string, autor = '201'): Interacao {
  return { id, solicitacao_id: sid, autor_id: autor, texto_mascarado: texto, criado_em: criado };
}

function cenario(solicitacoes: Solicitacao[], processos: Processo[] = [], interacoes: Interacao[] = [], estado: unknown = { itens: [] }) {
  const resultado: ResultadoMotor = avaliar({
    runId: 'run-teste',
    hoje: HOJE,
    regras,
    solicitacoes,
    processos,
    interacoes,
    colaboradores,
    estado: validarEstado(estado),
  });
  const entrada: EntradaCompositor = { hoje: HOJE, avaliacoes: resultado.avaliacoes, solicitacoes, processos, empresas, colaboradores };
  return { resultado, entrada, mensagens: compor(entrada) };
}

const sete = (): Solicitacao[] => [
  sol('1', '2026-11-20', { titulo: 'Envio do extrato bancário' }),
  sol('2', '2026-10-01', { titulo: 'Regularização do CNPJ', empresa_id: '502' }),
  sol('3', '2026-11-25', { titulo: 'Apuração do ICMS' }),
  sol('4', null, { titulo: 'Declaração de faturamento' }),
  sol('5', '2026-11-10', { titulo: 'Guia do Simples Nacional', empresa_id: '502' }),
  sol('6', '2026-11-27', { titulo: 'Folha de novembro' }),
  sol('7', '2026-11-01', { titulo: 'DCTFWeb de outubro' }),
];

describe('compositor por pessoa (AC 7)', () => {
  it('solicitação com vários responsáveis gera cobrança para cada um e cita todos ao líder (Story 2.10)', () => {
    const { mensagens } = cenario([sol('1', '2026-09-01', { responsaveis_ids: ['201', '202'] })]);
    const corpo = (id: string) => mensagens.find((m) => m.destinatario === id)?.corpo ?? '';
    expect(mensagens.map((m) => m.destinatario).sort()).toEqual(['201', '202', '210']);
    for (const id of ['201', '202']) expect(corpo(id)).toContain('Atraso grave; trate como prioridade');
    expect(corpo('210')).toContain('Atraso grave com Ana Souza e Bruno Lima; apoie');
  });

  it('1 item (snapshot)', () => {
    const { mensagens } = cenario([sol('1', '2026-11-20', { titulo: 'Envio do extrato bancário' })]);
    expect(mensagens).toHaveLength(1);
    expect(mensagens[0]?.corpo).toMatchSnapshot();
  });

  it('4 itens (snapshot), sem "e mais"', () => {
    const { mensagens } = cenario(sete().slice(0, 4).filter((s) => s.id !== '2').concat(sol('8', '2026-11-26', { titulo: 'Balancete' })));
    const ana = mensagens.find((m) => m.destinatario === '201');
    expect(ana?.itens).toHaveLength(4);
    expect(ana?.corpo).not.toContain('E mais');
    expect(ana?.corpo).toMatchSnapshot();
  });

  it('7 itens (snapshot): mostra 4 e "E mais 3 pendências."', () => {
    const { mensagens } = cenario(sete());
    const ana = mensagens.find((m) => m.destinatario === '201');
    expect(ana?.itens).toHaveLength(7);
    expect(ana?.corpo).toContain('E mais 3 pendências.');
    expect(ana?.corpo.match(/^\*\d\. /gmu)).toHaveLength(4);
    expect(ana?.decisao_ids).toHaveLength(7);
    expect(ana?.corpo).toMatchSnapshot();
  });

  it('5 itens usa o singular "E mais 1 pendência."', () => {
    const { mensagens } = cenario(sete().slice(0, 5));
    expect(mensagens.find((m) => m.destinatario === '201')?.corpo).toContain('E mais 1 pendência.');
  });

  it('ordena por gravidade (grave primeiro) e depois por mais dias de atraso', () => {
    const { mensagens } = cenario(sete());
    const ana = mensagens.find((m) => m.destinatario === '201');
    expect(ana?.itens.map((i) => [i.itemId, i.situacao, i.diasAtraso])).toEqual([
      ['2', 'grave', 58],
      ['7', 'parada', 27],
      ['5', 'parada', 18],
      ['1', 'parada', 8],
      ['3', 'parada', 3],
      ['6', 'parada', 1],
      ['4', 'parada', null],
    ]);
    expect(GRAVIDADE_COBRANCA[0]).toBe('grave');
  });

  it('grave vai ao responsável e ao líder, com ação diferente para cada um', () => {
    const { mensagens } = cenario([sol('2', '2026-10-01', { titulo: 'Regularização do CNPJ' })]);
    expect(mensagens.map((m) => m.destinatario)).toEqual(['201', '210']);
    expect(mensagens[0]?.itens[0]?.acao).toBe('atraso grave; trate como prioridade e informe o plano de conclusão até 30/11/2026.');
    expect(mensagens[1]?.itens[0]?.acao).toBe('atraso grave com Ana Souza; apoie e defina o plano de conclusão até 30/11/2026.');
    expect(mensagens[1]?.corpo).toMatch(/^\*Olá, Fernanda!\*/u);
  });

  it('sem_retorno vai ao líder e depende_colega ao colega que trava', () => {
    const { mensagens } = cenario(
      [sol('1', '2026-11-20'), sol('2', '2026-11-20')],
      [],
      [int('a', '2', '2026-11-27T09:00:00', 'Aguardando Bruno Lima conferir as notas')],
      { itens: [{ itemTipo: 'solicitacao', itemId: '1', vezesCobrado: 3, ultimaCobrancaEm: '2026-11-25', discordanciaAberta: false }] },
    );
    const porDest = Object.fromEntries(mensagens.map((m) => [m.destinatario, m.itens.map((i) => [i.itemId, i.situacao, i.acao])]));
    expect(porDest).toEqual({
      '202': [['2', 'depende_colega', 'este item depende de você; alinhe a entrega com Ana Souza até 28/11/2026.']],
      '210': [['1', 'sem_retorno', '3 cobranças sem retorno de Ana Souza; converse e registre o próximo passo até 28/11/2026.']],
    });
  });

  it('não cobra acompanhada, órgão público, em_validacao nem depende_cliente', () => {
    const { mensagens, resultado } = cenario(
      [sol('1', '2026-11-20'), sol('2', '2026-11-20'), sol('3', '2026-11-20'), sol('4', '2026-11-20')],
      [],
      [
        int('a', '1', '2026-11-27T09:00:00', 'Conferindo'),
        int('b', '2', '2026-11-20T09:00:00', 'Protocolado na Receita Federal, protocolo 123'),
        int('c', '4', '2026-11-20T09:00:00', 'Aguardando cliente enviar documentos'),
      ],
      { itens: [{ itemTipo: 'solicitacao', itemId: '3', vezesCobrado: 0, ultimaCobrancaEm: null, discordanciaAberta: true }] },
    );
    expect(resultado.avaliacoes.map((a) => a.decisao.situacao)).toEqual([
      'acompanhada',
      'orgao_publico_protocolo',
      'em_validacao',
      'depende_cliente',
    ]);
    expect(mensagens).toEqual([]);
  });

  it('processo usa matriz + passo atual como título', () => {
    const processos: Processo[] = [
      { id: '70', acessorias_id: '70', empresa_id: '502', matriz: 'Abertura de empresa', passo_atual: 'Registro na Junta', responsavel_id: '202', prazo: '2026-11-14', status: 'Em andamento' },
      { id: '71', acessorias_id: '71', empresa_id: null, matriz: '', passo_atual: null, responsavel_id: '202', prazo: '2026-11-26', status: 'Em andamento' },
    ];
    const { mensagens } = cenario([], processos);
    expect(mensagens[0]?.itens.map((i) => [i.empresa, i.titulo])).toEqual([
      ['Oficina Roda Boa ME', 'Abertura de empresa (passo: Registro na Junta)'],
      ['Sem empresa vinculada', 'Processo 71'],
    ]);
  });

  it('dados ausentes têm texto de reserva (empresa, título e destinatário desconhecidos)', () => {
    const solicitacoes = [sol('1', '2026-11-20', { titulo: '', empresa_id: '999', responsavel_id: '777' })];
    const { resultado } = cenario(solicitacoes);
    const entrada: EntradaCompositor = { hoje: HOJE, avaliacoes: resultado.avaliacoes, solicitacoes, processos: [], empresas, colaboradores };
    const [m] = compor(entrada);
    expect(m?.nome).toBe('777');
    expect(m?.itens[0]).toMatchObject({ empresa: 'Empresa 999', titulo: 'Solicitação 1' });
    expect(m?.corpo).toMatch(/^\*Olá, 777!\*/u);
    // Avaliação sem item correspondente na entrada.
    const orfa = compor({ ...entrada, solicitacoes: [] });
    expect(orfa[0]?.itens[0]).toMatchObject({ empresa: 'Sem empresa vinculada', titulo: 'Solicitação 1', prazo: null });
  });

  it('nomes de outros colaboradores desconhecidos usam reserva', () => {
    const { resultado, entrada } = cenario([sol('2', '2026-10-01')]);
    const semResp = compor({ ...entrada, colaboradores: [], solicitacoes: [sol('2', '2026-10-01', { responsavel_id: null })] });
    expect(semResp.map((m) => m.itens[0]?.acao)).toContain('atraso grave com o responsável; apoie e defina o plano de conclusão até 30/11/2026.');
    const semCadastro = compor({ ...entrada, colaboradores: [] });
    expect(semCadastro.map((m) => m.itens[0]?.acao)).toContain('atraso grave com colaborador 201; apoie e defina o plano de conclusão até 30/11/2026.');
    expect(resultado.avaliacoes).toHaveLength(1);
  });

  it('o corpo passa por mask (título com segredo não vaza)', () => {
    const { mensagens } = cenario([sol('1', '2026-11-20', { titulo: 'Acesso: senha: Xyz123!' })]);
    expect(mensagens[0]?.corpo).toContain(`senha: ${MARCADOR}`);
    expect(mensagens[0]?.corpo).not.toContain('Xyz123!');
  });

  it('maxItens é configurável e validado', () => {
    const { entrada } = cenario(sete());
    expect(compor({ ...entrada, maxItens: 2 }).find((m) => m.destinatario === '201')?.corpo).toContain('E mais 5 pendências.');
    expect(() => compor({ ...entrada, maxItens: 0 })).toThrow(RangeError);
  });

  it('agrupa pendências repetidas num bloco só e numera os blocos (Story 2.13)', () => {
    const repetidas = ['2026-11-20', '2026-10-20', '2026-09-20'].map((p, i) => sol(String(i + 1), p, { titulo: '.Nota fiscal *folha*' }));
    const { mensagens } = cenario([...repetidas, sol('9', '2026-11-26', { titulo: 'Balancete' })]);
    const ana = mensagens.find((m) => m.destinatario === '201');
    expect(ana?.corpo.match(/^\*\d\. /gmu)).toHaveLength(3);
    expect(ana?.numeracao.flat()).toEqual(ana?.decisao_ids);
    expect(ana?.corpo).toContain('Nota fiscal folha');
    const muitas = cenario(Array.from({ length: 6 }, (_, i) => sol(String(i + 1), `2026-11-2${i}`, { titulo: 'Folha' })));
    const m = muitas.mensagens.find((x) => x.destinatario === '201');
    expect(m?.corpo).toContain('• *6 pendências*, com 3 a 8 dias de atraso\n• Prazo mais antigo: 20/11/2026');
    expect(m?.numeracao).toHaveLength(1);
    expect(m?.corpo).not.toContain('E mais');
  });

  it('é determinístico', () => {
    expect(cenario(sete()).mensagens).toEqual(cenario(sete()).mensagens);
  });

  it('dataBr formata YYYY-MM-DD', () => {
    expect(dataBr('2026-11-28')).toBe('28/11/2026');
    expect(dataBr('2026-11-28T10:00:00')).toBe('28/11/2026');
  });
});

describe('Mensagem do outbox (AC 5, 8)', () => {
  it('guarda run_id, decisao_ids, regra_versao_id e chave de idempotência', () => {
    const { mensagens } = cenario(sete());
    const ana = mensagens.find((m) => m.destinatario === '201');
    if (ana === undefined) throw new Error('mensagem da Ana ausente');
    const m = paraMensagem(ana, { runId: 'run-teste', hoje: HOJE, regraVersaoId: 'regras.v1' });
    expect(m).toMatchObject({
      run_id: 'run-teste',
      canal: 'whatsapp',
      destinatario: '201',
      publico: 'interno',
      status: 'rascunho',
      template: null,
      enviada_em: null,
      externa_id: null,
      regra_versao_id: 'regras.v1',
    });
    expect(m.decisao_ids).toEqual(ana.decisao_ids);
    expect(m.decisao_ids.every((id) => id.startsWith('run-teste:'))).toBe(true);
    expect(m.id).toBe(`msg-${m.chave_idempotencia.slice(0, 16)}`);
    expect(m.corpo).toBe(ana.corpo);
  });

  it('mesma pessoa + data + itens → mesma chave, mesmo em outro run', () => {
    const a = cenario(sete()).mensagens[0];
    if (a === undefined) throw new Error('sem mensagem');
    const m1 = paraMensagem(a, { runId: 'r1', hoje: HOJE, regraVersaoId: 'regras.v1' });
    const m2 = paraMensagem(a, { runId: 'r2', hoje: HOJE, regraVersaoId: 'regras.v1', canal: 'teste' });
    expect(m2.chave_idempotencia).toBe(m1.chave_idempotencia);
    expect(m2.canal).toBe('teste');
    expect(paraMensagem(a, { runId: 'r1', hoje: '2026-11-29', regraVersaoId: 'regras.v1' }).chave_idempotencia).not.toBe(m1.chave_idempotencia);
  });
});
