/**
 * Coletor da Acessórias (Story 2.2, FR-1, FR-2, FR-25).
 *
 * Grava a foto do dia em `<pasta>/<data>/` no **mesmo formato das fixtures** do Épico 1
 * (registros crus da API), para que `preview --fixtures <pasta>/<data>` funcione sem adaptação.
 * Os registros são gravados **já mascarados** (FR-8): como o formato das fixtures é o próprio
 * bruto da API, essa cópia única cumpre o papel do "bruto para reprocessar".
 *
 * Incremental: `companies` usa `DtLastDH` (último dia coletado) e é mesclada por ID com a foto
 * anterior; os demais recursos são coletados por completo a cada execução. `deliveries` só
 * aceita `DtLastDH` de hoje ou ontem (CON-3): usamos ontem e avisamos se a janela foi perdida.
 */
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  AcessoriasHttpError,
  anexarDetalhe,
  filtroPorData,
  idBruto,
  mapEmpresa,
  resumoBruto,
  somarDias,
  type DeliveriesOptions,
  type ListOptions,
  type RawRecord,
  type RecursoComDetalhe,
} from '#src/acessorias/index.js';
import { mask as maskPadrao, mensagemDeErroMascarada, type Mask } from '#src/privacy/index.js';
import { diasEntre, isEncerrado } from '#src/rules/index.js';

/** Subconjunto do `AcessoriasClient` usado pelo coletor (injetável nos testes). */
export interface FonteAcessorias {
  users(options?: ListOptions): Promise<RawRecord[]>;
  departments(options?: ListOptions): Promise<RawRecord[]>;
  companies(options?: ListOptions): Promise<RawRecord[]>;
  requests(options?: ListOptions): Promise<RawRecord[]>;
  processes(options?: ListOptions): Promise<RawRecord[]>;
  deliveries(options: DeliveriesOptions): Promise<RawRecord[]>;
  requestDetail(id: string): Promise<RawRecord>;
  processDetail(id: string): Promise<RawRecord>;
}

export const RECURSOS = ['users', 'departments', 'companies', 'requests', 'processes', 'deliveries'] as const;
export type Recurso = (typeof RECURSOS)[number];

export interface OpcoesColeta {
  fonte: FonteAcessorias;
  /** Pasta raiz das coletas (cada dia vira uma subpasta). */
  pasta: string;
  /** Data da foto, `YYYY-MM-DD` (fuso America/Sao_Paulo). */
  data: string;
  runId: string;
  agora: () => Date;
  /** Força coleta completa, ignorando o cursor. */
  completo?: boolean;
  /** Status que encerram um item (das regras): solicitação encerrada não tem o detalhe buscado. */
  encerrados: { solicitacao: readonly string[] };
  /** Não busca o detalhe dos processos (coleta mais rápida, sem o passo atual). */
  semPassos?: boolean;
  mask?: Mask;
}

export interface ResultadoRecurso {
  modo: 'completo' | 'incremental';
  registros: number;
  /** Quantos itens tiveram o detalhe buscado. */
  detalhes?: number;
  /** Só quando falhou. Já mascarado. */
  erro?: string;
}

export interface ResultadoColeta {
  formato: 'gerente-virtual.coleta.v1';
  run_id: string;
  data: string;
  status: 'ok' | 'parcial' | 'falhou';
  inicio: string;
  fim: string;
  pasta: string;
  recursos: Partial<Record<Recurso, ResultadoRecurso>>;
  avisos: string[];
}

export interface Cursor {
  formato: 'gerente-virtual.cursor.v1';
  /** Último dia coletado com sucesso, por recurso. */
  recursos: Partial<Record<Recurso, string>>;
}

const DATA = /^\d{4}-\d{2}-\d{2}$/u;
/** BOM UTF-8 no início do arquivo (comum em JSON salvo no Windows). */
const INICIO_BOM = new RegExp(`^${String.fromCharCode(0xfeff)}`, 'u');

/** Mascara todas as strings de um valor JSON (FR-8). Chaves e números não mudam. */
export function mascararProfundo(valor: unknown, mask: Mask): unknown {
  if (typeof valor === 'string') return mask(valor);
  if (Array.isArray(valor)) return valor.map((v) => mascararProfundo(v, mask));
  if (typeof valor === 'object' && valor !== null) {
    return Object.fromEntries(Object.entries(valor).map(([k, v]) => [k, mascararProfundo(v, mask)]));
  }
  return valor;
}

