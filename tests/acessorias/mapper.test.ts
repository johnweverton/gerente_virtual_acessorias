import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AcessoriasMappingError } from '#src/acessorias/errors.js';
import {
  mapColaborador,
  mapDepartamento,
  mapEmpresa,
  mapEntrega,
  mapInteracao,
  mapProcesso,
  mapSolicitacao,
} from '#src/acessorias/mapper.js';

function fixture(nome: string): unknown[] {
  const url = new URL(`../fixtures/acessorias/${nome}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8')) as unknown[];
}

const stubMask = (t: string): string => t.replace(/senha:\s*\S+/gi, 'senha: [REDACTED]');

describe('mapper: marca de formato não confirmado', () => {
  it('cabeçalho do mapper e README das fixtures trazem a marca', () => {
    const mapper = readFileSync(new URL('../../src/acessorias/mapper.ts', import.meta.url), 'utf8');
    expect(mapper.slice(0, 300)).toContain('FORMATO NÃO CONFIRMADO COM DADO REAL');
    const readme = readFileSync(new URL('../fixtures/acessorias/README.md', import.meta.url), 'utf8');
    expect(readme.toLowerCase()).toContain('formato não confirmado com dado real');
  });
});

describe('mapper sobre as fixtures', () => {
  it('users → Colaborador', () => {
    const [ana, bruno, carla] = fixture('users').map(mapColaborador);
    expect(ana).toEqual({
      id: '101',
      acessorias_user_id: '101',
      nome: 'Ana Fictícia',
      email: 'ana@exemplo.invalid',
      whatsapp: '5511900000001',
      departamento_id: '10',
      lider_id: '103',
      modo_envio: 'sombra',
    });
    expect(bruno?.whatsapp).toBeNull();
    expect(carla?.lider_id).toBeNull();
  });

  it('departments → Departamento', () => {
    expect(fixture('departments').map(mapDepartamento)).toEqual([
      { id: '10', acessorias_id: '10', nome: 'Fiscal', lider_id: '103' },
      { id: '20', acessorias_id: '20', nome: 'Pessoal', lider_id: null },
    ]);
  });

  it('companies → Empresa (primeiro contato com WhatsApp, opt_out falso)', () => {
    const [padaria, oficina] = fixture('companies').map(mapEmpresa);
    expect(padaria).toEqual({
      id: '501',
      cnpj: '00.000.000/0001-91',
      nome: 'Padaria Exemplo Ltda',
      regime: 'Simples Nacional',
      ativa: true,
      contato_whatsapp: '5511911110000',
      opt_out: false,
    });
    expect(oficina).toMatchObject({ regime: null, ativa: false, contato_whatsapp: null });
  });

  it('requests → Solicitacao + Interacao com datas normalizadas e texto mascarado', () => {
    const [primeira, segunda] = fixture('requests').map((r) => mapSolicitacao(r, stubMask));
    expect(primeira?.solicitacao).toEqual({
      id: '9001',
      acessorias_id: '9001',
      empresa_id: '501',
      titulo: 'Envio do extrato bancário',
      responsavel_id: '101',
      prazo: '2026-11-20',
      status: 'Aberta',
      atualizado_em: '2026-11-21T09:15:00',
    });
    expect(primeira?.interacoes).toEqual([
      {
        id: '1',
        solicitacao_id: '9001',
        autor_id: '101',
        texto_mascarado: 'Aguardando cliente enviar o extrato.',
        criado_em: '2026-11-21T09:15:00',
      },
      {
        id: '2',
        solicitacao_id: '9001',
        autor_id: '101',
        texto_mascarado: 'Cliente mandou senha: [REDACTED] do portal',
        criado_em: '2026-11-22T10:00:00',
      },
    ]);
    expect(JSON.stringify(primeira)).not.toContain('segredo123');
    expect(segunda?.solicitacao.prazo).toBeNull();
    expect(segunda?.interacoes).toEqual([]);
  });

  it('processes → Processo (data impossível vira sem prazo)', () => {
    const [abertura, encerramento] = fixture('processes').map(mapProcesso);
    expect(abertura).toEqual({
      id: '7001',
      acessorias_id: '7001',
      empresa_id: '501',
      matriz: 'Abertura de empresa',
      passo_atual: 'Registro na Junta',
      responsavel_id: '102',
      prazo: '2026-11-15',
      status: 'Em andamento',
    });
    expect(encerramento).toMatchObject({ passo_atual: null, prazo: null });
  });

  it('deliveries → Entrega (somente leitura)', () => {
    const [das, dctf] = fixture('deliveries').map(mapEntrega);
    expect(das).toEqual({
      id: '3001',
      acessorias_id: '3001',
      empresa_id: '501',
      obrigacao: 'DAS',
      tipo: 'Guia',
      vencimento: '2026-12-20',
      situacao: 'Pendente',
      responsavel_id: '101',
    });
    expect(dctf).toMatchObject({ tipo: null, vencimento: null, responsavel_id: null });
  });
});

describe('mapper: erros e bordas', () => {
  it.each([[null], ['texto'], [[1, 2]], [42]])('registro que não é objeto (%j) é rejeitado', (raw) => {
    expect(() => mapColaborador(raw)).toThrow(AcessoriasMappingError);
  });

  it('id ausente é rejeitado com recurso e campo', () => {
    expect(() => mapProcesso({ ProcMatriz: 'X' })).toThrow('Mapeamento de processes: campo "ProcID" ausente ou vazio.');
  });

  it('nome obrigatório vazio é rejeitado', () => {
    expect(() => mapDepartamento({ DepID: 1, DepNome: '  ' })).toThrow(AcessoriasMappingError);
    expect(() => mapEmpresa({ EmpID: 1, EmpNome: 'X' })).toThrow('EmpCNPJ');
  });

  it('SolInteracoes que não é lista é rejeitado', () => {
    expect(() => mapSolicitacao({ SolID: 1, SolInteracoes: 'x' }, stubMask)).toThrow('não é uma lista');
  });

  it('SolInteracoes ausente e campos opcionais vazios viram valores neutros', () => {
    expect(mapSolicitacao({ SolID: 1 }, stubMask)).toEqual({
      solicitacao: {
        id: '1',
        acessorias_id: '1',
        empresa_id: null,
        titulo: '',
        responsavel_id: null,
        prazo: null,
        status: '',
        atualizado_em: null,
      },
      interacoes: [],
    });
  });

  it('interação sem data válida é rejeitada; texto ausente vira vazio mascarado', () => {
    expect(() => mapInteracao({ IntID: 1, IntData: 'ontem' }, '9', stubMask)).toThrow('IntData');
    expect(mapInteracao({ IntID: 1, IntData: '2026-11-01' }, '9', stubMask).texto_mascarado).toBe('');
  });

  it('mask é sempre aplicado ao texto da interação', () => {
    const calls: string[] = [];
    mapInteracao({ IntID: 1, IntTexto: 'abc', IntData: '2026-11-01' }, '9', (t) => {
      calls.push(t);
      return 'X';
    });
    expect(calls).toEqual(['abc']);
  });

  it.each([
    [true, true],
    [false, false],
    [1, true],
    [0, false],
    ['Sim', true],
    ['não', false],
    ['talvez', true],
    [undefined, true],
  ])('EmpAtiva %j → %j', (valor, esperado) => {
    expect(mapEmpresa({ EmpID: 1, EmpCNPJ: 'c', EmpNome: 'n', EmpAtiva: valor }).ativa).toBe(esperado);
  });

  it('contacts com itens inválidos são ignorados', () => {
    const e = mapEmpresa({ EmpID: 1, EmpCNPJ: 'c', EmpNome: 'n', contacts: [null, 'x', { ConWhatsApp: 5511 }] });
    expect(e.contato_whatsapp).toBe('5511');
  });
});
