/**
 * Validação de schema (sem I/O) do arquivo de regras e do `estado.json`.
 * Erros trazem o caminho do campo e o motivo.
 */
import { normalizeDate } from '#src/acessorias/dates.js';
import { SITUACOES, type ItemTipo, type Situacao } from '#src/domain/index.js';
import type { EstadoItem, Regras } from './types.js';

export interface ProblemaSchema {
  caminho: string;
  motivo: string;
}

export class SchemaInvalidoError extends Error {
  constructor(
    readonly arquivo: string,
    readonly problemas: ProblemaSchema[],
  ) {
    super(`${arquivo} inválido: ${problemas.map((p) => `${p.caminho}: ${p.motivo}`).join('; ')}`);
    this.name = 'SchemaInvalidoError';
  }
}

type Obj = Record<string, unknown>;

class Validador {
  readonly problemas: ProblemaSchema[] = [];

  erro(caminho: string, motivo: string): void {
    this.problemas.push({ caminho, motivo });
  }

  objeto(v: unknown, caminho: string, permitidas: readonly string[]): Obj | null {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) {
      this.erro(caminho, v === undefined ? 'campo ausente' : 'deve ser objeto');
      return null;
    }
    for (const chave of Object.keys(v)) {
      if (!permitidas.includes(chave)) this.erro(`${caminho}.${chave}`, 'campo desconhecido');
    }
    return v as Obj;
  }

  texto(o: Obj, chave: string, caminho: string): string | null {
    const v = o[chave];
    if (typeof v !== 'string' || v.trim() === '') {
      this.erro(`${caminho}${chave}`, v === undefined ? 'campo ausente' : 'deve ser texto não vazio');
      return null;
    }
    return v;
  }

  inteiro(o: Obj, chave: string, caminho: string, minimo: number): number | null {
    const v = o[chave];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < minimo) {
      this.erro(`${caminho}${chave}`, v === undefined ? 'campo ausente' : `deve ser inteiro >= ${minimo}`);
      return null;
    }
    return v;
  }

  booleano(o: Obj, chave: string, caminho: string): boolean | null {
    const v = o[chave];
    if (typeof v !== 'boolean') {
      this.erro(`${caminho}${chave}`, v === undefined ? 'campo ausente' : 'deve ser booleano');
      return null;
    }
    return v;
  }

  data(o: Obj, chave: string, caminho: string, aceitaNulo: boolean): string | null {
    const v = o[chave];
    if (v === null && aceitaNulo) return null;
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || normalizeDate(v) !== v) {
      this.erro(
        `${caminho}${chave}`,
        v === undefined ? 'campo ausente' : `deve ser data YYYY-MM-DD${aceitaNulo ? ' ou null' : ''}`,
      );
      return null;
    }
    return v;
  }

  listaTextos(o: Obj, chave: string, caminho: string): string[] | null {
    const v = o[chave];
    if (!Array.isArray(v) || v.length === 0 || v.some((x) => typeof x !== 'string' || x.trim() === '')) {
      this.erro(`${caminho}${chave}`, v === undefined ? 'campo ausente' : 'deve ser lista não vazia de textos');
      return null;
    }
    return v as string[];
  }
}

function lancarSeHouver(arquivo: string, v: Validador): void {
  if (v.problemas.length > 0) throw new SchemaInvalidoError(arquivo, v.problemas);
}

