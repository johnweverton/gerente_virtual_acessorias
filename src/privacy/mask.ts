/**
 * Mascaramento de dados sensíveis (Story 1.4, FR-8, NFR-3, Arq §4.3).
 *
 * `mask` é pura e determinística: troca só o **valor** sensível pelo marcador
 * `[REDACTED]` e preserva o restante do texto. Os padrões são uma lista
 * configurável `{ nome, regex, grupoDoValor }` que o consumidor pode estender.
 *
 * Cuidados contra falsos positivos: números de protocolo (só dígitos), CNPJ
 * (`00.000.000/0000-00` ou 14 dígitos), datas e valores monetários não casam
 * com nenhum padrão. CPF sem formatação só é mascarado com dígitos verificadores válidos.
 *
 * Regex sem backtracking catastrófico: classes de caracteres disjuntas dos
 * separadores, repetições limitadas e lookbehind para ancorar no início do token.
 */

/** Marcador fixo que substitui o valor mascarado. */
export const MARCADOR = '[REDACTED]';

/** Função de mascaramento (mesma assinatura injetada no mapper e no cliente da 1.2). */
export type Mask = (texto: string) => string;

export interface PadraoMascara {
  /** Identificador do padrão (para testes e diagnóstico). */
  nome: string;
  /** Expressão regular; as flags `g` e `d` são adicionadas automaticamente. */
  regex: RegExp;
  /** Grupo de captura que contém o valor a mascarar (`0` = o trecho inteiro). */
  grupoDoValor: number;
  /** Filtro opcional: só mascara quando devolve `true` para o valor capturado. */
  validar?: (valor: string) => boolean;
}

/** Comprimento mínimo padrão de uma sequência tipo chave de API. */
export const COMPRIMENTO_MINIMO_CHAVE = 24;

/** Valida os dígitos verificadores de um CPF (11 dígitos, sem formatação). */
export function cpfValido(valor: string): boolean {
  const d = valor.replace(/\D/g, '');
  if (!/^\d{11}$/.test(d) || /^(\d)\1{10}$/.test(d)) return false;
  const digitos = Array.from(d, Number);
  const dv = (n: number): number => {
    let soma = 0;
    for (let i = 0; i < n; i++) soma += (digitos[i] ?? 0) * (n + 1 - i);
    const resto = (soma * 10) % 11;
    return resto === 10 ? 0 : resto;
  };
  return dv(9) === digitos[9] && dv(10) === digitos[10];
}

/** Sequência longa de letras e dígitos (com `_`/`-`), com ao menos uma letra e um dígito. */
export function padraoChaveApi(comprimentoMinimo = COMPRIMENTO_MINIMO_CHAVE): PadraoMascara {
  if (!Number.isInteger(comprimentoMinimo) || comprimentoMinimo < 8) {
    throw new RangeError('comprimentoMinimo da chave de API deve ser inteiro >= 8.');
  }
  return {
    nome: 'chave_api',
    regex: new RegExp(
      `(?<![A-Za-z0-9_-])(?=[A-Za-z_-]*[0-9])(?=[0-9_-]*[A-Za-z])[A-Za-z0-9_-]{${comprimentoMinimo},}(?![A-Za-z0-9_-])`,
      'u',
    ),
    grupoDoValor: 0,
  };
}

/** Palavras que introduzem uma senha. */
const SENHA = String.raw`(?:senha|password|passwd|pwd)`;
/** Até 3 palavras de qualificação entre "senha" e o separador (por exemplo "senha do portal:"). */
const QUALIFICADOR = String.raw`(?:[ \t]+[\p{L}\p{N}.]+){0,3}?`;
/** Pontuação que encerra um valor sem aspas e não faz parte dele quando aparece no fim. */
const PONTUACAO_FINAL = String.raw`.,;)\]}`;
/**
 * `)`/`]`/`}` no fim do valor só pertencem a ele quando não fecham uma abertura anterior na
 * mesma linha: em "(senha do portal: X)" o `)` é do texto, em "senha: X)" é do segredo.
 */
const FECHAMENTO_DO_VALOR = String.raw`(?:\)(?<!\([^()\n]*\))|\](?<!\[[^\[\]\n]*\])|\}(?<!\{[^{}\n]*\}))*`;
/** Valor sem aspas: sem espaços, sem `.`/`,`/`;` finais e sem fechamento que pertença ao texto. */
const SEM_ASPAS = String.raw`[^\s]*[^\s${PONTUACAO_FINAL}]${FECHAMENTO_DO_VALOR}`;
/** Valor entre aspas: mascarado por inteiro, aspas incluídas, até a aspa de fechamento na linha. */
const ENTRE_ASPAS = String.raw`"[^"\n]+"|'[^'\n]+'|“[^”\n]+”`;
/** Valor de senha: entre aspas (pode ter espaços) ou sequência sem espaços. */
const VALOR = String.raw`(${ENTRE_ASPAS}|${SEM_ASPAS})`;
/**
 * Separador verbal ("senha do portal é X"): só vale quando o valor parece segredo (entre aspas
 * ou com dígito/símbolo), para não mascarar frases como "a senha é a mesma".
 */
const SEPARADOR = String.raw`(?:[ \t]*[:=][ \t]*|[ \t]+(?:é|eh)[ \t]+(?=["'“]|[^\s]*[0-9@#$%&*_+=]))`;

