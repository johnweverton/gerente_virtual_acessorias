/**
 * Leitor de fixtures locais no formato da Acessórias (Story 1.6 AC 1, 4, 7, 9).
 * Sem rede: lê arquivos JSON da pasta e reutiliza o mapper da 1.2 (formato não
 * confirmado, R1) com o mascaramento da 1.4 no `texto_mascarado`.
 *
 * | Arquivo            | Obrigatório | Uso                                    |
 * |--------------------|-------------|----------------------------------------|
 * | `users.json`       | sim         | colaboradores                          |
 * | `requests.json`    | sim         | solicitações + `SolInteracoes`         |
 * | `processes.json`   | sim         | processos                              |
 * | `companies.json`   | não         | nomes das empresas                     |
 * | `departments.json` | não         | líder pelo departamento                |
 * | `estado.json`      | não         | estado por item (Decisão do PO 1)      |
 * | `cadastro-time.json` | não       | WhatsApp, líder e modo (Story 2.7)     |
 * | `deliveries.json`  | —           | ignorado pelo preview (Decisão do PO 3) |
 */
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { contextoUsuarios, mapColaborador, mapDepartamento, mapEmpresa, mapProcesso } from '#src/acessorias/mapper.js';
import type { Colaborador, Departamento, Empresa, Interacao, Processo, Solicitacao } from '#src/domain/index.js';
import { mask as maskPadrao, solicitacaoMascarada, type Mask } from '#src/privacy/index.js';
import { validarEstado, type EstadoMotor } from '#src/rules/index.js';
import { aplicarCadastro, lerCadastroTime, type EntradaCadastroTime } from '#src/store/cadastro-time.js';

/** Fixture ausente ou inválida (código de saída 1). */
export class FixtureError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'FixtureError';
  }
}

export interface DadosFixtures {
  colaboradores: Colaborador[];
  departamentos: Departamento[];
  empresas: Empresa[];
  solicitacoes: Solicitacao[];
  interacoes: Interacao[];
  processos: Processo[];
  /** `null` quando `estado.json` não existe (estado padrão). */
  estado: EstadoMotor | null;
}

/** Remove o BOM UTF-8 inicial, comum em JSON salvo no Windows. */
export function semBom(texto: string): string {
  return texto.charCodeAt(0) === 0xfeff ? texto.slice(1) : texto;
}

async function existe(caminho: string): Promise<boolean> {
  try {
    await stat(caminho);
    return true;
  } catch {
    return false;
  }
}

async function lerJson(pasta: string, arquivo: string, obrigatorio: boolean): Promise<unknown> {
  const caminho = join(pasta, arquivo);
  let texto: string;
  try {
    texto = await readFile(caminho, 'utf8');
  } catch (erro) {
    if (!obrigatorio && (erro as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new FixtureError(`Fixture obrigatória ausente ou ilegível: ${arquivo}.`, { cause: erro });
  }
  try {
    return JSON.parse(semBom(texto)) as unknown;
  } catch (erro) {
    const motivo = erro instanceof Error ? erro.message : String(erro);
    throw new FixtureError(`Fixture ${arquivo} não é JSON válido: ${motivo}`, { cause: erro });
  }
}

function lista(arquivo: string, json: unknown): unknown[] {
  if (json === undefined) return [];
  if (!Array.isArray(json)) throw new FixtureError(`Fixture ${arquivo} deve ser uma lista JSON.`);
  return json;
}

function mapear<T>(arquivo: string, registros: unknown[], fn: (raw: unknown) => T): T[] {
  return registros.map((raw, i) => {
    try {
      return fn(raw);
    } catch (erro) {
      const motivo = erro instanceof Error ? erro.message : String(erro);
      throw new FixtureError(`Fixture ${arquivo}, registro ${i}: ${motivo}`, { cause: erro });
    }
  });
}

/** Lê e normaliza a pasta de fixtures; lança `FixtureError` com mensagem ainda não mascarada. */
export async function lerFixtures(pasta: string, mask: Mask = maskPadrao): Promise<DadosFixtures> {
  let info;
  try {
    info = await stat(pasta);
  } catch (erro) {
    throw new FixtureError(`Pasta de fixtures não encontrada: ${pasta}.`, { cause: erro });
  }
  if (!info.isDirectory()) throw new FixtureError(`Caminho de fixtures não é uma pasta: ${pasta}.`);

  const [users, requests, processes, companies, departments] = await Promise.all([
    lerJson(pasta, 'users.json', true),
    lerJson(pasta, 'requests.json', true),
    lerJson(pasta, 'processes.json', true),
    lerJson(pasta, 'companies.json', false),
    lerJson(pasta, 'departments.json', false),
  ]);

  const usuarios = lista('users.json', users);
  const contexto = contextoUsuarios(usuarios);
  const sols = mapear('requests.json', lista('requests.json', requests), (raw) => solicitacaoMascarada(raw, mask, contexto));

  let cadastro: EntradaCadastroTime[] | null;
  try {
    cadastro = await lerCadastroTime(pasta);
  } catch (erro) {
    const motivo = erro instanceof Error ? erro.message : String(erro);
    throw new FixtureError(motivo, { cause: erro });
  }
  const colaboradores = mapear('users.json', usuarios, mapColaborador);

  let estado: EstadoMotor | null = null;
  if (await existe(join(pasta, 'estado.json'))) {
    const json = await lerJson(pasta, 'estado.json', true);
    try {
      estado = validarEstado(json);
    } catch (erro) {
      const motivo = erro instanceof Error ? erro.message : String(erro);
      throw new FixtureError(motivo, { cause: erro });
    }
  }

  return {
    colaboradores: cadastro === null ? colaboradores : aplicarCadastro(colaboradores, cadastro),
    departamentos: mapear('departments.json', lista('departments.json', departments), mapDepartamento),
    empresas: mapear('companies.json', lista('companies.json', companies), mapEmpresa),
    solicitacoes: sols.map((s) => s.solicitacao),
    interacoes: sols.flatMap((s) => s.interacoes),
    processos: mapear('processes.json', lista('processes.json', processes), mapProcesso),
    estado,
  };
}
