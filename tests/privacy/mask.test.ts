import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  COMPRIMENTO_MINIMO_CHAVE,
  MARCADOR,
  PADROES_PADRAO,
  cpfValido,
  criarMask,
  mask,
  mensagemDeErroMascarada,
  padraoChaveApi,
  paraTextoMascarado,
  solicitacaoMascarada,
} from '#src/privacy/index.js';
import { SEGREDOS_PLANTADOS, encontrarSegredos, expectSemSegredos } from '../helpers/secret-scan.js';

const R = MARCADOR;

describe('mask: positivos (AC 1, 2)', () => {
  it.each([
    ['senha: abc123', `senha: ${R}`],
    ['Senha:abc123 do portal', `Senha:${R} do portal`],
    ['senha = abc123', `senha = ${R}`],
    ['SENHA=Xy!9', `SENHA=${R}`],
    ['password: hunter2', `password: ${R}`],
    ['pwd=qwe', `pwd=${R}`],
    ['A senha do portal: Pr0t@l e o resto', `A senha do portal: ${R} e o resto`],
    ['login: joao.silva senha: abc123', `login: ${R} senha: ${R}`],
    ['usuário=maria; senha=1234', `usuário=${R}; senha=${R}`],
    ['Login e senha: joao / Abc123 enviados', `Login e senha: ${R} enviados`],
    ['login/senha: joao/Abc123', `login/senha: ${R}`],
    ['Authorization: Bearer abc.def-ghi_jkl==', `Authorization: ${R}`.replace(R, `Bearer ${R}`)],
    ['bearer tok123', `bearer ${R}`],
    ['chave: a1b2c3d4e5f6a7b8c9d0e1f2a3b4', `chave: ${R}`],
    [['sk', 'live', '51HAbcdEfGhIjKlMnOpQrStUv fim'].join('_'), `${R} fim`],
    ['CPF 111.444.777-35 do sócio', `CPF ${R} do sócio`],
    ['CPF 123.456.789-00 (formatado, mesmo com DV inválido)', `CPF ${R} (formatado, mesmo com DV inválido)`],
    ['cpf 12345678909.', `cpf ${R}.`],
    ['(12345678909)', `(${R})`],
  ])('%j → %j', (entrada, esperado) => {
    expect(mask(entrada)).toBe(esperado);
  });

  it.each([
    // SEC-001: pontuação e fechamento que pertencem ao texto continuam na saída.
    ['Guia do Simples Nacional (senha do portal: abc123)', `Guia do Simples Nacional (senha do portal: ${R})`],
    ['Guia (senha do portal: Simples#Fict2026)', `Guia (senha do portal: ${R})`],
    ['[senha: abc123]', `[senha: ${R}]`],
    ['{senha: abc123}', `{senha: ${R}}`],
    ['senha: abc123, enviar', `senha: ${R}, enviar`],
    ['senha: abc123.', `senha: ${R}.`],
    ['senha: abc123; login ok', `senha: ${R}; login ok`],
    ['(senha: abc123).', `(senha: ${R}).`],
    ['senha: ab.c1,2;3 fim', `senha: ${R} fim`],
    ['senha: abc123) sem abertura', `senha: ${R} sem abertura`],
    ['(login: joao senha: x1)', `(login: ${R} senha: ${R})`],
    ['Login e senha: joao / Abc123.', `Login e senha: ${R}.`],
    ['(Login e senha: joao / Abc123)', `(Login e senha: ${R})`],
    ['token Bearer abc.def.', `token Bearer ${R}.`],
    // SEC-002: valor entre aspas é mascarado por inteiro.
    ['senha: "minha senha"', `senha: ${R}`],
    ["senha = 'minha senha secreta' ok", `senha = ${R} ok`],
    ['password: “duas palavras”.', `password: ${R}.`],
    ['(senha do portal: "Girassol Ventania 88")', `(senha do portal: ${R})`],
    // SEC-003: separador verbal quando o valor parece segredo.
    ['a senha do portal é Xyz@2026', `a senha do portal é ${R}`],
    ['A senha é 123456.', `A senha é ${R}.`],
    ['senha eh "abc def"', `senha eh ${R}`],
  ])('delimita o valor: %j → %j', (entrada, esperado) => {
    expect(mask(entrada)).toBe(esperado);
  });

  it('mascara vários segredos no mesmo texto e preserva o restante', () => {
    const t = 'Oi! senha: a1 e token Bearer xyz; CPF 111.444.777-35. Obrigado.';
    expect(mask(t)).toBe(`Oi! senha: ${R} e token Bearer ${R}; CPF ${R}. Obrigado.`);
  });

  it('preserva quebras de linha e mascara por linha', () => {
    const t = 'login: ana\nsenha: x1\nlogin: bob sem credencial';
    expect(mask(t)).toBe(`login: ana\nsenha: ${R}\nlogin: bob sem credencial`);
  });
});