/** Escrita atômica: grava em arquivo temporário e renomeia. */
export async function gravarJsonAtomico(arquivo: string, conteudo: unknown): Promise<void> {
  const temporario = `${arquivo}.${process.pid}.tmp`;
  await writeFile(temporario, `${JSON.stringify(conteudo, null, 2)}\n`, 'utf8');
  try {
    await rename(temporario, arquivo);
  } catch (erro) {
    await rm(temporario, { force: true });
    throw erro;
  }
}

async function lerJsonOpcional(arquivo: string): Promise<unknown> {
  try {
    return JSON.parse((await readFile(arquivo, 'utf8')).replace(INICIO_BOM, '')) as unknown;
  } catch {
    return undefined;
  }
}

export async function lerCursor(pasta: string): Promise<Cursor> {
  const json = await lerJsonOpcional(join(pasta, 'cursor.json'));
  const recursos: Partial<Record<Recurso, string>> = {};
  if (typeof json === 'object' && json !== null && 'recursos' in json) {
    const r = json.recursos;
    if (typeof r === 'object' && r !== null) {
      for (const recurso of RECURSOS) {
        const v = (r as Record<string, unknown>)[recurso];
        if (typeof v === 'string' && DATA.test(v)) recursos[recurso] = v;
      }
    }
  }
  return { formato: 'gerente-virtual.cursor.v1', recursos };
}

/** Pasta da foto mais recente até `data` (inclusive), ou `null`. */
async function fotoAnterior(pasta: string, data: string): Promise<string | null> {
  let nomes: string[];
  try {
    nomes = await readdir(pasta);
  } catch {
    return null;
  }
  const candidatas = nomes.filter((n) => DATA.test(n) && n <= data).sort().reverse();
  for (const n of candidatas) {
    try {
      if ((await stat(join(pasta, n, 'companies.json'))).isFile()) return join(pasta, n);
    } catch {
      // sem companies.json nessa pasta: tenta a anterior
    }
  }
  return null;
}

function idEmpresa(raw: unknown): string | null {
  try {
    return mapEmpresa(raw).id;
  } catch {
    return null;
  }
}

/** Mescla por ID de empresa: o registro novo substitui o anterior; sem ID, entra como veio. */
export function mesclarEmpresas(anteriores: readonly unknown[], novas: readonly unknown[]): unknown[] {
  const porId = new Map<string, unknown>();
  const semId: unknown[] = [];
  for (const r of [...anteriores, ...novas]) {
    const id = idEmpresa(r);
    if (id === null) semId.push(r);
    else porId.set(id, r);
  }
  return [...porId.values(), ...semId];
}

function ehFalhaDeAutenticacao(erro: unknown): boolean {
  return erro instanceof AcessoriasHttpError && (erro.status === 401 || erro.status === 403);
}

/** Início da busca por janelas e folga à frente (itens agendados). */
const PRIMEIRA_DATA = '2000-01-01';
const DIAS_A_FRENTE = 3660;
/** Proteção contra consultas sem fim. */
export const MAX_JANELAS = 300;

/**
 * A listagem geral da Acessórias entrega alguns registros repetidos no lugar de outros, sempre
 * os mesmos: reler não recupera nada (verificado em 2026-11-30). Quando há repetidos, completa a
 * lista consultando janelas de data, divididas ao meio enquanto repetirem, até os IDs únicos
 * igualarem as linhas da listagem geral.
 */
