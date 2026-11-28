import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SchemaInvalidoError, regraVersaoId, validarEstado, validarRegras } from '#src/rules/index.js';

const lerJson = (rel: string): Record<string, unknown> =>
  JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8')) as Record<string, unknown>;
const regrasV1 = (): Record<string, unknown> => lerJson('../../rules/regras.v1.json');

function problemas(fn: () => unknown): string[] {
  try {
    fn();
  } catch (erro) {
    if (erro instanceof SchemaInvalidoError) return erro.problemas.map((p) => `${p.caminho}: ${p.motivo}`);
    throw erro;
  }
  throw new Error('esperava SchemaInvalidoError');
}

describe('arquivo de regras (AC 5)', () => {
  it('regras.v1.json é válido, provisório e marca a precedência como provisória', () => {
    const regras = validarRegras(regrasV1());
    expect(regras.versao).toBe('regras.v1');
    expect(regraVersaoId(regras)).toBe('regras.v1');
    expect(regras.provisorio).toBe(true);
    expect(regras.precedencia.status).toBe('provisória — confirmar com o gestor');
    expect(regras.precedencia.ordem).toEqual([
      'em_validacao',
      'sem_retorno',
      'grave',
      'orgao_publico_protocolo',
      'depende_cliente',
      'depende_colega',
      'acompanhada',
      'parada',
    ]);
    expect(regras.parametros).toEqual({ N: 3, K: 3, grave: { dias_atraso: 30 } });
    expect(regras.observacoes?.join(' ')).toContain('PROVISÓRIO');
    expect(regras.autor).not.toBe('');
    expect(regras.motivo).not.toBe('');
    expect(regras.vigente_desde).toBe('2026-11-28');
  });

  it('observacoes é opcional', () => {
    const json = regrasV1();
    delete json.observacoes;
    expect(validarRegras(json).observacoes).toBeUndefined();
  });

  it.each([[null], ['texto'], [[]], [undefined]])('raiz inválida %j é rejeitada', (json) => {
    expect(() => validarRegras(json)).toThrow(SchemaInvalidoError);
  });

  it.each(['versao', 'autor', 'motivo', 'vigente_desde', 'provisorio', 'parametros', 'status_encerrados', 'precedencia', 'palavras_chave'])(
    'campo ausente "%s" é rejeitado com caminho e motivo',
    (campo) => {
      const json = regrasV1();
      Reflect.deleteProperty(json, campo);
      expect(problemas(() => validarRegras(json)).join('\n')).toContain(`${campo}: campo ausente`);
    },
  );

  it('status_encerrados traz listas por tipo e a marca "formato não confirmado"', () => {
    const regras = validarRegras(regrasV1());
    expect(regras.status_encerrados.formato).toContain('formato não confirmado');
    expect(regras.status_encerrados.solicitacao).toContain('Concluída');
    expect(regras.status_encerrados.solicitacao).toContain('Cancelada');
    expect(regras.status_encerrados.processo).toContain('Concluído');
    expect(regras.status_encerrados.processo).toContain('Cancelado');
  });

  it('status_encerrados inválido é rejeitado com caminho e motivo', () => {
    const json = regrasV1();
    json.status_encerrados = { formato: '', solicitacao: [], processo: ['ok', 3], extra: true };
    expect(problemas(() => validarRegras(json))).toEqual([
      'status_encerrados.extra: campo desconhecido',
      'status_encerrados.formato: deve ser texto não vazio',
      'status_encerrados.solicitacao: deve ser lista não vazia de textos',
      'status_encerrados.processo: deve ser lista não vazia de textos',
    ]);
    json.status_encerrados = 'Concluída';
    expect(problemas(() => validarRegras(json))).toEqual(['status_encerrados: deve ser objeto']);
  });

  it('N negativo, K zero e grave inválido são rejeitados', () => {
    const json = regrasV1();
    json.parametros = { N: -1, K: 0, grave: { dias_atraso: 1.5 } };
    expect(problemas(() => validarRegras(json))).toEqual([
      'parametros.N: deve ser inteiro >= 1',
      'parametros.K: deve ser inteiro >= 1',
      'parametros.grave.dias_atraso: deve ser inteiro >= 1',
    ]);
  });

  it('precedência incompleta é rejeitada', () => {
    const json = regrasV1();
    json.precedencia = { status: 'provisória', ordem: ['em_validacao', 'parada'] };
    expect(problemas(() => validarRegras(json)).join('\n')).toContain('precedência incompleta, faltam: acompanhada');
  });

  it('precedência com situação desconhecida ou repetida é rejeitada', () => {
    const json = regrasV1();
    const ordem = [...(validarRegras(regrasV1()).precedencia.ordem as string[])];
    json.precedencia = { status: 'x', ordem: [...ordem, 'inventada', 'parada'] };
    const p = problemas(() => validarRegras(json)).join('\n');
    expect(p).toContain('situações desconhecidas: inventada');
    expect(p).toContain('situação repetida');
  });

  it('precedência sem lista e sem status é rejeitada', () => {
    const json = regrasV1();
    json.precedencia = { ordem: 'parada' };
    expect(problemas(() => validarRegras(json))).toEqual([
      'precedencia.status: campo ausente',
      'precedencia.ordem: deve ser lista',
    ]);
    json.precedencia = { status: 'x' };
    expect(problemas(() => validarRegras(json))).toEqual(['precedencia.ordem: campo ausente']);
  });

  it('palavras-chave vazias ou com tipo errado são rejeitadas', () => {
    const json = regrasV1();
    json.palavras_chave = { depende_cliente: [], depende_colega: [1], orgao_publico: { protocolo: ['p'] } };
    expect(problemas(() => validarRegras(json))).toEqual([
      'palavras_chave.depende_cliente: deve ser lista não vazia de textos',
      'palavras_chave.depende_colega: deve ser lista não vazia de textos',
      'palavras_chave.orgao_publico.orgaos: campo ausente',
    ]);
  });

  it('campos desconhecidos (erros de digitação) são rejeitados', () => {
    const json = regrasV1();
    json.parametro = {};
    (json.parametros as Record<string, unknown>).n = 3;
    expect(problemas(() => validarRegras(json))).toEqual([
      'regras.parametro: campo desconhecido',
      'parametros.n: campo desconhecido',
    ]);
  });

  it('tipos errados em campos simples são rejeitados', () => {
    const json = regrasV1();
    Object.assign(json, { versao: '', provisorio: 'sim', vigente_desde: '28/11/2026', observacoes: 'x' });
    expect(problemas(() => validarRegras(json))).toEqual([
      'versao: deve ser texto não vazio',
      'vigente_desde: deve ser data YYYY-MM-DD',
      'provisorio: deve ser booleano',
      'observacoes: deve ser lista não vazia de textos',
    ]);
  });

  it('mensagem de erro agrega os problemas', () => {
    const json = regrasV1();
    (json.parametros as Record<string, unknown>).N = -2;
    expect(() => validarRegras(json)).toThrow('Arquivo de regras inválido: parametros.N: deve ser inteiro >= 1');
  });
});