/** Valida o JSON já lido do arquivo de regras e devolve `Regras` tipado. */
export function validarRegras(json: unknown): Regras {
  const v = new Validador();
  const raiz = v.objeto(json, 'regras', [
    'versao',
    'autor',
    'motivo',
    'vigente_desde',
    'provisorio',
    'observacoes',
    'parametros',
    'status_encerrados',
    'precedencia',
    'palavras_chave',
  ]);
  if (!raiz) lancarSeHouver('Arquivo de regras', v);
  const r = raiz ?? {};

  const versao = v.texto(r, 'versao', '');
  const autor = v.texto(r, 'autor', '');
  const motivo = v.texto(r, 'motivo', '');
  const vigente = v.data(r, 'vigente_desde', '', false);
  const provisorio = v.booleano(r, 'provisorio', '');
  if (r.observacoes !== undefined) v.listaTextos(r, 'observacoes', '');

  const p = v.objeto(r.parametros, 'parametros', ['N', 'K', 'grave']);
  const N = p ? v.inteiro(p, 'N', 'parametros.', 1) : null;
  const K = p ? v.inteiro(p, 'K', 'parametros.', 1) : null;
  const g = p ? v.objeto(p.grave, 'parametros.grave', ['dias_atraso']) : null;
  const diasAtraso = g ? v.inteiro(g, 'dias_atraso', 'parametros.grave.', 1) : null;

  const se = v.objeto(r.status_encerrados, 'status_encerrados', ['formato', 'solicitacao', 'processo']);
  const seFormato = se ? v.texto(se, 'formato', 'status_encerrados.') : null;
  const seSolicitacao = se ? v.listaTextos(se, 'solicitacao', 'status_encerrados.') : null;
  const seProcesso = se ? v.listaTextos(se, 'processo', 'status_encerrados.') : null;

  const prec = v.objeto(r.precedencia, 'precedencia', ['status', 'ordem']);
  const status = prec ? v.texto(prec, 'status', 'precedencia.') : null;
  let ordem: Situacao[] | null = null;
  if (prec) {
    const o = prec.ordem;
    if (!Array.isArray(o)) {
      v.erro('precedencia.ordem', o === undefined ? 'campo ausente' : 'deve ser lista');
    } else {
      const desconhecidas = o.filter((s) => !SITUACOES.includes(s as Situacao));
      const faltando = SITUACOES.filter((s) => !o.includes(s));
      if (desconhecidas.length > 0) v.erro('precedencia.ordem', `situações desconhecidas: ${desconhecidas.map(String).join(', ')}`);
      if (faltando.length > 0) v.erro('precedencia.ordem', `precedência incompleta, faltam: ${faltando.join(', ')}`);
      if (new Set(o).size !== o.length) v.erro('precedencia.ordem', 'situação repetida');
      if (desconhecidas.length === 0 && faltando.length === 0 && new Set(o).size === o.length) {
        ordem = o as Situacao[];
      }
    }
  }

  const pc = v.objeto(r.palavras_chave, 'palavras_chave', ['depende_cliente', 'orgao_publico', 'depende_colega']);
  const cliente = pc ? v.listaTextos(pc, 'depende_cliente', 'palavras_chave.') : null;
  const colega = pc ? v.listaTextos(pc, 'depende_colega', 'palavras_chave.') : null;
  const og = pc ? v.objeto(pc.orgao_publico, 'palavras_chave.orgao_publico', ['protocolo', 'orgaos']) : null;
  const protocolo = og ? v.listaTextos(og, 'protocolo', 'palavras_chave.orgao_publico.') : null;
  const orgaos = og ? v.listaTextos(og, 'orgaos', 'palavras_chave.orgao_publico.') : null;

  lancarSeHouver('Arquivo de regras', v);
  if (
    versao === null || autor === null || motivo === null || vigente === null || provisorio === null ||
    N === null || K === null || diasAtraso === null || status === null || ordem === null ||
    seFormato === null || seSolicitacao === null || seProcesso === null ||
    cliente === null || colega === null || protocolo === null || orgaos === null
  ) {
    /* v8 ignore next -- inalcançável: todo campo nulo já gerou problema acima */
    throw new SchemaInvalidoError('Arquivo de regras', [{ caminho: 'regras', motivo: 'inválido' }]);
  }

  return {
    versao,
    autor,
    motivo,
    vigente_desde: vigente,
    provisorio,
    ...(r.observacoes === undefined ? {} : { observacoes: r.observacoes as string[] }),
    parametros: { N, K, grave: { dias_atraso: diasAtraso } },
    status_encerrados: { formato: seFormato, solicitacao: seSolicitacao, processo: seProcesso },
    precedencia: { status, ordem },
    palavras_chave: {
      depende_cliente: cliente,
      orgao_publico: { protocolo, orgaos },
      depende_colega: colega,
    },
  };
}

