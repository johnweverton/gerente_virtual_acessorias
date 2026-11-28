/**
 * Ponto único de conversão interação bruta → `Interacao.texto_mascarado` (Story 1.4 AC 5, Arq §5).
 * Reutiliza o mapper da 1.2 (único conhecedor dos campos da API) injetando `mask`;
 * o classificador e o compositor só recebem texto já mascarado.
 */
import { mapInteracao, mapSolicitacao, type SolicitacaoMapeada } from '#src/acessorias/mapper.js';
import type { Interacao } from '#src/domain/index.js';
import { mask as maskPadrao, type Mask } from './mask.js';

/** Texto bruto (qualquer tipo vindo do JSON) → texto mascarado; não texto vira `''`. */
export function paraTextoMascarado(texto: unknown, mask: Mask = maskPadrao): string {
  return mask(typeof texto === 'string' ? texto : '');
}

/** Interação bruta da Acessórias → `Interacao` com `texto_mascarado`. */
export function interacaoMascarada(raw: unknown, solicitacaoId: string, mask: Mask = maskPadrao): Interacao {
  return mapInteracao(raw, solicitacaoId, (t) => paraTextoMascarado(t, mask));
}

/** Solicitação bruta (com `SolInteracoes`) → domínio, com todas as interações mascaradas. */
export function solicitacaoMascarada(raw: unknown, mask: Mask = maskPadrao): SolicitacaoMapeada {
  return mapSolicitacao(raw, (t) => paraTextoMascarado(t, mask));
}

/** Mensagem de qualquer erro, já mascarada (para CLI, logs e erros do cliente HTTP). */
export function mensagemDeErroMascarada(erro: unknown, mask: Mask = maskPadrao): string {
  const texto = erro instanceof Error ? erro.message : String(erro);
  return mask(texto);
}
