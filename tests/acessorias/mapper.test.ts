import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AcessoriasMappingError } from '#src/acessorias/errors.js';
import {
  anexarDetalhe,
  contextoUsuarios,
  idBruto,
  mapColaborador,
  mapDepartamento,
  mapEmpresa,
  mapEntregas,
  mapProcesso,
  mapSolicitacao,
  resumoBruto,
} from '#src/acessorias/mapper.js';

function fixture(nome: string): unknown[] {
  const url = new URL(`../fixtures/acessorias/${nome}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8')) as unknown[];
}

const stubMask = (t: string): string => t.replace(/senha:\s*\S+/gi, 'senha: [REDACTED]');
const usuarios = contextoUsuarios(fixture('users'));

describe('mapper sobre as fixtures (formato real)', () => {
  it('users → Colaborador sem WhatsApp, departamento ou líder (a API não informa)', () => {
    const [ana, , carla] = fixture('users').map(mapColaborador);
    expect(ana).toEqual({
      id: '101',
      acessorias_user_id: '101',
      nome: 'Ana Fictícia',
      email: 'ana@exemplo.invalid',
      whatsapp: null,
      departamento_id: null,
      lider_id: null,
      modo_envio: 'sombra',
    });
    expect(carla?.email).toBeNull();
  });

  it('departments → Departamento', () => {
    expect(fixture('departments').map(mapDepartamento)).toEqual([
      { id: '10', acessorias_id: '10', nome: 'Fiscal', lider_id: null },
      { id: '20', acessorias_id: '20', nome: 'Pessoal', lider_id: null },
    ]);
  });

  it('companies → Empresa (primeiro contato com celular, opt_out falso)', () => {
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
    expect(oficina).toMatchObject({ ativa: false, regime: null, contato_whatsapp: null });
    expect(mapEmpresa({ ID: '1', Identificador: 'x', Razao: 'Y' }).ativa).toBe(true);
  });

  it('requests → responsáveis ativos, comentários achatados, ordenados, com autor pelo nome', () => {
    const [extrato, alteracao] = fixture('requests').map((r) => mapSolicitacao(r, stubMask, usuarios));
    // 102 é inativo: ficam só os ativos (101).
    expect(extrato?.solicitacao).toEqual({
      id: '9001',
      acessorias_id: '9001',
      empresa_id: '501',
      titulo: 'Envio do extrato bancário',
      responsavel_id: '101',
      responsaveis_ids: ['101'],
      prazo: '2026-11-20',
      status: 'Nova',
      atualizado_em: '2026-11-22T10:00:00',
    });
    expect(extrato?.interacoes).toEqual([
      {
        id: '9001-1',
        solicitacao_id: '9001',
        autor_id: null,
        texto_mascarado: 'Aguardando cliente enviar o extrato.',
        criado_em: '2026-11-21T09:15:00',
      },
      {
        id: '9001-2',
        solicitacao_id: '9001',
        autor_id: '101',
        texto_mascarado: 'Cliente mandou senha: [REDACTED] do portal',
        criado_em: '2026-11-22T10:00:00',
      },
    ]);
    // Sem ativo, a lista inteira; sem detalhe, sem comentários.
    expect(alteracao?.solicitacao).toMatchObject({ responsavel_id: '102', prazo: null });
    expect(alteracao?.interacoes).toEqual([]);
  });

  it('solicitação sem responsáveis e sem contexto de usuários', () => {
    expect(mapSolicitacao({ SolID: '1' }, stubMask).solicitacao.responsavel_id).toBeNull();
    expect(mapSolicitacao({ SolID: '1', SolOfficeRespID: ['', '7'] }, stubMask).solicitacao.responsavel_id).toBe('7');
  });

  it('todos os responsáveis ativos, sem repetição (Story 2.10)', () => {
    const ativos = contextoUsuarios([
      { id: '1', nome: 'A', status: 'Ativo' },
      { id: '2', nome: 'B', status: 'Inativo' },
      { id: '3', nome: 'C', status: 'Ativo' },
    ]);
    const r = mapSolicitacao({ SolID: '1', SolOfficeRespID: ['3', '2', '1', '3'] }, stubMask, ativos);
    expect(r.solicitacao).toMatchObject({ responsavel_id: '3', responsaveis_ids: ['3', '1'] });
  });

  it('nomes repetidos entre usuários deixam o autor sem identificação', () => {
    const repetidos = contextoUsuarios([{ id: '1', nome: 'José Silva' }, { id: '2', nome: 'jose  silva' }, null, { nome: 'sem id' }]);
    const r = mapSolicitacao(
      { SolID: '1', SolInteracoes: [[{ CmtUsuario: 'José Silva', CmtDH: '20/11/2026 10:00', CmtText: 'oi' }]] },
      stubMask,
      repetidos,
    );
    expect(r.interacoes[0]?.autor_id).toBeNull();
  });

  it('processes → Processo com o primeiro passo pendente', () => {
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

  it('deliveries → uma Entrega por item de cada empresa', () => {
    const entregas = fixture('deliveries').flatMap(mapEntregas);
    expect(entregas).toEqual([
      { id: '3001', acessorias_id: '3001', empresa_id: '501', obrigacao: 'DAS', tipo: 'O', vencimento: '2026-12-20', situacao: 'Pendente', responsavel_id: '101' },
      { id: '3002', acessorias_id: '3002', empresa_id: '502', obrigacao: 'DCTFWeb', tipo: 'O', vencimento: null, situacao: 'Ent. antecipada', responsavel_id: null },
    ]);
    expect(() => mapEntregas({ ID: '1', Entregas: [{ Nome: 'sem config' }] })).toThrow(AcessoriasMappingError);
  });

  it('detalhe: id, resumo e anexo do campo que só vem no detalhe', () => {
    expect(idBruto('requests', { SolID: '5' })).toBe('5');
    expect(idBruto('processes', null)).toBeNull();
    expect(resumoBruto('processes', { ProcStatus: 'Em andamento', ProcConclusao: '01/11/2026' })).toEqual({
      status: 'Em andamento',
      prazo: '2026-11-01',
    });
    expect(resumoBruto('requests', {})).toEqual({ status: '', prazo: null });
    expect(anexarDetalhe('processes', { ProcID: '1' }, { ProcPassos: [], outro: 1 })).toEqual({ ProcID: '1', ProcPassos: [] });
    expect(() => anexarDetalhe('requests', { SolID: '1' }, {})).toThrow('SolInteracoes');
  });
});

describe('mapper: erros', () => {
  it('registro que não é objeto, ID ausente, lista com tipo errado e comentário sem data', () => {
    expect(() => mapColaborador([])).toThrow(AcessoriasMappingError);
    expect(() => mapColaborador({ nome: 'x' })).toThrow('campo "id"');
    expect(() => mapProcesso({})).toThrow('ProcID');
    expect(() => mapSolicitacao({ SolID: '1', SolInteracoes: 'x' }, stubMask)).toThrow('não é uma lista');
    expect(() => mapSolicitacao({ SolID: '1', SolInteracoes: [['x']] }, stubMask)).toThrow(AcessoriasMappingError);
    expect(() => mapSolicitacao({ SolID: '1', SolInteracoes: [[{ CmtText: 'x' }]] }, stubMask)).toThrow('CmtDH');
  });
});
