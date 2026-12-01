import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Colaborador, Interacao, Processo, Solicitacao } from '#src/domain/index.js';
import {
  ACOES,
  avaliar,
  avaliarElegibilidade,
  diasEntre,
  type EntradaMotor,
  EstadoMotor,
  isElegivel,
  isEncerrado,
  itemSuspenso,
  parteData,
  validarEstado,
  validarRegras,
} from '#src/rules/index.js';

const regrasJson = (): Record<string, unknown> =>
  JSON.parse(readFileSync(new URL('../../rules/regras.v1.json', import.meta.url), 'utf8')) as Record<string, unknown>;
const regras = validarRegras(regrasJson());

const colaboradores: Colaborador[] = [
  { id: '101', acessorias_user_id: '101', nome: 'Ana Fictícia', email: null, whatsapp: null, departamento_id: '10', lider_id: '103', modo_envio: 'sombra' },
  { id: '102', acessorias_user_id: '102', nome: 'Bruno Fictício', email: null, whatsapp: null, departamento_id: null, lider_id: null, modo_envio: 'sombra' },
];

function sol(id: string, prazo: string | null, extra: Partial<Solicitacao> = {}): Solicitacao {
  return { id, acessorias_id: id, empresa_id: '501', titulo: 't', responsavel_id: '101', prazo, status: 'Aberta', atualizado_em: null, ...extra };
}
function proc(id: string, prazo: string | null): Processo {
  return { id, acessorias_id: id, empresa_id: '501', matriz: 'm', passo_atual: null, responsavel_id: '102', prazo, status: 's' };
}
function int(id: string, sid: string, criado: string, texto = 'ok'): Interacao {
  return { id, solicitacao_id: sid, autor_id: '101', texto_mascarado: texto, criado_em: criado };
}

function entrada(extra: Partial<EntradaMotor> = {}): EntradaMotor {
  return {
    runId: 'run-1',
    hoje: '2026-11-28',
    regras,
    solicitacoes: [
      sol('1', '2026-11-20'),
      sol('2', null),
      sol('3', '2026-11-28'),
      sol('4', '2026-12-01'),
      sol('5', '2026-09-01', { responsavel_id: '102' }),
      sol('6', '2026-11-27'),
    ],
    processos: [proc('70', '2026-11-10'), proc('71', '2026-12-10')],
    interacoes: [
      int('a', '1', '2026-11-27T09:00:00', 'Aguardando Bruno Fictício'),
      int('b', '2', '2026-11-20T09:00:00', 'Aguardando cliente'),
      int('c', '6', '2026-11-26T09:00:00'),
    ],
    colaboradores,
    estado: validarEstado({
      itens: [{ itemTipo: 'solicitacao', itemId: '6', vezesCobrado: 0, ultimaCobrancaEm: null, discordanciaAberta: true }],
    }),
    ...extra,
  };
}

describe('elegibilidade (AC 1)', () => {
  it.each([
    ['2026-11-27', true, 'atrasado', 1],
    [null, true, 'sem_prazo', null],
    ['2026-11-28', false, 'prazo_hoje', 0],
    ['2026-11-29', false, 'prazo_futuro', -1],
  ] as const)('prazo %j → elegível %j (%s)', (prazo, elegivel, motivo, dias) => {
    expect(avaliarElegibilidade({ prazo }, '2026-11-28')).toEqual({ elegivel, motivo, diasAtraso: dias });
    expect(isElegivel({ prazo }, '2026-11-28')).toBe(elegivel);
  });

  it.each([
    ['Concluída', null, true],
    ['concluida', '2026-11-01', true],
    ['  CANCELADA ', '2026-11-01', true],
    ['Finalizada', null, true],
    ['Aberta', null, false],
    ['', null, false],
    ['Concluída parcialmente', null, false],
  ] as const)('status %j (prazo %j) encerrado = %j', (status, prazo, encerrado) => {
    const r = avaliarElegibilidade({ prazo, status }, '2026-11-28', regras.status_encerrados.solicitacao);
    expect(r.motivo === 'encerrado').toBe(encerrado);
    expect(isEncerrado(status, regras.status_encerrados.solicitacao)).toBe(encerrado);
    if (encerrado) expect(r).toEqual({ elegivel: false, motivo: 'encerrado', diasAtraso: null });
  });

  it('sem lista de encerrados (ou sem status) nada é considerado encerrado', () => {
    expect(isElegivel({ prazo: null, status: 'Concluída' }, '2026-11-28')).toBe(true);
    expect(isEncerrado(undefined, ['Concluída'])).toBe(false);
  });

  it('hoje inválido é rejeitado', () => {
    expect(() => avaliarElegibilidade({ prazo: null }, '28/11/2026')).toThrow('Data de referência inválida');
  });
});