/** Identificador estável da versão de regras gravado em cada `Decisao`. */
export function regraVersaoId(regras: Regras): string {
  return regras.versao;
}

/** Estado padrão de item sem entrada no `estado.json` ([AUTO-DECISION] da Story 1.3). */
export function estadoPadrao(itemTipo: ItemTipo, itemId: string): EstadoItem {
  return { itemTipo, itemId, vezesCobrado: 0, ultimaCobrancaEm: null, discordanciaAberta: false };
}

/** Estado por item, já validado; itens ausentes recebem o estado padrão. */
export class EstadoMotor {
  readonly #itens: ReadonlyMap<string, EstadoItem>;

  constructor(itens: readonly EstadoItem[] = []) {
    this.#itens = new Map(itens.map((i) => [`${i.itemTipo}:${i.itemId}`, i]));
  }

  de(itemTipo: ItemTipo, itemId: string): EstadoItem {
    return this.#itens.get(`${itemTipo}:${itemId}`) ?? estadoPadrao(itemTipo, itemId);
  }

  get tamanho(): number {
    return this.#itens.size;
  }
}

const ITEM_TIPOS: readonly ItemTipo[] = ['solicitacao', 'processo'];

/** Valida o JSON já lido do `estado.json` (Decisão do PO 1). */
export function validarEstado(json: unknown): EstadoMotor {
  const v = new Validador();
  const raiz = v.objeto(json, 'estado', ['itens']);
  const lista = raiz?.itens;
  if (raiz && !Array.isArray(lista)) {
    v.erro('itens', lista === undefined ? 'campo ausente' : 'deve ser lista');
  }
  const itens: EstadoItem[] = [];
  const vistos = new Set<string>();
  if (Array.isArray(lista)) {
    lista.forEach((bruto: unknown, i) => {
      const base = `itens[${i}]`;
      const o = v.objeto(bruto, base, [
        'itemTipo',
        'itemId',
        'vezesCobrado',
        'ultimaCobrancaEm',
        'discordanciaAberta',
        'dispensa',
      ]);
      if (!o) return;
      let dispensa: { ate: string | null } | undefined;
      if (o.dispensa !== undefined) {
        const d = v.objeto(o.dispensa, `${base}.dispensa`, ['ate']);
        const ate = d === null ? undefined : v.data(d, 'ate', `${base}.dispensa.`, true);
        if (ate !== undefined) dispensa = { ate };
      }
      const tipo = o.itemTipo;
      if (!ITEM_TIPOS.includes(tipo as ItemTipo)) {
        v.erro(`${base}.itemTipo`, tipo === undefined ? 'campo ausente' : 'deve ser "solicitacao" ou "processo"');
      }
      const id = v.texto(o, 'itemId', `${base}.`);
      const vezes = v.inteiro(o, 'vezesCobrado', `${base}.`, 0);
      const ultima = Object.hasOwn(o, 'ultimaCobrancaEm')
        ? v.data(o, 'ultimaCobrancaEm', `${base}.`, true)
        : (v.erro(`${base}.ultimaCobrancaEm`, 'campo ausente'), undefined);
      const disc = v.booleano(o, 'discordanciaAberta', `${base}.`);
      if (id !== null && ITEM_TIPOS.includes(tipo as ItemTipo)) {
        const chave = `${String(tipo)}:${id}`;
        if (vistos.has(chave)) v.erro(base, `item duplicado (${chave})`);
        vistos.add(chave);
      }
      if (id !== null && vezes !== null && ultima !== undefined && disc !== null && ITEM_TIPOS.includes(tipo as ItemTipo)) {
        itens.push({
          itemTipo: tipo as ItemTipo,
          itemId: id,
          vezesCobrado: vezes,
          ultimaCobrancaEm: ultima,
          discordanciaAberta: disc,
          ...(dispensa === undefined ? {} : { dispensa }),
        });
      }
    });
  }
  lancarSeHouver('estado.json', v);
  return new EstadoMotor(itens);
}
