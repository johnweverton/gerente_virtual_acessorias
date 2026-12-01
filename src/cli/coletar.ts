/**
 * Subcomando `gerente-virtual coletar` (Story 2.2). Carregado por import dinâmico em `index.ts`,
 * para que o `preview` nunca use rede nem credenciais.
 */
import { AcessoriasClient, configAcessoriasDoAmbiente, type FetchLike } from '#src/acessorias/index.js';
import { coletar, renderColeta, type ResultadoColeta } from '#src/coleta/index.js';
import type { Mask } from '#src/privacy/index.js';

export interface ArgsColeta {
  pasta: string;
  data: string;
  completo: boolean;
  semPassos: boolean;
  encerrados: { solicitacao: readonly string[] };
  formato: 'texto' | 'json';
}

export async function executarColeta(
  args: ArgsColeta,
  ctx: {
    env: Readonly<Record<string, string | undefined>>;
    fetch: FetchLike;
    agora: () => Date;
    runId: string;
    mask: Mask;
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<{ texto: string; resultado: ResultadoColeta }> {
  const config = configAcessoriasDoAmbiente(ctx.env);
  const opcoesCliente: ConstructorParameters<typeof AcessoriasClient>[0] = {
    ...config,
    fetch: ctx.fetch,
    mask: ctx.mask,
    now: () => ctx.agora().getTime(),
  };
  if (ctx.sleep !== undefined) opcoesCliente.sleep = ctx.sleep;
  const fonte = new AcessoriasClient(opcoesCliente);
  const resultado = await coletar({
    fonte,
    pasta: args.pasta,
    data: args.data,
    runId: ctx.runId,
    agora: ctx.agora,
    completo: args.completo,
    semPassos: args.semPassos,
    encerrados: args.encerrados,
    mask: ctx.mask,
  });
  const texto = args.formato === 'json' ? `${JSON.stringify(resultado, null, 2)}\n` : renderColeta(resultado);
  return { texto, resultado };
}
