/**
 * Ponto único de conversão comentário bruto → `Interacao.texto_mascarado` (Story 1.4 AC 5, Arq §5).
 * Reutiliza o mapper da 1.2 (único conhecedor dos campos da API) injetando `mask`;
 * o classificador e o compositor só recebem texto já mascarado.
 */
import { SEM_USUARIOS, mapSolicitacao, type ContextoUsuarios, type SolicitacaoMapeada } from '#src/acessorias/mapper.js';
import { mask as maskPadrao, type Mask } from './mask.js';

/** Texto bruto (qualquer tipo vindo do JSON) → texto mascarado; não texto vira `''`. */
export function paraTextoMascarado(texto: unknown, mask: Mask = maskPadrao): string {
  return mask(typeof texto === 'string' ? texto : '');
}

/** Solicitação bruta (com `SolInteracoes`) → domínio, com todas as interações mascaradas. */
export function solicitacaoMascarada(
  raw: unknown,
  mask: Mask = maskPadrao,
  usuarios: ContextoUsuarios = SEM_USUARIOS,
): SolicitacaoMapeada {
  return mapSolicitacao(raw, (t) => paraTextoMascarado(t, mask), usuarios);
}

/** Mensagem de qualquer erro, já mascarada (para CLI, logs e erros do cliente HTTP). */
export function mensagemDeErroMascarada(erro: unknown, mask: Mask = maskPadrao): string {
  const texto = erro instanceof Error ? erro.message : String(erro);
  return mask(texto);
}