describe('mask: credencial rotulada curta (ressalva do QA)', () => {
  it.each([
    ['api_key=abc12345', `api_key=${R}`],
    ['apikey: Zx9kLm22', `apikey: ${R}`],
    ['token: xyz98765, ok', `token: ${R}, ok`],
    ['access_token = q1w2e3r4t5', `access_token = ${R}`],
    ['client_secret: "s3cr3t de teste"', `client_secret: ${R}`],
    ['chave de api: k3y-portal-01.', `chave de api: ${R}.`],
    ['(token: tk9988aa)', `(token: ${R})`],
  ])('mascara %j', (entrada, esperado) => {
    expect(mask(entrada)).toBe(esperado);
  });

  it.each([
    'token: expirado',
    'token: 12345678',
    'token: abc1',
    'o token foi renovado ontem',
    'api_key=',
  ])('não mascara %j', (texto) => {
    expect(mask(texto)).toBe(texto);
  });

  it('é idempotente', () => {
    const uma = mask('api_key=abc12345 e token: xyz98765');
    expect(mask(uma)).toBe(uma);
  });
});

describe('mask: negativos (AC 3)', () => {
  it.each([
    'Cliente enviou o extrato de outubro.',
    'Protocolo 2026.11.000123 na Receita Federal',
    'protocolo nº 123456789012345',
    'Protocolo: 20261128000001',
    'CNPJ 12.345.678/0001-90',
    'CNPJ 12345678000190',
    'Vencimento em 28/11/2026 e 2026-11-28',
    'Valor R$ 3.250,00 e R$ 1.234.567,89',
    'Telefone 5511900000001',
    'Número 12345678901 com DV inválido',
    '11111111111',
    'Senha errada, pedi para o cliente resetar',
    'Esqueci a senha',
    'A senha é obrigatória para emitir a guia',
    'a senha é a mesma do ano passado',
    'Senha é inválida! Pedi outra.',
    'login do portal está bloqueado',
    'Superintendência Regional da Receita Federal',
    'Bearer',
    'abcdefghijklmnopqrstuvwxyzabcdef (só letras, sem dígito)',
    '',
  ])('%j não é alterado', (texto) => {
    expect(mask(texto)).toBe(texto);
  });
});

