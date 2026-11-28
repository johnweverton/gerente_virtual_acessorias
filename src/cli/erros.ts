/** Erros comuns do CLI (separados para evitar dependência circular entre os módulos de comando). */
export class ArgumentoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArgumentoError';
  }
}
