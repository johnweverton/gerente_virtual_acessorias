/** Erros tipados do cliente da Acessórias. Mensagens nunca contêm o token. */

export class AcessoriasError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** Configuração inválida do cliente (por exemplo, `baseUrl` ou token vazios). */
export class AcessoriasConfigError extends AcessoriasError {}

/** A API respondeu erro de negócio (HTTP 200 com chave `"Erro"`) ou corpo inválido. */
export class AcessoriasApiError extends AcessoriasError {
  constructor(
    message: string,
    readonly path: string,
  ) {
    super(message);
  }
}

/** HTTP 429 persistiu após esgotar as tentativas configuradas. */
export class AcessoriasRateLimitError extends AcessoriasError {
  constructor(
    readonly path: string,
    readonly attempts: number,
  ) {
    super(`Limite de requisições da Acessórias excedido em ${path} após ${attempts} tentativas (HTTP 429).`);
  }
}

/** Falha de transporte ou status HTTP inesperado (`status` nulo = falha de rede). */
export class AcessoriasHttpError extends AcessoriasError {
  constructor(
    message: string,
    readonly path: string,
    readonly status: number | null,
  ) {
    super(message);
  }
}

/** Consulta rejeitada localmente, antes de gastar requisição (por exemplo, `DtLastDH`, CON-3). */
export class AcessoriasQueryError extends AcessoriasError {}

/** Registro bruto não pôde ser convertido para o domínio. */
export class AcessoriasMappingError extends AcessoriasError {
  constructor(
    readonly recurso: string,
    readonly campo: string,
    motivo: string,
  ) {
    super(`Mapeamento de ${recurso}: campo "${campo}" ${motivo}.`);
  }
}