export async function listarSemRepetir(
  recurso: RecursoComDetalhe,
  listar: (options?: ListOptions) => Promise<RawRecord[]>,
  data: string,
  avisos: string[],
): Promise<RawRecord[]> {
  const porId = new Map<string, RawRecord>();
  const semId: RawRecord[] = [];
  /** Une os registros por ID e diz se a leitura trouxe repetidos. */
  const unir = (lidos: readonly RawRecord[]): boolean => {
    const vistos = new Set<string>();
    let repetiu = false;
    for (const r of lidos) {
      const id = idBruto(recurso, r);
      if (id === null) continue;
      repetiu ||= vistos.has(id);
      vistos.add(id);
      porId.set(id, r);
    }
    return repetiu;
  };

  const geral = await listar();
  semId.push(...geral.filter((r) => idBruto(recurso, r) === null));
  if (!unir(geral)) return [...porId.values(), ...semId];

  const esperados = geral.length - semId.length;
  const naGeral = porId.size;
  const janelas: [string, string][] = [[PRIMEIRA_DATA, somarDias(data, DIAS_A_FRENTE)]];
  for (let n = 0; n < MAX_JANELAS && porId.size < esperados; n++) {
    // A pilha devolve primeiro a metade mais recente, onde se concentram os itens.
    const janela = janelas.pop();
    if (janela === undefined) break;
    const [de, ate] = janela;
    if (unir(await listar({ query: filtroPorData(recurso, de, ate) })) && de < ate) {
      const meio = somarDias(de, Math.floor(diasEntre(de, ate) / 2));
      janelas.push([de, meio], [somarDias(meio, 1), ate]);
    }
  }

  const faltam = esperados - porId.size;
  avisos.push(
    faltam > 0
      ? `${recurso}: a listagem repete registros; ${faltam} de ${esperados} item(ns) não foram recuperados e ficaram fora desta coleta.`
      : `${recurso}: a listagem repete registros; ${porId.size - naGeral} item(ns) omitidos foram recuperados por consultas por data.`,
  );
  return [...porId.values(), ...semId];
}