/** Padrões padrão, aplicados nesta ordem. */
export const PADROES_PADRAO: readonly PadraoMascara[] = [
  {
    // "login e senha: joao.silva / Abc123" — mascara o par inteiro.
    nome: 'login_e_senha',
    regex: new RegExp(
      String.raw`\b(?:login|usu[aá]rio)[ \t]*(?:e|/|&)[ \t]*${SENHA}${QUALIFICADOR}[ \t]*[:=][ \t]*((?:[^\s/]+[ \t]*/[ \t]*)?[^\s/]*[^\s/${PONTUACAO_FINAL}]${FECHAMENTO_DO_VALOR})`,
      'iu',
    ),
    grupoDoValor: 1,
  },
  {
    // "login: joao.silva ... senha: X" — mascara o login só quando há senha na mesma linha.
    nome: 'login_com_senha',
    regex: new RegExp(
      String.raw`\b(?:login|usu[aá]rio|user(?:name)?)[ \t]*[:=][ \t]*([^\s,;]*[^\s${PONTUACAO_FINAL}])(?=[^\n]*\b${SENHA}\b)`,
      'iu',
    ),
    grupoDoValor: 1,
  },
  {
    // "senha: abc123", "senha = abc123", "password: x", "senha do portal: x",
    // 'senha: "duas palavras"', "a senha do portal é Xyz@2026".
    nome: 'senha',
    regex: new RegExp(String.raw`\b${SENHA}\b${QUALIFICADOR}${SEPARADOR}${VALOR}`, 'iu'),
    grupoDoValor: 1,
  },
  {
    // "api_key=abc12345", "token: xyz98765", "client_secret = s3cr3t-xy": valores curtos demais
    // para o padrão genérico de chave, mas identificados pelo rótulo. Exige 8+ caracteres com
    // letra e dígito, para não mascarar "token: expirado" ou "token: 12345".
    nome: 'credencial_rotulada',
    regex: new RegExp(
      String.raw`\b(?:api[_-]?key|apikey|access[_-]?token|token|secret|client[_-]?secret|chave[ \t]+(?:de[ \t]+)?api)\b[ \t]*[:=][ \t]*(${ENTRE_ASPAS}|${SEM_ASPAS})`,
      'iu',
    ),
    grupoDoValor: 1,
    validar: (valor) => {
      const v = valor.replace(/^["'“]|["'”]$/gu, '');
      return v.length >= 8 && /\p{L}/u.test(v) && /\d/u.test(v);
    },
  },
  {
    // O token não termina em "." (pontuação da frase).
    nome: 'bearer',
    regex: /\bBearer[ \t]+([A-Za-z0-9\-._~+/]*[A-Za-z0-9\-_~+/]=*)/iu,
    grupoDoValor: 1,
  },
  padraoChaveApi(),
  {
    nome: 'cpf_formatado',
    regex: /(?<![\d.])\d{3}\.\d{3}\.\d{3}-\d{2}(?![\d-])/u,
    grupoDoValor: 0,
  },
  {
    // 11 dígitos isolados (fora de CNPJ, datas e números maiores) com DV válido.
    nome: 'cpf_digitos',
    regex: /(?<![\d./-])\d{11}(?!\d|[./-]\d)/u,
    grupoDoValor: 0,
    validar: cpfValido,
  },
];

function comFlags(regex: RegExp): RegExp {
  const flags = new Set([...regex.flags.split(''), 'g', 'd']);
  return new RegExp(regex.source, [...flags].join(''));
}

function aplicar(texto: string, padrao: PadraoMascara, regex: RegExp, marcador: string): string {
  let saida = '';
  let posicao = 0;
  for (const m of texto.matchAll(regex)) {
    const valor = m[padrao.grupoDoValor];
    const indices = m.indices?.[padrao.grupoDoValor];
    if (valor === undefined || indices === undefined || valor === '' || valor === marcador) continue;
    if (padrao.validar !== undefined && !padrao.validar(valor)) continue;
    const [inicio, fim] = indices;
    // Valor que começa no marcador já foi mascarado (idempotência, ex.: "(senha: [REDACTED])").
    if (inicio < posicao || texto.startsWith(marcador, inicio)) continue;
    saida += texto.slice(posicao, inicio) + marcador;
    posicao = fim;
  }
  return posicao === 0 ? texto : saida + texto.slice(posicao);
}

export interface OpcoesMask {
  /** Padrões a aplicar (padrão: `PADROES_PADRAO`). Para estender: `[...PADROES_PADRAO, meuPadrao]`. */
  padroes?: readonly PadraoMascara[];
  /** Marcador (padrão: `[REDACTED]`). */
  marcador?: string;
}

/** Cria uma função `mask` com padrões e marcador configuráveis. */
export function criarMask(opcoes: OpcoesMask = {}): Mask {
  const marcador = opcoes.marcador ?? MARCADOR;
  if (marcador === '') throw new RangeError('marcador do mascaramento não pode ser vazio.');
  const padroes = (opcoes.padroes ?? PADROES_PADRAO).map((p) => {
    if (p.grupoDoValor < 0 || !Number.isInteger(p.grupoDoValor)) {
      throw new RangeError(`Padrão "${p.nome}": grupoDoValor deve ser inteiro >= 0.`);
    }
    return { padrao: p, regex: comFlags(p.regex) };
  });
  return (texto: string): string =>
    padroes.reduce((acc, { padrao, regex }) => aplicar(acc, padrao, regex, marcador), texto);
}

/** `mask` com os padrões padrão e o marcador `[REDACTED]`. */
export const mask: Mask = criarMask();
