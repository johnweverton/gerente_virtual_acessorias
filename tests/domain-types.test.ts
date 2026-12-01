import { describe, expect, expectTypeOf, it } from 'vitest';
import type {
  Colaborador,
  Decisao,
  Departamento,
  Empresa,
  Entrega,
  Interacao,
  ItemTipo,
  Mensagem,
  Processo,
  Situacao,
  Solicitacao,
  StatusMensagem,
} from '#src/domain/index.js';

describe('tipos de domínio (Arq §5 + Decisão do PO 6)', () => {
  it('Decisao nasce completa, com justificativa e item_tipo restrito', () => {
    const decisao: Decisao = {
      id: 'd1',
      run_id: 'r1',
      item_tipo: 'solicitacao',
      item_id: '10',
      situacao: 'parada',
      acao: 'cobrar motivo + próximo passo com data',
      destinatario_id: 'c1',
      regra_versao_id: 'regras@1.0.0',
      justificativa: 'atrasada e sem comentário há 5 dias',
    };
    expect(decisao.justificativa).toBeTypeOf('string');
    expectTypeOf<ItemTipo>().toEqualTypeOf<'solicitacao' | 'processo'>();
    expectTypeOf<Decisao['situacao']>().toEqualTypeOf<Situacao>();
  });

  it('Mensagem nasce com decisao_ids, regra_versao_id e chave_idempotencia', () => {
    const mensagem: Mensagem = {
      id: 'm1',
      run_id: 'r1',
      canal: 'console',
      destinatario: 'c1',
      publico: 'interno',
      corpo: 'texto',
      template: null,
      status: 'rascunho',
      enviada_em: null,
      externa_id: null,
      decisao_ids: ['d1'],
      regra_versao_id: 'regras@1.0.0',
      chave_idempotencia: 'r1:c1',
    };
    expect(mensagem.decisao_ids).toEqual(['d1']);
    expectTypeOf<Mensagem['status']>().toEqualTypeOf<StatusMensagem>();
    expectTypeOf<Mensagem['publico']>().toEqualTypeOf<'interno' | 'cliente'>();
  });

  it('entidades espelho têm exatamente os campos da Arq §5', () => {
    expectTypeOf<keyof Colaborador>().toEqualTypeOf<
      'id' | 'acessorias_user_id' | 'nome' | 'email' | 'whatsapp' | 'departamento_id' | 'lider_id' | 'modo_envio'
    >();
    expectTypeOf<keyof Departamento>().toEqualTypeOf<'id' | 'acessorias_id' | 'nome' | 'lider_id'>();
    expectTypeOf<keyof Empresa>().toEqualTypeOf<
      'id' | 'cnpj' | 'nome' | 'regime' | 'ativa' | 'contato_whatsapp' | 'opt_out'
    >();
    expectTypeOf<keyof Solicitacao>().toEqualTypeOf<
      'id' | 'acessorias_id' | 'empresa_id' | 'titulo' | 'responsavel_id' | 'responsaveis_ids' | 'prazo' | 'status' | 'atualizado_em'
    >();
    expectTypeOf<keyof Interacao>().toEqualTypeOf<
      'id' | 'solicitacao_id' | 'autor_id' | 'texto_mascarado' | 'criado_em'
    >();
    expectTypeOf<keyof Processo>().toEqualTypeOf<
      'id' | 'acessorias_id' | 'empresa_id' | 'matriz' | 'passo_atual' | 'responsavel_id' | 'prazo' | 'status'
    >();
    expectTypeOf<keyof Entrega>().toEqualTypeOf<
      'id' | 'acessorias_id' | 'empresa_id' | 'obrigacao' | 'tipo' | 'vencimento' | 'situacao' | 'responsavel_id'
    >();
    expectTypeOf<Solicitacao['prazo']>().toEqualTypeOf<string | null>();
  });
});
