/**
 * Único módulo que conhece nomes de campos da API Acessórias (Story 2.7).
 *
 * Formato conferido com a API real em 2026-11-30 (documentação:
 * https://api.acessorias.com/documentation). Não observados em dado real: prazo preenchido
 * em solicitação e passos de processo diferentes de "Passo simples".
 *
 * Convenções (sem banco):
 * - `id` do domínio = identificador da Acessórias (o mesmo de `acessorias_id`);
 *   referências (`empresa_id`, `responsavel_id`, ...) também usam IDs da Acessórias.
 * - A API não informa WhatsApp, departamento nem líder do colaborador: nascem `null` e vêm do
 *   `cadastro-time.json`. `Colaborador.modo_envio` nasce `sombra`.
 * - `Empresa.opt_out` não vem da API: nasce `false`.
 * - Comentários não têm ID nem ID de autor: o ID é `<SolID>-<posição>` em ordem cronológica e o
 *   autor é o usuário de mesmo nome (sem coincidência única, `null`).
 * - `Interacao.texto_mascarado` passa obrigatoriamente pela função `mask` injetada.
 * - `deliveries` é mapeado para `Entrega` e apenas lido (Decisão do PO 3).
 */
import type {
  Colaborador,
  Departamento,
  Empresa,
  Entrega,
  Interacao,
  Processo,
  Solicitacao,
} from '#src/domain/index.js';
import { normalizeDate, normalizeDateTime } from './dates.js';
import { AcessoriasMappingError } from './errors.js';

/** Nomes de campos da API por recurso. */
export const CAMPOS = {
  users: { id: 'id', nome: 'nome', email: 'email', status: 'status' },
  departments: { id: 'ID', nome: 'Nome' },
  companies: { id: 'ID', cnpj: 'Identificador', nome: 'Razao', regime: 'Regime', status: 'Status', contatos: 'ContatosNaEmpresa', contatoWhatsapp: 'Celular' },
  requests: { id: 'SolID', empresa: 'EmpID', titulo: 'SolAssunto', responsaveis: 'SolOfficeRespID', prazo: 'SolDTPrazo', status: 'SolStatus', atualizado: 'SolDHUAt', interacoes: 'SolInteracoes' },
  interactions: { autor: 'CmtUsuario', texto: 'CmtText', criado: 'CmtDH' },
  processes: { id: 'ProcID', empresa: 'EmpID', matriz: 'ProcNome', responsavel: 'ProcGestor', prazo: 'ProcConclusao', status: 'ProcStatus', passos: 'ProcPassos' },
  steps: { nome: 'Nome', status: 'Status' },
  deliveries: { empresa: 'ID', lista: 'Entregas', obrigacao: 'Nome', vencimento: 'EntDtPrazo', situacao: 'Status', config: 'Config', id: 'EntID', tipo: 'Tipo', responsavel: 'RespPrazoID' },
} as const;

export type Mask = (texto: string) => string;

type Raw = Record<string, unknown>;

/** O que a lista de usuários informa para resolver responsáveis e autores de comentários. */
export interface ContextoUsuarios {
  ativos: ReadonlySet<string>;
  /** Nome normalizado → ID; `null` quando mais de um usuário tem o mesmo nome. */
  porNome: ReadonlyMap<string, string | null>;
}

export const SEM_USUARIOS: ContextoUsuarios = { ativos: new Set(), porNome: new Map() };

function exigirObjeto(recurso: string, raw: unknown): Raw {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new AcessoriasMappingError(recurso, '(registro)', 'não é um objeto');
  }
  return raw as Raw;
}

function textoOpcional(raw: Raw, campo: string): string | null {
  const v = raw[campo];
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t === '' ? null : t;
}

function textoObrigatorio(recurso: string, raw: Raw, campo: string): string {
  const v = textoOpcional(raw, campo);
  if (v === null) throw new AcessoriasMappingError(recurso, campo, 'ausente ou vazio');
  return v;
}

/** Lista que pode vir ausente; qualquer outro tipo é erro. Listas aninhadas são achatadas. */
function listaOpcional(recurso: string, raw: Raw, campo: string): unknown[] {
  const v = raw[campo];
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new AcessoriasMappingError(recurso, campo, 'não é uma lista');
  return v.flat(Infinity);
}

