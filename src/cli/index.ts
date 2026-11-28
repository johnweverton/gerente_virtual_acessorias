#!/usr/bin/env node
/**
 * CLI `gerente-virtual` (Story 1.6, Constitution Art. I — CLI First).
 * `main(argv, io)` é testável sem processo filho; relógio e gerador do `run_id` são injetáveis.
 */
import { randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { mask as maskPadrao, mensagemDeErroMascarada, type Mask } from '#src/privacy/index.js';
import { exigirHoje } from '#src/rules/index.js';
import { FixtureError } from './fixtures.js';
import { RegrasError, carregarRegras, executarPreview } from './preview.js';
import { renderJson, renderTexto } from './render.js';

export const MODULO = 'cli';

/** Códigos de saída documentados no `--help` e no README. */
export const SAIDA = { ok: 0, fixtures: 1, argumentos: 2, regras: 3 } as const;

/** Arquivo de regras padrão (`rules/regras.v1.json`, dois níveis acima de `src/cli` ou `dist/cli`). */
export const REGRAS_PADRAO = fileURLToPath(new URL('../../rules/regras.v1.json', import.meta.url));

export class ArgumentoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArgumentoError';
  }
}

export interface IoCli {
  stdout: (texto: string) => void;
  stderr: (texto: string) => void;
  /** Relógio injetável (só usado para gerar o `run_id`). */
  agora?: () => Date;
  /** Sufixo aleatório injetável do `run_id`. */
  aleatorio?: () => string;
  /** Diretório base para caminhos relativos (padrão: `process.cwd()`). */
  cwd?: string;
  mask?: Mask;
}

export const AJUDA = `gerente-virtual — Gerente de Operação Virtual (Épico 1, modo sombra)

Uso:
  gerente-virtual preview --fixtures <pasta> --data YYYY-MM-DD [--regras <arquivo>] [--formato texto|json]
  gerente-virtual --help

Comando preview:
  Lê fixtures JSON no formato da Acessórias, normaliza, mascara dados sensíveis,
  decide quem cobrar pelo motor de regras, compõe as mensagens e as registra no
  outbox em modo sombra. Nada é enviado; não usa rede nem variáveis de ambiente.

Parâmetros:
  --fixtures <pasta>   Pasta com users.json, requests.json e processes.json (obrigatórios),
                       companies.json, departments.json e estado.json (opcionais).
                       deliveries.json, se existir, é ignorado.
  --data YYYY-MM-DD    Data de referência (fuso America/Sao_Paulo). Obrigatório.
  --regras <arquivo>   Arquivo de regras (padrão: rules/regras.v1.json).
  --formato texto|json Formato da saída (padrão: texto).
  -h, --help           Mostra esta ajuda.

Saída JSON (formato "gerente-virtual.preview.v1", chaves em ordem fixa):
  formato, modo, enviadas, run_id, data, regras{versao, provisorio}, estado{origem, itens},
  decisoes[], mensagens[], nao_cobrados[], depende_cliente[], sem_destinatario[], nao_elegiveis[]

Códigos de saída:
  0  sucesso
  1  fixture ausente ou inválida (inclui estado.json inválido) ou erro inesperado
  2  argumentos inválidos
  3  arquivo de regras ausente ou inválido

Mensagens de erro passam pelo mascaramento de dados sensíveis.
`;

/** `run_id` determinável: `run-YYYYMMDDTHHMMSSZ-<aleatório>`. */
export function criarRunId(agora: Date, aleatorio: string): string {
  const carimbo = agora.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/u, '');
  return `run-${carimbo}-${aleatorio}`;
}

interface ArgsPreview {
  fixtures: string;
  data: string;
  regras: string;
  formato: 'texto' | 'json';
}

function interpretar(argv: readonly string[]): { ajuda: true } | { ajuda: false; args: ArgsPreview } {
  let valores;
  let posicionais;
  try {
    ({ values: valores, positionals: posicionais } = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        fixtures: { type: 'string' },
        data: { type: 'string' },
        regras: { type: 'string' },
        formato: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    }));
  } catch (erro) {
    throw new ArgumentoError(erro instanceof Error ? erro.message : String(erro));
  }
  if (valores.help === true) return { ajuda: true };
  const [comando, ...extras] = posicionais;
  if (comando === undefined) throw new ArgumentoError('Informe um comando (por exemplo: preview).');
  if (comando !== 'preview') throw new ArgumentoError(`Comando desconhecido: ${comando}.`);
  if (extras.length > 0) throw new ArgumentoError(`Argumentos inesperados: ${extras.join(' ')}.`);
  if (valores.fixtures === undefined || valores.fixtures.trim() === '') throw new ArgumentoError('--fixtures é obrigatório.');
  if (valores.data === undefined) throw new ArgumentoError('--data é obrigatório (YYYY-MM-DD).');
  try {
    exigirHoje(valores.data);
  } catch (erro) {
    throw new ArgumentoError(erro instanceof Error ? erro.message : String(erro));
  }
  const formato = valores.formato ?? 'texto';
  if (formato !== 'texto' && formato !== 'json') {
    throw new ArgumentoError(`--formato deve ser "texto" ou "json" (recebido: ${formato}).`);
  }
  return {
    ajuda: false,
    args: { fixtures: valores.fixtures, data: valores.data, regras: valores.regras ?? REGRAS_PADRAO, formato },
  };
}

function codigoDe(erro: unknown): number {
  if (erro instanceof ArgumentoError) return SAIDA.argumentos;
  if (erro instanceof RegrasError) return SAIDA.regras;
  if (erro instanceof FixtureError) return SAIDA.fixtures;
  return SAIDA.fixtures;
}

export async function main(argv: readonly string[], io: IoCli): Promise<number> {
  const mask = io.mask ?? maskPadrao;
  try {
    const r = interpretar(argv);
    if (r.ajuda) {
      io.stdout(AJUDA);
      return SAIDA.ok;
    }
    const cwd = io.cwd ?? process.cwd();
    const regras = await carregarRegras(resolve(cwd, r.args.regras));
    const runId = criarRunId((io.agora ?? (() => new Date()))(), (io.aleatorio ?? (() => randomBytes(4).toString('hex')))());
    const resultado = await executarPreview({
      pasta: resolve(cwd, r.args.fixtures),
      data: r.args.data,
      regras,
      runId,
      mask,
    });
    io.stdout(r.args.formato === 'json' ? renderJson(resultado) : renderTexto(resultado));
    return SAIDA.ok;
  } catch (erro) {
    const codigo = codigoDe(erro);
    io.stderr(`gerente-virtual: erro: ${mensagemDeErroMascarada(erro, mask)}\n`);
    if (codigo === SAIDA.argumentos) io.stderr('Use "gerente-virtual --help" para ver os parâmetros.\n');
    return codigo;
  }
}

/** Verdadeiro quando este módulo é o ponto de entrada (inclusive via symlink do `bin`). */
export function ehPontoDeEntrada(urlModulo: string, argv1: string | undefined): boolean {
  if (argv1 === undefined) return false;
  try {
    return urlModulo === pathToFileURL(realpathSync(argv1)).href;
  } catch {
    return false;
  }
}

/* v8 ignore start -- execução direta: coberta pelo teste via processo filho */
if (ehPontoDeEntrada(import.meta.url, process.argv[1])) {
  void main(process.argv.slice(2), {
    stdout: (t) => process.stdout.write(t),
    stderr: (t) => process.stderr.write(t),
  }).then((codigo) => {
    process.exitCode = codigo;
  });
}
/* v8 ignore stop */