export async function coletar(opcoes: OpcoesColeta): Promise<ResultadoColeta> {
  const mask = opcoes.mask ?? maskPadrao;
  if (!DATA.test(opcoes.data)) throw new RangeError(`Data inválida: ${opcoes.data} (use YYYY-MM-DD).`);
  const inicio = opcoes.agora().toISOString();
  const saida = join(opcoes.pasta, opcoes.data);
  await mkdir(saida, { recursive: true });

  const cursor = await lerCursor(opcoes.pasta);
  const anterior = opcoes.completo === true ? null : await fotoAnterior(opcoes.pasta, opcoes.data);
  const ontem = somarDias(opcoes.data, -1);
  const avisos: string[] = [];
  const recursos: Partial<Record<Recurso, ResultadoRecurso>> = {};
  let abortar = false;

  const ultimaEntrega = cursor.recursos.deliveries;
  if (ultimaEntrega !== undefined && ultimaEntrega < ontem) {
    avisos.push(
      `deliveries: a última coleta foi em ${ultimaEntrega}; a API só aceita alterações desde ontem (CON-3), então mudanças entre ${ultimaEntrega} e ${ontem} podem ter ficado de fora.`,
    );
  }

  for (const recurso of RECURSOS) {
    if (abortar) break;
    const incremental = recurso === 'companies' && anterior !== null && cursor.recursos.companies !== undefined;
    const modo: ResultadoRecurso['modo'] = incremental ? 'incremental' : 'completo';
    let detalhes = 0;
    try {
      let registros: unknown[];
      switch (recurso) {
        case 'users':
          registros = await opcoes.fonte.users();
          break;
        case 'departments':
          registros = await opcoes.fonte.departments();
          break;
        case 'companies': {
          const desde = cursor.recursos.companies;
          // Sem estes parâmetros a API omite contatos, departamentos e regime.
          const extras = { contacts: '', departments: '', registrationData: '' };
          const novas = await opcoes.fonte.companies({
            query: incremental && desde !== undefined ? { ...extras, DtLastDH: desde } : extras,
          });
          if (incremental) {
            const json = await lerJsonOpcional(join(anterior, 'companies.json'));
            registros = mesclarEmpresas(Array.isArray(json) ? json : [], novas);
          } else {
            registros = novas;
          }
          break;
        }
        case 'requests': {
          const lista = await listarSemRepetir('requests', (o) => opcoes.fonte.requests(o), opcoes.data, avisos);
          // Os comentários só vêm no detalhe. Sem eles o motor cobraria errado: uma falha derruba o recurso.
          const completos: RawRecord[] = [];
          for (const r of lista) {
            const id = idBruto('requests', r);
            if (id === null || isEncerrado(resumoBruto('requests', r).status, opcoes.encerrados.solicitacao)) {
              completos.push(r);
              continue;
            }
            completos.push(anexarDetalhe('requests', r, await opcoes.fonte.requestDetail(id)));
            detalhes++;
          }
          registros = completos;
          break;
        }
        case 'processes': {
          const lista = await listarSemRepetir('processes', (o) => opcoes.fonte.processes(o), opcoes.data, avisos);
          if (opcoes.semPassos === true) {
            registros = lista;
            break;
          }
          // O passo atual é complemento do título: a falha de um detalhe não derruba o recurso.
          const completos: RawRecord[] = [];
          let semPasso = 0;
          for (const r of lista) {
            const id = idBruto('processes', r);
            const { status, prazo } = resumoBruto('processes', r);
            const atrasado = isEncerrado(status, ['Em andamento']) && prazo !== null && prazo < opcoes.data;
            if (id === null || !atrasado) {
              completos.push(r);
              continue;
            }
            try {
              completos.push(anexarDetalhe('processes', r, await opcoes.fonte.processDetail(id)));
              detalhes++;
            } catch (erro) {
              if (ehFalhaDeAutenticacao(erro)) throw erro;
              completos.push(r);
              semPasso++;
            }
          }
          if (semPasso > 0) avisos.push(`processes: ${semPasso} processo(s) ficaram sem o passo atual (falha no detalhe).`);
          registros = completos;
          break;
        }
        case 'deliveries':
          registros = await opcoes.fonte.deliveries({
            dtLastDH: ontem,
            // `config` traz o ID e o responsável de cada entrega.
            query: { DtInitial: somarDias(opcoes.data, -31), DtFinal: somarDias(opcoes.data, 31), config: '' },
          });
          break;
      }
      await gravarJsonAtomico(join(saida, `${recurso}.json`), mascararProfundo(registros, mask));
      recursos[recurso] = { modo, registros: registros.length, ...(detalhes > 0 ? { detalhes } : {}) };
      cursor.recursos[recurso] = opcoes.data;
    } catch (erro) {
      recursos[recurso] = { modo, registros: 0, erro: mensagemDeErroMascarada(erro, mask) };
      if (ehFalhaDeAutenticacao(erro)) {
        avisos.push('Falha de autenticação na Acessórias: confira ACESSORIAS_API_TOKEN. Coleta interrompida.');
        abortar = true;
      }
    }
  }

  const falhas = RECURSOS.filter((r) => recursos[r]?.erro !== undefined || recursos[r] === undefined);
  const status: ResultadoColeta['status'] = abortar || falhas.length === RECURSOS.length ? 'falhou' : falhas.length > 0 ? 'parcial' : 'ok';
  const resultado: ResultadoColeta = {
    formato: 'gerente-virtual.coleta.v1',
    run_id: opcoes.runId,
    data: opcoes.data,
    status,
    inicio,
    fim: opcoes.agora().toISOString(),
    pasta: saida,
    recursos,
    avisos,
  };
  await gravarJsonAtomico(join(saida, 'execucao.json'), resultado);
  await gravarJsonAtomico(join(opcoes.pasta, 'cursor.json'), cursor);
  return resultado;
}

/** Resumo legível para o CLI. */
export function renderColeta(r: ResultadoColeta): string {
  const linhas = [
    `Coleta da Acessórias — ${r.data} (run_id ${r.run_id})`,
    `Status: ${r.status}`,
    `Pasta: ${r.pasta}`,
    '',
    ...RECURSOS.map((rec) => {
      const x = r.recursos[rec];
      if (x === undefined) return `  ${rec}: não coletado`;
      if (x.erro !== undefined) return `  ${rec}: FALHOU — ${x.erro}`;
      const detalhes = x.detalhes === undefined ? '' : `, ${x.detalhes} detalhe(s)`;
      return `  ${rec}: ${x.registros} registro(s) (${x.modo}${detalhes})`;
    }),
  ];
  if (r.avisos.length > 0) linhas.push('', 'Avisos:', ...r.avisos.map((a) => `  - ${a}`));
  return `${linhas.join('\n')}\n`;
}