describe('dias corridos', () => {
  it('conta atravessando meses e rejeita datas inválidas', () => {
    expect(diasEntre('2026-10-31', '2026-11-28')).toBe(28);
    expect(diasEntre('2026-11-28', '2026-11-27')).toBe(-1);
    expect(parteData('2026-11-27T23:59:59')).toBe('2026-11-27');
    expect(() => diasEntre('lixo', '2026-11-28')).toThrow(RangeError);
    expect(() => parteData('lixo')).toThrow(RangeError);
  });
});

describe('avaliar (motor)', () => {
  it('avalia solicitações e processos elegíveis e lista os não elegíveis', () => {
    const r = avaliar(entrada());
    expect(r.regra_versao_id).toBe('regras.v1');
    expect(r.avaliacoes.map((a) => [a.decisao.item_tipo, a.decisao.item_id, a.decisao.situacao])).toEqual([
      ['solicitacao', '1', 'depende_colega'],
      ['solicitacao', '2', 'depende_cliente'],
      ['solicitacao', '5', 'grave'],
      ['solicitacao', '6', 'em_validacao'],
      ['processo', '70', 'parada'],
    ]);
    expect(r.naoElegiveis).toEqual([
      { itemTipo: 'solicitacao', itemId: '3', motivo: 'prazo_hoje' },
      { itemTipo: 'solicitacao', itemId: '4', motivo: 'prazo_futuro' },
      { itemTipo: 'processo', itemId: '71', motivo: 'prazo_futuro' },
    ]);
  });

  it('ignora solicitações e processos encerrados (concluídos/cancelados), com ou sem prazo', () => {
    const r = avaliar(
      entrada({
        solicitacoes: [
          sol('1', null, { status: 'Concluída' }),
          sol('2', '2026-09-01', { status: 'Cancelada' }),
          sol('3', null),
        ],
        processos: [{ ...proc('70', '2026-11-10'), status: 'Concluído' }, proc('71', '2026-11-10')],
        interacoes: [],
        estado: validarEstado({
          itens: [{ itemTipo: 'solicitacao', itemId: '1', vezesCobrado: 5, ultimaCobrancaEm: '2026-11-01', discordanciaAberta: false }],
        }),
      }),
    );
    expect(r.avaliacoes.map((a) => `${a.decisao.item_tipo}:${a.decisao.item_id}`)).toEqual(['solicitacao:3', 'processo:71']);
    expect(r.naoElegiveis).toEqual([
      { itemTipo: 'solicitacao', itemId: '1', motivo: 'encerrado' },
      { itemTipo: 'solicitacao', itemId: '2', motivo: 'encerrado' },
      { itemTipo: 'processo', itemId: '70', motivo: 'encerrado' },
    ]);
  });

  it('a lista de encerrados é configurável pelo arquivo de regras', () => {
    const json = regrasJson();
    json.status_encerrados = { formato: 'teste', solicitacao: ['Arquivada'], processo: ['Arquivado'] };
    const r = avaliar(
      entrada({
        regras: validarRegras(json),
        solicitacoes: [sol('1', null, { status: 'Arquivada' }), sol('2', null, { status: 'Concluída' })],
        processos: [],
        interacoes: [],
      }),
    );
    expect(r.avaliacoes.map((a) => a.decisao.item_id)).toEqual(['2']);
    expect(r.naoElegiveis).toEqual([{ itemTipo: 'solicitacao', itemId: '1', motivo: 'encerrado' }]);
  });

  it('cada Decisao grava regra_versao_id, ação da tabela e justificativa com dados e regra (AC 6)', () => {
    const [d] = avaliar(entrada()).avaliacoes.map((a) => a.decisao);
    expect(d).toEqual({
      id: 'run-1:solicitacao:1',
      run_id: 'run-1',
      item_tipo: 'solicitacao',
      item_id: '1',
      situacao: 'depende_colega',
      acao: ACOES.depende_colega,
      destinatario_id: '102',
      regra_versao_id: 'regras.v1',
      justificativa:
        'depende_colega: comentário cita colega 102 (evidências: a); solicitacao 1, prazo 2026-11-20 (8 dia(s) de atraso); ' +
        'aplicáveis por precedência: depende_colega > acompanhada > parada; destinatário(s): 102; regras regras.v1 (provisórias)',
    });
  });

  it('justificativas cobrem em_validacao, sem prazo e grave com líder', () => {
    const porId = new Map(avaliar(entrada()).avaliacoes.map((a) => [a.decisao.item_id, a]));
    expect(porId.get('6')?.decisao.justificativa).toContain('destinatário: gestor decide');
    expect(porId.get('2')?.decisao.justificativa).toContain('sem prazo');
    expect(porId.get('2')?.publico).toBe('cliente');
    // 102 não tem líder: grave vai só para o responsável.
    expect(porId.get('5')?.destinatarios).toEqual(['102']);
    expect(porId.get('70')?.decisao.justificativa).toContain('processo sem comentários próprios');
  });

  it('é determinístico: mesma entrada + regras + data → mesma saída (AC 7, NFR-1)', () => {
    const a = avaliar(entrada());
    const b = avaliar(entrada());
    expect(b).toEqual(a);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });

  it('muda de forma previsível com outra data de referência', () => {
    const r = avaliar(entrada({ hoje: '2026-12-02' }));
    expect(r.avaliacoes.map((a) => a.decisao.item_id)).toContain('4');
  });

  it('precedência é parâmetro: invertê-la muda a situação final', () => {
    const json = regrasJson();
    const ordem = [...regras.precedencia.ordem];
    const sem = ordem.filter((s) => s !== 'acompanhada');
    json.precedencia = { status: 'teste', ordem: ['acompanhada', ...sem] };
    const r = avaliar(entrada({ regras: validarRegras(json) }));
    expect(r.avaliacoes[0]?.decisao.situacao).toBe('acompanhada');
    expect(r.avaliacoes[0]?.publico).toBeNull();
  });

  it('aceita classificador injetado (interface do LLM)', () => {
    const r = avaliar(
      entrada({
        solicitacoes: [sol('1', '2026-11-20')],
        processos: [],
        interacoes: [],
        classificador: { classificar: () => ({ situacao_sugerida: 'orgao_publico_protocolo', evidencias: ['x'] }) },
      }),
    );
    expect(r.avaliacoes[0]?.decisao.situacao).toBe('orgao_publico_protocolo');
    expect(r.avaliacoes[0]?.decisao.justificativa).toContain('protocolo em órgão público (evidências: x)');
  });

  it('destinatário ausente no cadastro fica nulo e é explicado', () => {
    const r = avaliar(
      entrada({
        solicitacoes: [sol('1', '2026-11-20', { responsavel_id: null, empresa_id: null })],
        processos: [],
        interacoes: [],
        estado: validarEstado({
          itens: [{ itemTipo: 'solicitacao', itemId: '1', vezesCobrado: 3, ultimaCobrancaEm: null, discordanciaAberta: false }],
        }),
      }),
    );
    const [a] = r.avaliacoes;
    expect(a?.decisao.situacao).toBe('sem_retorno');
    expect(a?.decisao.destinatario_id).toBeNull();
    expect(a?.publico).toBeNull();
    expect(a?.decisao.justificativa).toContain('destinatário não encontrado no cadastro');
    expect(a?.decisao.justificativa).toContain('sem movimento desde a primeira cobrança');
  });

  it('com ultimaCobrancaEm nula, qualquer interação conta como movimento', () => {
    const r = avaliar(
      entrada({
        solicitacoes: [sol('1', '2026-11-20')],
        processos: [],
        interacoes: [int('a', '1', '2026-11-10T10:00:00')],
        estado: validarEstado({
          itens: [{ itemTipo: 'solicitacao', itemId: '1', vezesCobrado: 4, ultimaCobrancaEm: null, discordanciaAberta: false }],
        }),
      }),
    );
    expect(r.avaliacoes[0]?.decisao.situacao).toBe('parada');
  });

  it('responsável desconhecido não tem líder; depende_cliente sem empresa fica sem destinatário', () => {
    const r = avaliar(
      entrada({
        solicitacoes: [sol('1', '2026-09-01', { responsavel_id: '999' }), sol('2', '2026-11-20', { empresa_id: null })],
        processos: [],
        interacoes: [int('b', '2', '2026-11-27T09:00:00', 'Aguardando cliente')],
        estado: new EstadoMotor(),
      }),
    );
    expect(r.avaliacoes[0]?.destinatarios).toEqual(['999']);
    expect(r.avaliacoes[1]?.decisao.situacao).toBe('depende_cliente');
    expect(r.avaliacoes[1]?.destinatarios).toEqual([]);
    expect(r.avaliacoes[1]?.publico).toBeNull();
  });

  it('estado ausente usa o padrão; departamentos são opcionais', () => {
    const semEstado = entrada();
    Reflect.deleteProperty(semEstado, 'estado');
    const r = avaliar(semEstado);
    expect(r.avaliacoes.find((a) => a.decisao.item_id === '6')?.decisao.situacao).toBe('acompanhada');
  });

  it('cobra todos os responsáveis e escala aos líderes de cada um (Story 2.10)', () => {
    const time: Colaborador[] = [
      ...colaboradores,
      { id: '104', acessorias_user_id: '104', nome: 'Davi Fictício', email: null, whatsapp: null, departamento_id: null, lider_id: '105', modo_envio: 'sombra' },
    ];
    const varios = { responsaveis_ids: ['101', '104', '102'] };
    const r = avaliar(
      entrada({
        colaboradores: time,
        solicitacoes: [sol('1', '2026-11-20', varios), sol('2', '2026-09-01', varios), sol('3', '2026-11-20', varios)],
        processos: [],
        interacoes: [],
        estado: validarEstado({
          itens: [{ itemTipo: 'solicitacao', itemId: '3', vezesCobrado: regras.parametros.K, ultimaCobrancaEm: '2026-11-25', discordanciaAberta: false }],
        }),
      }),
    );
    expect(r.avaliacoes.map((a) => [a.decisao.situacao, a.destinatarios])).toEqual([
      ['parada', ['101', '104', '102']],
      ['grave', ['101', '104', '102', '103', '105']],
      ['sem_retorno', ['103', '105']],
    ]);
  });

  it('rejeita runId vazio e hoje inválido', () => {
    expect(() => avaliar(entrada({ runId: ' ' }))).toThrow('runId é obrigatório');
    expect(() => avaliar(entrada({ hoje: '2026-02-30' }))).toThrow('Data de referência inválida');
  });

  it('não muta a entrada', () => {
    const e = entrada();
    const copia = JSON.stringify(e);
    avaliar(e);
    expect(JSON.stringify(e)).toBe(copia);
  });
});

describe('dispensa aceita pelo gestor (Story 2.11)', () => {
  it('item fica suspenso enquanto a dispensa vale', () => {
    const base = { itemTipo: 'processo' as const, itemId: '1', vezesCobrado: 0, ultimaCobrancaEm: null, discordanciaAberta: false };
    expect(itemSuspenso(base, '2026-12-01')).toBe(false);
    expect(itemSuspenso({ ...base, dispensa: { ate: null } }, '2030-01-01')).toBe(true);
    expect(itemSuspenso({ ...base, dispensa: { ate: '2026-12-01' } }, '2026-12-01')).toBe(true);
    expect(itemSuspenso({ ...base, dispensa: { ate: '2026-12-01' } }, '2026-12-02')).toBe(false);
    expect(validarEstado({ itens: [{ ...base, dispensa: { ate: null } }] }).de('processo', '1').dispensa).toEqual({ ate: null });
    expect(() => validarEstado({ itens: [{ ...base, dispensa: { ate: 'x' } }] })).toThrow('dispensa.ate');
  });
});
