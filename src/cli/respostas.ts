/**
 * Subcomando `gerente-virtual respostas` (Story 2.5 AC 6). Carregado por import dinâmico.
 * Busca as respostas no Zappy, vincula, interpreta e atualiza o Store, com a trava da pasta de dados.
 */
import { ZappyChannel, type ZappyFetch } from '#src/messaging/zappy-channel.js';
import type { Mask } from '#src/privacy/index.js';
import { processarRespostas, renderRespostas, type ResultadoRespostas } from '#src/respostas/index.js';
import { CadastroTimeError, FileStore, comTrava, lerCadastroTime } from '#src/store/index.js';

export interface ArgsRespostas {
  dados: string;
  hoje: string;
  /** `YYYY-MM-DD`: busca desde o início desse dia (São Paulo); `null` = cursor. */
  desde: string | null;
  formato: 'texto' | 'json';
}

export async function executarRespostas(
  args: ArgsRespostas,
  ctx: { env: Readonly<Record<string, string | undefined>>; fetch: ZappyFetch; agora: () => Date; mask: Mask },
): Promise<{ texto: string; resultado: ResultadoRespostas }> {
  const canal = ZappyChannel.doAmbiente(ctx.env, ctx.fetch);
  return comTrava(args.dados, async () => {
    const cadastro = await lerCadastroTime(args.dados);
    if (cadastro === null) {
      throw new CadastroTimeError(`cadastro-time.json não encontrado em ${args.dados}: sem ele não dá para saber quem respondeu.`);
    }
    const store = await FileStore.abrir(args.dados, ctx.mask);
    const resultado = await processarRespostas({
      fonte: canal,
      store,
      cadastro,
      hoje: args.hoje,
      agora: ctx.agora,
      mask: ctx.mask,
      ...(args.desde === null ? {} : { desde: new Date(`${args.desde}T00:00:00-03:00`) }),
    });
    await store.execucoes.registrar({
      run_id: `respostas-${ctx.agora().toISOString()}`,
      comando: 'respostas',
      inicio: ctx.agora().toISOString(),
      fim: ctx.agora().toISOString(),
      status: 'ok',
      detalhes: { ...resultado },
    });
    const texto = args.formato === 'json' ? `${JSON.stringify(resultado, null, 2)}\n` : renderRespostas(resultado);
    return { texto, resultado };
  });
}