describe('mask: propriedades', () => {
  it.each([
    'senha: abc123',
    'login: joao senha: x',
    'Login e senha: joao / Abc123',
    'Bearer abc',
    '(senha do portal: abc123)',
    '[senha: abc123]',
    'senha: "minha senha"',
    'a senha do portal é Xyz@2026',
    'CPF 111.444.777-35 e 12345678909',
    'chave a1b2c3d4e5f6a7b8c9d0e1f2a3b4',
    'texto comum',
  ])('é idempotente: mask(mask(%j)) === mask(%j)', (t) => {
    expect(mask(mask(t))).toBe(mask(t));
  });

  it('é determinística e não sofre efeito de lastIndex entre chamadas', () => {
    const t = 'senha: a1 senha: b2';
    expect(mask(t)).toBe(`senha: ${R} senha: ${R}`);
    expect(mask(t)).toBe(mask(t));
  });

  it('não tem backtracking catastrófico em entradas longas', () => {
    const grandes = [
      'a'.repeat(50_000),
      `senha ${'x '.repeat(20_000)}`,
      `login: ${'y'.repeat(20_000)} ${'z '.repeat(10_000)}`,
      '1'.repeat(50_000),
      `${'ab1-'.repeat(10_000)}!`,
      `Bearer ${'-'.repeat(50_000)}`,
    ];
    const inicio = performance.now();
    for (const g of grandes) mask(g);
    // Folga para máquina sob carga; backtracking catastrófico passa muito deste limite.
    expect(performance.now() - inicio).toBeLessThan(10_000);
  }, 30_000);
});

describe('configuração (AC 1)', () => {
  it('aceita padrões extras e marcador próprio', () => {
    const m = criarMask({
      padroes: [...PADROES_PADRAO, { nome: 'pin', regex: /\bPIN (\d{4})\b/u, grupoDoValor: 1 }],
      marcador: '***',
    });
    expect(m('PIN 1234 e senha: x')).toBe('PIN *** e senha: ***');
  });

  it('padrão com validar só mascara quando o filtro aceita', () => {
    const m = criarMask({ padroes: [{ nome: 'par', regex: /\d+/u, grupoDoValor: 0, validar: (v) => Number(v) % 2 === 0 }] });
    expect(m('1 2 3 4')).toBe(`1 ${R} 3 ${R}`);
  });

  it('grupo inexistente na correspondência é ignorado', () => {
    const m = criarMask({ padroes: [{ nome: 'opcional', regex: /x(y)?/u, grupoDoValor: 1 }] });
    expect(m('x xy')).toBe(`x x${R}`);
  });

  it('comprimento mínimo da chave de API é configurável', () => {
    expect(padraoChaveApi().nome).toBe('chave_api');
    expect(COMPRIMENTO_MINIMO_CHAVE).toBe(24);
    const curta = criarMask({ padroes: [padraoChaveApi(8)] });
    expect(curta('id a1b2c3d4 fim')).toBe(`id ${R} fim`);
    expect(mask('id a1b2c3d4 fim')).toBe('id a1b2c3d4 fim');
    expect(() => padraoChaveApi(4)).toThrow(RangeError);
    expect(() => padraoChaveApi(10.5)).toThrow(RangeError);
  });

  it('rejeita marcador vazio e grupo negativo', () => {
    expect(() => criarMask({ marcador: '' })).toThrow(RangeError);
    expect(() => criarMask({ padroes: [{ nome: 'x', regex: /x/u, grupoDoValor: -1 }] })).toThrow('grupoDoValor');
  });

  it('cpfValido confere os dígitos verificadores', () => {
    expect(cpfValido('111.444.777-35')).toBe(true);
    expect(cpfValido('12345678909')).toBe(true);
    expect(cpfValido('12345678900')).toBe(false);
    expect(cpfValido('12345678919')).toBe(false);
    expect(cpfValido('00000000000')).toBe(false);
    expect(cpfValido('123')).toBe(false);
  });
});