/** Minúsculas, sem acentos e com espaços colapsados. */
function normalizar(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Monta o contexto a partir dos registros brutos de `users`; ignora os sem ID. */
export function contextoUsuarios(registros: readonly unknown[]): ContextoUsuarios {
  const c = CAMPOS.users;
  const ativos = new Set<string>();
  const porNome = new Map<string, string | null>();
  for (const registro of registros) {
    if (typeof registro !== 'object' || registro === null || Array.isArray(registro)) continue;
    const r = registro as Raw;
    const id = textoOpcional(r, c.id);
    if (id === null) continue;
    if (normalizar(textoOpcional(r, c.status) ?? '') === 'ativo') ativos.add(id);
    const nome = normalizar(textoOpcional(r, c.nome) ?? '');
    if (nome === '') continue;
    porNome.set(nome, porNome.has(nome) && porNome.get(nome) !== id ? null : id);
  }
  return { ativos, porNome };
}

export function mapColaborador(raw: unknown): Colaborador {
  const r = exigirObjeto('users', raw);
  const c = CAMPOS.users;
  const id = textoObrigatorio('users', r, c.id);
  return {
    id,
    acessorias_user_id: id,
    nome: textoObrigatorio('users', r, c.nome),
    email: textoOpcional(r, c.email),
    whatsapp: null,
    departamento_id: null,
    lider_id: null,
    modo_envio: 'sombra',
  };
}

export function mapDepartamento(raw: unknown): Departamento {
  const r = exigirObjeto('departments', raw);
  const c = CAMPOS.departments;
  const id = textoObrigatorio('departments', r, c.id);
  return { id, acessorias_id: id, nome: textoObrigatorio('departments', r, c.nome), lider_id: null };
}

export function mapEmpresa(raw: unknown): Empresa {
  const r = exigirObjeto('companies', raw);
  const c = CAMPOS.companies;
  let contatoWhatsapp: string | null = null;
  for (const contato of listaOpcional('companies', r, c.contatos)) {
    if (typeof contato === 'object' && contato !== null) {
      contatoWhatsapp = textoOpcional(contato as Raw, c.contatoWhatsapp);
      if (contatoWhatsapp !== null) break;
    }
  }
  const status = textoOpcional(r, c.status);
  return {
    id: textoObrigatorio('companies', r, c.id),
    cnpj: textoObrigatorio('companies', r, c.cnpj),
    nome: textoObrigatorio('companies', r, c.nome),
    regime: textoOpcional(r, c.regime),
    ativa: status === null || !normalizar(status).startsWith('inativ'),
    contato_whatsapp: contatoWhatsapp,
    opt_out: false,
  };
}

export interface SolicitacaoMapeada {
  solicitacao: Solicitacao;
  interacoes: Interacao[];
}

/** Responsáveis ativos, sem repetição; sem nenhum ativo, a lista inteira. */
function responsaveis(r: Raw, usuarios: ContextoUsuarios): string[] {
  const ids = [
    ...new Set(
      listaOpcional('requests', r, CAMPOS.requests.responsaveis)
        .map((v) => textoOpcional({ v }, 'v'))
        .filter((v): v is string => v !== null),
    ),
  ];
  const ativos = ids.filter((id) => usuarios.ativos.has(id));
  return ativos.length > 0 ? ativos : ids;
}

function mapInteracoes(brutas: readonly unknown[], solicitacaoId: string, mask: Mask, usuarios: ContextoUsuarios): Interacao[] {
  const c = CAMPOS.interactions;
  return brutas
    .map((raw) => {
      const r = exigirObjeto('interactions', raw);
      const criadoEm = normalizeDateTime(r[c.criado]);
      if (criadoEm === null) throw new AcessoriasMappingError('interactions', c.criado, 'ausente ou inválido');
      const texto = r[c.texto];
      return {
        autor_id: usuarios.porNome.get(normalizar(textoOpcional(r, c.autor) ?? '')) ?? null,
        texto_mascarado: mask(typeof texto === 'string' ? texto : ''),
        criado_em: criadoEm,
      };
    })
    .sort((a, b) => a.criado_em.localeCompare(b.criado_em))
    .map((i, posicao) => ({ id: `${solicitacaoId}-${posicao + 1}`, solicitacao_id: solicitacaoId, ...i }));
}

/** Converte uma solicitação bruta e suas `SolInteracoes` (texto mascarado via `mask`). */
export function mapSolicitacao(raw: unknown, mask: Mask, usuarios: ContextoUsuarios = SEM_USUARIOS): SolicitacaoMapeada {
  const r = exigirObjeto('requests', raw);
  const c = CAMPOS.requests;
  const id = textoObrigatorio('requests', r, c.id);
  const ids = responsaveis(r, usuarios);
  return {
    solicitacao: {
      id,
      acessorias_id: id,
      empresa_id: textoOpcional(r, c.empresa),
      titulo: textoOpcional(r, c.titulo) ?? '',
      responsavel_id: ids[0] ?? null,
      responsaveis_ids: ids,
      prazo: normalizeDate(r[c.prazo]),
      status: textoOpcional(r, c.status) ?? '',
      atualizado_em: normalizeDateTime(r[c.atualizado]),
    },
    interacoes: mapInteracoes(listaOpcional('requests', r, c.interacoes), id, mask, usuarios),
  };
}

/** Nome do primeiro passo pendente; só existe quando o detalhe do processo foi coletado. */
function passoPendente(r: Raw): string | null {
  const c = CAMPOS.steps;
  for (const passo of listaOpcional('processes', r, CAMPOS.processes.passos)) {
    if (typeof passo !== 'object' || passo === null) continue;
    if (normalizar(textoOpcional(passo as Raw, c.status) ?? '') === 'pendente') {
      return textoOpcional(passo as Raw, c.nome);
    }
  }
  return null;
}

export function mapProcesso(raw: unknown): Processo {
  const r = exigirObjeto('processes', raw);
  const c = CAMPOS.processes;
  const id = textoObrigatorio('processes', r, c.id);
  return {
    id,
    acessorias_id: id,
    empresa_id: textoOpcional(r, c.empresa),
    matriz: textoOpcional(r, c.matriz) ?? '',
    passo_atual: passoPendente(r),
    responsavel_id: textoOpcional(r, c.responsavel),
    prazo: normalizeDate(r[c.prazo]),
    status: textoOpcional(r, c.status) ?? '',
  };
}

/** O corpo é um único registro de `deliveries` (empresa com a lista de entregas)? */
export function ehEmpresaComEntregas(corpo: unknown): boolean {
  return typeof corpo === 'object' && corpo !== null && Array.isArray((corpo as Raw)[CAMPOS.deliveries.lista]);
}

/** Um registro de `deliveries` é uma empresa com várias entregas (`config` obrigatório). */
export function mapEntregas(raw: unknown): Entrega[] {
  const r = exigirObjeto('deliveries', raw);
  const c = CAMPOS.deliveries;
  const empresaId = textoOpcional(r, c.empresa);
  return listaOpcional('deliveries', r, c.lista).map((bruta) => {
    const e = exigirObjeto('deliveries', bruta);
    const config = exigirObjeto('deliveries', e[c.config]);
    const id = textoObrigatorio('deliveries', config, c.id);
    return {
      id,
      acessorias_id: id,
      empresa_id: empresaId,
      obrigacao: textoOpcional(e, c.obrigacao) ?? '',
      tipo: textoOpcional(config, c.tipo),
      vencimento: normalizeDate(e[c.vencimento]),
      situacao: textoOpcional(e, c.situacao) ?? '',
      responsavel_id: textoOpcional(config, c.responsavel),
    };
  });
}

/** Recursos cujo detalhe é buscado um a um. */
export type RecursoComDetalhe = 'requests' | 'processes';

/** Parâmetros que restringem a listagem a uma janela de datas (início do processo, abertura da solicitação). */
export function filtroPorData(recurso: RecursoComDetalhe, de: string, ate: string): Record<string, string> {
  return recurso === 'processes'
    ? { ProcInicioIni: de, ProcInicioFim: ate }
    : { SolAberturaIni: de, SolAberturaFim: ate };
}

/** ID do registro bruto de solicitação ou processo, ou `null`. */
export function idBruto(recurso: RecursoComDetalhe, raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  return textoOpcional(raw as Raw, CAMPOS[recurso].id);
}

/** Status e prazo do registro bruto, para decidir de quais itens buscar o detalhe. */
export function resumoBruto(recurso: RecursoComDetalhe, raw: unknown): { status: string; prazo: string | null } {
  const r = exigirObjeto(recurso, raw);
  const c = CAMPOS[recurso];
  return { status: textoOpcional(r, c.status) ?? '', prazo: normalizeDate(r[c.prazo]) };
}

/** Copia para o registro da listagem o campo que só existe no detalhe. */
export function anexarDetalhe(recurso: RecursoComDetalhe, resumo: Raw, detalhe: Raw): Raw {
  const campo = recurso === 'requests' ? CAMPOS.requests.interacoes : CAMPOS.processes.passos;
  const valor = detalhe[campo];
  if (!Array.isArray(valor)) throw new AcessoriasMappingError(recurso, campo, 'ausente no detalhe');
  return { ...resumo, [campo]: valor };
}
