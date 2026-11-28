/**
 * ============================================================================
 * FORMATO NÃO CONFIRMADO COM DADO REAL (risco R1, Decisão do PO 4)
 * ============================================================================
 * Único módulo que conhece nomes de campos da API Acessórias. Os nomes abaixo
 * foram montados a partir da documentação pública e precisam ser conferidos
 * com amostras reais anonimizadas no Épico 2; a troca deve tocar só este arquivo.
 *
 * Convenções do Épico 1 (sem banco):
 * - `id` do domínio = identificador da Acessórias (o mesmo de `acessorias_id`);
 *   referências (`empresa_id`, `responsavel_id`, ...) também usam IDs da Acessórias.
 * - `Colaborador.modo_envio` não vem da API: nasce `sombra` (modo do Épico 1).
 * - `Empresa.opt_out` não vem da API: nasce `false`.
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

/** Nomes de campos esperados por recurso (não confirmados com dado real). */
export const CAMPOS = {
  users: { id: 'UsuID', nome: 'UsuNome', email: 'UsuEmail', whatsapp: 'UsuCelular', departamento: 'UsuDepID', lider: 'UsuLiderID' },
  departments: { id: 'DepID', nome: 'DepNome', lider: 'DepLiderID' },
  companies: { id: 'EmpID', cnpj: 'EmpCNPJ', nome: 'EmpNome', regime: 'EmpRegime', ativa: 'EmpAtiva', contatos: 'contacts', contatoWhatsapp: 'ConWhatsApp' },
  requests: { id: 'SolID', empresa: 'EmpID', titulo: 'SolAssunto', responsavel: 'SolRespID', prazo: 'SolDtPrazo', status: 'SolStatus', atualizado: 'SolDtAtualizacao', interacoes: 'SolInteracoes' },
  interactions: { id: 'IntID', autor: 'IntAutorID', texto: 'IntTexto', criado: 'IntData' },
  processes: { id: 'ProcID', empresa: 'EmpID', matriz: 'ProcMatriz', passo: 'ProcPassoAtual', responsavel: 'ProcRespID', prazo: 'ProcDtPrazo', status: 'ProcStatus' },
  deliveries: { id: 'EntID', empresa: 'EmpID', obrigacao: 'EntObrigacao', tipo: 'EntTipo', vencimento: 'EntDtVencimento', situacao: 'EntSituacao', responsavel: 'EntRespID' },
} as const;

export type Mask = (texto: string) => string;

type Raw = Record<string, unknown>;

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

function booleano(raw: Raw, campo: string, padrao: boolean): boolean {
  const v = raw[campo];
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') {
    const t = v.trim().toLowerCase();
    if (['s', 'sim', 'true', '1', 'ativa', 'ativo'].includes(t)) return true;
    if (['n', 'nao', 'não', 'false', '0', 'inativa', 'inativo'].includes(t)) return false;
  }
  return padrao;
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
    whatsapp: textoOpcional(r, c.whatsapp),
    departamento_id: textoOpcional(r, c.departamento),
    lider_id: textoOpcional(r, c.lider),
    modo_envio: 'sombra',
  };
}

export function mapDepartamento(raw: unknown): Departamento {
  const r = exigirObjeto('departments', raw);
  const c = CAMPOS.departments;
  const id = textoObrigatorio('departments', r, c.id);
  return {
    id,
    acessorias_id: id,
    nome: textoObrigatorio('departments', r, c.nome),
    lider_id: textoOpcional(r, c.lider),
  };
}

export function mapEmpresa(raw: unknown): Empresa {
  const r = exigirObjeto('companies', raw);
  const c = CAMPOS.companies;
  const contatos = Array.isArray(r[c.contatos]) ? (r[c.contatos] as unknown[]) : [];
  let contatoWhatsapp: string | null = null;
  for (const contato of contatos) {
    if (typeof contato === 'object' && contato !== null) {
      contatoWhatsapp = textoOpcional(contato as Raw, c.contatoWhatsapp);
      if (contatoWhatsapp !== null) break;
    }
  }
  return {
    id: textoObrigatorio('companies', r, c.id),
    cnpj: textoObrigatorio('companies', r, c.cnpj),
    nome: textoObrigatorio('companies', r, c.nome),
    regime: textoOpcional(r, c.regime),
    ativa: booleano(r, c.ativa, true),
    contato_whatsapp: contatoWhatsapp,
    opt_out: false,
  };
}

export function mapInteracao(raw: unknown, solicitacaoId: string, mask: Mask): Interacao {
  const r = exigirObjeto('interactions', raw);
  const c = CAMPOS.interactions;
  const criadoEm = normalizeDateTime(r[c.criado]);
  if (criadoEm === null) throw new AcessoriasMappingError('interactions', c.criado, 'ausente ou inválido');
  const texto = r[c.texto];
  return {
    id: textoObrigatorio('interactions', r, c.id),
    solicitacao_id: solicitacaoId,
    autor_id: textoOpcional(r, c.autor),
    texto_mascarado: mask(typeof texto === 'string' ? texto : ''),
    criado_em: criadoEm,
  };
}

export interface SolicitacaoMapeada {
  solicitacao: Solicitacao;
  interacoes: Interacao[];
}

/** Converte uma solicitação bruta e suas `SolInteracoes` (texto mascarado via `mask`). */
export function mapSolicitacao(raw: unknown, mask: Mask): SolicitacaoMapeada {
  const r = exigirObjeto('requests', raw);
  const c = CAMPOS.requests;
  const id = textoObrigatorio('requests', r, c.id);
  const brutas = r[c.interacoes];
  if (brutas !== undefined && brutas !== null && !Array.isArray(brutas)) {
    throw new AcessoriasMappingError('requests', c.interacoes, 'não é uma lista');
  }
  return {
    solicitacao: {
      id,
      acessorias_id: id,
      empresa_id: textoOpcional(r, c.empresa),
      titulo: textoOpcional(r, c.titulo) ?? '',
      responsavel_id: textoOpcional(r, c.responsavel),
      prazo: normalizeDate(r[c.prazo]),
      status: textoOpcional(r, c.status) ?? '',
      atualizado_em: normalizeDateTime(r[c.atualizado]),
    },
    interacoes: (brutas ?? []).map((i: unknown) => mapInteracao(i, id, mask)),
  };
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
    passo_atual: textoOpcional(r, c.passo),
    responsavel_id: textoOpcional(r, c.responsavel),
    prazo: normalizeDate(r[c.prazo]),
    status: textoOpcional(r, c.status) ?? '',
  };
}

export function mapEntrega(raw: unknown): Entrega {
  const r = exigirObjeto('deliveries', raw);
  const c = CAMPOS.deliveries;
  const id = textoObrigatorio('deliveries', r, c.id);
  return {
    id,
    acessorias_id: id,
    empresa_id: textoOpcional(r, c.empresa),
    obrigacao: textoOpcional(r, c.obrigacao) ?? '',
    tipo: textoOpcional(r, c.tipo),
    vencimento: normalizeDate(r[c.vencimento]),
    situacao: textoOpcional(r, c.situacao) ?? '',
    responsavel_id: textoOpcional(r, c.responsavel),
  };
}