describe('conversão para o domínio (AC 5)', () => {
  it('paraTextoMascarado aceita qualquer tipo e mascara texto', () => {
    expect(paraTextoMascarado('senha: x')).toBe(`senha: ${R}`);
    expect(paraTextoMascarado(42)).toBe('');
    expect(paraTextoMascarado(null)).toBe('');
    expect(paraTextoMascarado('abc', (t) => t.toUpperCase())).toBe('ABC');
  });

  it('solicitacaoMascarada grava texto_mascarado já mascarado', () => {
    const raw = { SolID: '9', SolInteracoes: [[{ CmtUsuario: 'Ana', CmtDH: '20/11/2026', CmtText: 'senha: abc' }]] };
    const usuarios = { ativos: new Set(['7']), porNome: new Map([['ana', '7']]) };
    expect(solicitacaoMascarada(raw, mask, usuarios).interacoes).toEqual([
      { id: '9-1', solicitacao_id: '9', autor_id: '7', texto_mascarado: `senha: ${R}`, criado_em: '2026-11-20T00:00:00' },
    ]);
  });

  it('mensagemDeErroMascarada mascara Error e valores arbitrários', () => {
    expect(mensagemDeErroMascarada(new Error('falhou com senha: abc'))).toBe(`falhou com senha: ${R}`);
    expect(mensagemDeErroMascarada('Bearer zzz')).toBe(`Bearer ${R}`);
  });
});

describe('varredura de segredos da função isolada (AC 4)', () => {
  const fixtures = ['../fixtures/acessorias/requests.json', '../fixtures/preview/requests.json'];
  const brutos = fixtures.flatMap((f) => JSON.parse(readFileSync(new URL(f, import.meta.url), 'utf8')) as unknown[]);
  const textosBrutos = brutos.flatMap((s) => {
    const sol = s as { SolAssunto: string; SolInteracoes?: { CmtText: string }[][] };
    return [sol.SolAssunto, ...(sol.SolInteracoes ?? []).flat().map((i) => i.CmtText)];
  });

  it('as fixtures de fato contêm todos os segredos plantados (controle do harness)', () => {
    expect(encontrarSegredos(textosBrutos)).toEqual([...SEGREDOS_PLANTADOS]);
  });

  it('nenhum segredo aparece na saída de mask', () => {
    expectSemSegredos(textosBrutos.map((t) => mask(t)));
  });

  it('nenhum segredo aparece no texto_mascarado da conversão para domínio', () => {
    const interacoes = brutos.flatMap((s) => solicitacaoMascarada(s).interacoes);
    expect(interacoes.length).toBeGreaterThan(5);
    expectSemSegredos(interacoes.map((i) => i.texto_mascarado));
    expectSemSegredos(JSON.stringify(interacoes));
  });

  it('preserva o texto ao redor do segredo nas fixtures (SEC-001, SEC-002)', () => {
    const titulo9113 = brutos.map((s) => (s as { SolID: string; SolAssunto: string })).find((s) => s.SolID === '9113');
    expect(mask(titulo9113?.SolAssunto ?? '')).toBe(`Guia do Simples Nacional (senha do portal: ${R})`);
    const saida = textosBrutos.map((t) => mask(t)).join('\n');
    expect(saida).toContain(`(CPF do sócio ${R}). Senha da Receita: ${R}.`);
  });

  it('o harness detecta vazamento, inclusive na forma escapada em JSON', () => {
    expect(encontrarSegredos('vazou segredo123')).toEqual(['segredo123']);
    expect(encontrarSegredos(JSON.stringify({ t: 'a"b' }), ['a"b'])).toEqual(['a"b']);
    expect(encontrarSegredos(['nada aqui'])).toEqual([]);
  });

  it('o harness detecta vazamento parcial: qualquer token do segredo com 4+ caracteres', () => {
    const segredo = ['Girassol Ventania 88'];
    expect(encontrarSegredos(`senha: ${R} Ventania 88"`, segredo)).toEqual(segredo);
    expect(encontrarSegredos('"Girassol', segredo)).toEqual(segredo);
    expect(encontrarSegredos('só o 88 sobrou', segredo)).toEqual([]);
    expect(encontrarSegredos(`senha: ${R}`, segredo)).toEqual([]);
  });

  it('preserva o protocolo e o valor monetário das fixtures', () => {
    const textos = textosBrutos.map((t) => mask(t)).join('\n');
    expect(textos).toContain('protocolo 2026.11.000123');
    expect(textos).toContain('R$ 3.250,00');
  });
});