describe('estado.json (AC 9)', () => {
  it('fixture tests/fixtures/estado.json é válida', () => {
    const estado = validarEstado(lerJson('../fixtures/estado.json'));
    expect(estado.tamanho).toBe(3);
    expect(estado.de('solicitacao', '9001')).toEqual({
      itemTipo: 'solicitacao',
      itemId: '9001',
      vezesCobrado: 2,
      ultimaCobrancaEm: '2026-11-25',
      discordanciaAberta: false,
    });
    expect(estado.de('processo', '7001').vezesCobrado).toBe(3);
  });

  it('item sem entrada recebe o estado padrão', () => {
    expect(validarEstado({ itens: [] }).de('processo', 'x')).toEqual({
      itemTipo: 'processo',
      itemId: 'x',
      vezesCobrado: 0,
      ultimaCobrancaEm: null,
      discordanciaAberta: false,
    });
  });

  const valido = { itemTipo: 'solicitacao', itemId: '1', vezesCobrado: 0, ultimaCobrancaEm: null, discordanciaAberta: false };

  it.each(['itemTipo', 'itemId', 'vezesCobrado', 'ultimaCobrancaEm', 'discordanciaAberta'])(
    'campo ausente "%s" é rejeitado',
    (campo) => {
      const item: Record<string, unknown> = { ...valido };
      Reflect.deleteProperty(item, campo);
      expect(problemas(() => validarEstado({ itens: [item] }))).toEqual([`itens[0].${campo}: campo ausente`]);
    },
  );

  it.each([
    [{ itemTipo: 'entrega' }, 'itens[0].itemTipo: deve ser "solicitacao" ou "processo"'],
    [{ itemId: 123 }, 'itens[0].itemId: deve ser texto não vazio'],
    [{ vezesCobrado: -1 }, 'itens[0].vezesCobrado: deve ser inteiro >= 0'],
    [{ vezesCobrado: '2' }, 'itens[0].vezesCobrado: deve ser inteiro >= 0'],
    [{ ultimaCobrancaEm: '25/11/2026' }, 'itens[0].ultimaCobrancaEm: deve ser data YYYY-MM-DD ou null'],
    [{ ultimaCobrancaEm: '2026-02-30' }, 'itens[0].ultimaCobrancaEm: deve ser data YYYY-MM-DD ou null'],
    [{ discordanciaAberta: 'false' }, 'itens[0].discordanciaAberta: deve ser booleano'],
    [{ extra: 1 }, 'itens[0].extra: campo desconhecido'],
  ])('tipo errado %j é rejeitado', (alteracao, problema) => {
    expect(problemas(() => validarEstado({ itens: [{ ...valido, ...alteracao }] }))).toEqual([problema]);
  });

  it('item que não é objeto, lista ausente e raiz inválida são rejeitados', () => {
    expect(problemas(() => validarEstado({ itens: [5] }))).toEqual(['itens[0]: deve ser objeto']);
    expect(problemas(() => validarEstado({}))).toEqual(['itens: campo ausente']);
    expect(problemas(() => validarEstado({ itens: {} }))).toEqual(['itens: deve ser lista']);
    expect(problemas(() => validarEstado(null))).toEqual(['estado: deve ser objeto']);
  });

  it('item duplicado é rejeitado', () => {
    expect(problemas(() => validarEstado({ itens: [valido, valido] }))).toEqual([
      'itens[1]: item duplicado (solicitacao:1)',
    ]);
  });

  it('mensagem cita o arquivo', () => {
    expect(() => validarEstado({})).toThrow('estado.json inválido: itens: campo ausente');
  });
});
