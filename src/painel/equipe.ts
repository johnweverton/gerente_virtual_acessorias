/**
 * Cadastro do time pela tela (Story 3.2): lê e grava `<dados>/cadastro-time.json`.
 * A lista de pessoas vem da última foto da Acessórias, somada ao que já está no cadastro.
 * Campos que a tela não conhece (ex.: `_comentario`, `nome`) são preservados.
 */
import { copyFile, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { lerFixtures } from '#src/cli/fixtures.js';
import type { Mask } from '#src/privacy/index.js';
import { ultimaFoto } from '#src/rotina/index.js';
import { ARQUIVO_CADASTRO_TIME, CadastroTimeError, comTrava, lerCadastroTime, validarCadastroTime } from '#src/store/index.js';

export const SchemaEquipe = z.strictObject({
  pessoas: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(40),
        whatsapp: z.string().max(30),
        liderId: z.string().max(40),
        recebe: z.boolean(),
      }),
    )
    .max(500),
});
export type AlteracaoEquipe = z.infer<typeof SchemaEquipe>;

export interface Pessoa {
  id: string;
  nome: string;
  setor: string;
  whatsapp: string;
  liderId: string;
  recebe: boolean;
}

type Entrada = Record<string, unknown> & { acessorias_user_id?: unknown };

async function lerBruto(dados: string): Promise<Record<string, unknown> & { colaboradores: Entrada[] }> {
  // `lerCadastroTime` valida antes: um arquivo inválido não é sobrescrito em silêncio.
  if ((await lerCadastroTime(dados)) === null) return { colaboradores: [] };
  const texto = await readFile(join(dados, ARQUIVO_CADASTRO_TIME), 'utf8');
  return JSON.parse(texto.replace(/^\uFEFF/u, '')) as Record<string, unknown> & { colaboradores: Entrada[] };
}

export async function listarEquipe(dados: string, mask: Mask): Promise<Pessoa[]> {
  const cadastro = (await lerCadastroTime(dados)) ?? [];
  const nomes = new Map(
    (await lerBruto(dados)).colaboradores.map((e) => [String(e.acessorias_user_id), typeof e.nome === 'string' ? e.nome : null]),
  );
  const porId = new Map(cadastro.map((e) => [e.acessorias_user_id, e]));
  const pessoas = new Map<string, Pessoa>();
  const incluir = (id: string, nome: string, setor: string) => {
    const e = porId.get(id);
    pessoas.set(id, { id, nome, setor, whatsapp: e?.whatsapp ?? '', liderId: e?.lider_id ?? '', recebe: e?.modo_envio === 'assistido' });
  };
  const foto = await ultimaFoto(dados);
  if (foto !== null) {
    const f = await lerFixtures(foto, mask);
    const setores = new Map(f.departamentos.map((d) => [d.id, d.nome]));
    for (const c of f.colaboradores) incluir(c.acessorias_user_id, c.nome, setores.get(c.departamento_id ?? '') ?? '');
  }
  for (const e of cadastro) {
    if (!pessoas.has(e.acessorias_user_id)) incluir(e.acessorias_user_id, nomes.get(e.acessorias_user_id) ?? `colaborador ${e.acessorias_user_id}`, '');
  }
  return [...pessoas.values()].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
}

export async function salvarEquipe(dados: string, alteracao: AlteracaoEquipe, mask: Mask): Promise<void> {
  const conhecidas = new Map((await listarEquipe(dados, mask)).map((p) => [p.id, p]));
  await comTrava(dados, async () => {
    const bruto = await lerBruto(dados);
    const entradas = new Map(bruto.colaboradores.map((e) => [String(e.acessorias_user_id), e]));
    const gravar = (id: string, campos: Record<string, unknown>) => {
      entradas.set(id, { acessorias_user_id: id, nome: conhecidas.get(id)?.nome, ...entradas.get(id), ...campos });
    };
    for (const p of alteracao.pessoas) {
      if (!conhecidas.has(p.id)) throw new CadastroTimeError(`Pessoa desconhecida: ${p.id}.`);
      const whatsapp = p.whatsapp.trim();
      // Quem não está no arquivo e continua sem nada preenchido não precisa de entrada.
      if (!entradas.has(p.id) && whatsapp === '' && p.liderId === '' && !p.recebe) continue;
      gravar(p.id, { whatsapp: whatsapp === '' ? null : whatsapp, lider_id: p.liderId === '' ? null : p.liderId, modo_envio: p.recebe ? 'assistido' : 'sombra' });
    }
    // Líder escolhido que ainda não estava no arquivo precisa existir nele.
    for (const e of [...entradas.values()]) {
      const lider = typeof e.lider_id === 'string' ? e.lider_id : '';
      if (lider !== '' && !entradas.has(lider) && conhecidas.has(lider)) gravar(lider, { whatsapp: null, lider_id: null, modo_envio: 'sombra' });
    }
    const novo = { ...bruto, colaboradores: [...entradas.values()] };
    try {
      validarCadastroTime(novo);
    } catch (erro) {
      if (!(erro instanceof CadastroTimeError)) throw erro;
      // Troca posições e IDs por nomes, para a mensagem fazer sentido na tela.
      const lista = novo.colaboradores;
      const nome = (id: string) => conhecidas.get(id)?.nome ?? id;
      const legiveis = erro.erros.map((m) =>
        m
          .replace(/colaboradores\[(\d+)\]\./u, (_t, i: string) => `${nome(String(lista[Number(i)]?.acessorias_user_id))}: `)
          .replace(/^(\S+) não pode ser líder de si mesmo$/u, (_t, id: string) => `${nome(id)} não pode ser líder de si mesmo`),
      );
      throw new CadastroTimeError(legiveis.join('; '), legiveis);
    }
    const arquivo = join(dados, ARQUIVO_CADASTRO_TIME);
    await writeFile(`${arquivo}.tmp`, `${JSON.stringify(novo, null, 2)}\n`, 'utf8');
    await copyFile(arquivo, `${arquivo}.bak`).catch((erro: unknown) => {
      if ((erro as NodeJS.ErrnoException).code !== 'ENOENT') throw erro;
    });
    await rename(`${arquivo}.tmp`, arquivo);
  });
}
