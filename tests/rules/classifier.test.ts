import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Colaborador, Interacao } from '#src/domain/index.js';
import { HeuristicCommentClassifier, normalizarTexto, validarRegras } from '#src/rules/index.js';

const regras = validarRegras(JSON.parse(readFileSync(new URL('../../rules/regras.v1.json', import.meta.url), 'utf8')));

function colab(id: string, nome: string): Colaborador {
  return {
    id,
    acessorias_user_id: id,
    nome,
    email: null,
    whatsapp: null,
    departamento_id: null,
    lider_id: null,
    modo_envio: 'sombra',
  };
}

const colaboradores = [
  colab('101', 'Ana Fictícia'),
  colab('102', 'Bruno Fictício'),
  colab('103', 'José Silva'),
  colab('104', 'José Souza'),
];
const classificador = new HeuristicCommentClassifier(regras, colaboradores);

function int(id: string, texto: string, criado = '2026-11-20T10:00:00', autor = '101'): Interacao {
  return { id, solicitacao_id: '1', autor_id: autor, texto_mascarado: texto, criado_em: criado };
}

describe('normalizarTexto', () => {
  it('remove acentos, caixa e espaços extras', () => {
    expect(normalizarTexto('  Órgão   PÚBLICO\tJunta ')).toBe('orgao publico junta');
  });
});

describe('HeuristicCommentClassifier (AC 2 e 3)', () => {
  it.each([
    ['Aguardando cliente enviar o extrato', 'depende_cliente'],
    ['O CLIENTE AINDA NÃO ENVIOU a folha', 'depende_cliente'],
    ['Pendente com o cliente', 'depende_cliente'],
    ['Protocolo 123456 na Receita Federal', 'orgao_publico_protocolo'],
    ['Pedido protocolado na prefeitura', 'orgao_publico_protocolo'],
    ['Aguardando Bruno Fictício conferir', 'depende_colega'],
    ['Esperando o Bruno liberar', 'depende_colega'],
    ['Depende da Ana assinar', null],
    ['Aguardando José revisar', null],
    ['Aguardando José Souza revisar', 'depende_colega'],
    ['Aguardando Zé Ninguém revisar', null],
    ['Bruno vai olhar amanhã', null],
    ['Protocolo enviado ao cliente por e-mail', null],
    ['Liguei na Junta Comercial', null],
    ['Tudo certo, finalizando', null],
    ['Clientela aguardando', null],
  ])('%j → %j', (texto, esperado) => {
    expect(classificador.classificar([int('1', texto)]).situacao_sugerida).toBe(esperado);
  });

  it('colega citado pelo próprio autor não conta (autor excluído)', () => {
    expect(classificador.classificar([int('1', 'Aguardando Ana Fictícia', undefined, '101')]).situacao_sugerida).toBeNull();
    expect(classificador.classificar([int('1', 'Aguardando Ana Fictícia', undefined, '102')])).toEqual({
      situacao_sugerida: 'depende_colega',
      quem_trava_id: '101',
      evidencias: ['1'],
    });
  });

  it('sem interações não sugere nada', () => {
    expect(classificador.classificar([])).toEqual({ situacao_sugerida: null, evidencias: [] });
  });

  it('protocolo, próxima data e evidências seguem a forma do LLM', () => {
    const r = classificador.classificar([
      int('a', 'Aguardando cliente', '2026-11-18T10:00:00'),
      int('b', 'Protocolo nº 2026/000123-4 na SEFAZ; previsão 05/12/2026.', '2026-11-19T10:00:00'),
      int('c', 'Cliente ainda não enviou', '2026-11-21T10:00:00'),
    ]);
    expect(r).toEqual({
      situacao_sugerida: 'orgao_publico_protocolo',
      protocolo: '2026/000123-4',
      proxima_data: '2026-12-05',
      evidencias: ['b'],
    });
  });

  it('evidências são ordenadas cronologicamente, independente da ordem de entrada', () => {
    const r = classificador.classificar([
      int('z', 'Cliente não enviou', '2026-11-22T10:00:00'),
      int('y', 'Aguardando cliente', '2026-11-20T10:00:00'),
      int('x', 'Aguardando cliente', '2026-11-20T10:00:00'),
    ]);
    expect(r.evidencias).toEqual(['x', 'y', 'z']);
  });

  it('quem trava é o colega citado mais recente', () => {
    const r = classificador.classificar([
      int('1', 'Aguardando Bruno', '2026-11-20T10:00:00'),
      int('2', 'Agora esperando José Silva', '2026-11-22T10:00:00'),
    ]);
    expect(r.quem_trava_id).toBe('103');
    expect(r.evidencias).toEqual(['1', '2']);
  });

  it('protocolo sem número e data impossível não são extraídos', () => {
    const r = classificador.classificar([int('1', 'Pedido protocolado na Junta Comercial em 31/02/2026')]);
    expect(r.situacao_sugerida).toBe('orgao_publico_protocolo');
    expect(r.protocolo).toBeUndefined();
    expect(r.proxima_data).toBeUndefined();
  });

  it('primeiro nome curto ou ambíguo não é usado como apelido', () => {
    const c = new HeuristicCommentClassifier(regras, [colab('1', 'Li Wu'), colab('2', 'Ana')]);
    expect(c.classificar([int('1', 'Aguardando Li', undefined, 'x')]).situacao_sugerida).toBeNull();
    expect(c.classificar([int('1', 'Aguardando Ana', undefined, 'x')]).quem_trava_id).toBe('2');
  });
});
