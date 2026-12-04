#!/usr/bin/env node
/**
 * CLI `gerente-virtual` (Story 1.6, Constitution Art. I — CLI First).
 * `main(argv, io)` é testável sem processo filho; relógio e gerador do `run_id` são injetáveis.
 */
import { randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { mask as maskPadrao, mensagemDeErroMascarada, type Mask } from '#src/privacy/index.js';
import { EstadoMotor, exigirHoje } from '#src/rules/index.js';
import { FileStore, lerCadastroTime } from '#src/store/index.js';
import { FixtureError } from './fixtures.js';
import { RegrasError, carregarRegras, executarPreview } from './preview.js';
import { renderJson, renderTexto } from './render.js';

export const MODULO = 'cli';

/** Códigos de saída documentados no `--help` e no README. */
export const SAIDA = { ok: 0, fixtures: 1, argumentos: 2, regras: 3, integracao: 4 } as const;

/** Arquivo de regras padrão (`rules/regras.v1.json`, dois níveis acima de `src/cli` ou `dist/cli`). */
export const REGRAS_PADRAO = fileURLToPath(new URL('../../rules/regras.v1.json', import.meta.url));

import { ArgumentoError } from './erros.js';

export { ArgumentoError };

/** `fetch` mínimo usado pelos comandos que acessam APIs (tipado aqui para não acoplar o CLI aos adaptadores). */
export type FetchCli = (
  url: string,
  init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string },
) => Promise<{ readonly status: number; readonly ok: boolean; text(): Promise<string> }>;

export interface IoCli {
  stdout: (texto: string) => void;
  stderr: (texto: string) => void;
  /** Variáveis de ambiente (padrão: `process.env`). Só os comandos de integração as leem. */
  env?: Readonly<Record<string, string | undefined>>;
  /** `fetch` injetável (padrão: o global). Só os comandos de integração o usam. */
  fetch?: FetchCli;
  /** Chamada ao modelo injetável (testes do `--classificador llm`); padrão: SDK da Anthropic. */
  chamadaModelo?: (pedido: { sistema: string; usuario: string }) => Promise<{
    saida: unknown;
    stopReason: string | null;
    tokensEntrada: number;
    tokensSaida: number;
  }>;
  /** Relógio injetável (só usado para gerar o `run_id`). */
  agora?: () => Date;
  /** Sufixo aleatório injetável do `run_id`. */
  aleatorio?: () => string;
  /** Diretório base para caminhos relativos (padrão: `process.cwd()`). */
  cwd?: string;
  mask?: Mask;
}

export const AJUDA = `gerente-virtual — Gerente de Operação Virtual (Épico 1, modo sombra)

Uso:
  gerente-virtual preview --fixtures <pasta> --data YYYY-MM-DD [--dados <pasta>] [--classificador heuristica|llm]
                          [--regras <arquivo>] [--formato texto|json]
  gerente-virtual zappy conexoes
  gerente-virtual zappy templates --conexao <id>
  gerente-virtual coletar --saida <pasta> [--data YYYY-MM-DD] [--completo] [--sem-passos]
                          [--formato texto|json]
  gerente-virtual respostas --dados <pasta> [--data YYYY-MM-DD] [--formato texto|json]
  gerente-virtual cobrar --fotos <pasta> --dados <pasta> [--classificador heuristica|llm] [--data YYYY-MM-DD]
  gerente-virtual fila listar|ver <id>|aprovar <id...>|aprovar --todas|editar <id> --texto <arquivo>|descartar <id> --dados <pasta>
  gerente-virtual enviar --dados <pasta> [--confirmar] [--liberar <id>]
  gerente-virtual conferir --fotos <pasta> --dados <pasta> [--data YYYY-MM-DD]
  gerente-virtual discordancia listar --dados <pasta>
  gerente-virtual discordancia avisar --fotos <pasta> --dados <pasta>
  gerente-virtual discordancia abrir <tipo:id...> --mensagem <id> --motivo <texto> --dados <pasta>
  gerente-virtual discordancia aceitar|recusar <tipo:id...>|--mensagem <id> --motivo <texto> [--ate YYYY-MM-DD]
                          [--fotos <pasta>] --dados <pasta>

Rodada assistida (cobrar, fila, enviar, conferir):
  "cobrar" gera as cobranças do dia como rascunho na fila (nada é enviado); "fila" revisa,
  edita, aprova ou descarta; "enviar" mostra a prévia e, com --confirmar, envia pelo Zappy só
  as aprovadas; "conferir" compara a recoleta do meio-dia e gera retorno ou reconhecimento.
  Exige <dados>/cadastro-time.json. Itens com discordância aberta não são cobrados. Um envio
  interrompido fica "pendente de verificação" até ser liberado com --liberar <id>. Nesses
  comandos nada sai sem aprovação (envio sem aprovação só pela "rotina"). Ações da fila registram --usuario (ou GERENTE_USUARIO).

Comando respostas:
  Lê no Zappy só as conversas de quem recebeu mensagem do agente hoje ou no dia útil
  anterior (desde o último processamento, ou desde --data), vincula à mensagem enviada,
  interpreta a intenção (concorda, discorda, ja_resolvi, nova_data, duvida) e atualiza a
  fila e o estado. "Discordo do item 2" ou "item 2 já resolvi" suspende só o item 2;
  discordância sem número suspende todos. A mensagem citada no WhatsApp tem prioridade;
  resposta a aviso ou devolutiva não suspende nada e aparece em "discordancia listar".
  Resposta ambígua (negação, "menos", número não entendido) também não suspende: o gestor
  lê em "discordancia listar" e, se for o caso, usa "discordancia abrir". A leitura nunca
  volta além do dia útil anterior. "enviar" só manda mensagens geradas no próprio dia.

Comando discordancia (decisão do gestor):
  "listar" mostra os itens suspensos e o argumento da pessoa; "aceitar" tira o item da
  cobrança (até --ate ou até ser reaberto); "recusar" devolve o item à cobrança e também
  reabre um item aceito. --motivo é obrigatório e fica na auditoria. "avisar" gera um
  rascunho à liderança de quem contestou; com --fotos, a decisão gera um rascunho de
  devolutiva a quem contestou, incluindo o motivo. Nada sai sem aprovar e enviar.
  gerente-virtual --help

Rotina automática e painel:
  gerente-virtual painel --dados <pasta> [--porta 4321]
  gerente-virtual rotina status|ligar|desligar --dados <pasta>
  gerente-virtual rotina executar manha|meio_dia|respostas --dados <pasta>
  "painel" abre a página local (só neste computador) e roda os horários enquanto a janela
  estiver aberta. Com a rotina LIGADA, quem está em "assistido" no cadastro recebe sem
  aprovação manual. Nasce desligada; configuração em <pasta>/rotina.json. As coletas da
  rotina ficam em <pasta>/coletas.

Comando coletar:
  Coleta usuários, departamentos, empresas, solicitações, processos e entregas na Acessórias
  (ACESSORIAS_BASE_URL e ACESSORIAS_API_TOKEN) e grava a foto do dia, já mascarada, em
  <pasta>/<data>/ no formato das fixtures: "preview --fixtures <pasta>/<data>" roda sobre ela.
  Busca o detalhe das solicitações abertas (comentários) e dos processos em andamento
  atrasados (passo atual); --sem-passos pula o detalhe dos processos. Com muitos processos
  a coleta leva alguns minutos (limite de 90 requisições por minuto).
  Empresas são coletadas de forma incremental (cursor em <pasta>/cursor.json); --completo
  ignora o cursor. A execução fica em <pasta>/<data>/execucao.json. Sai com 4 se a coleta
  for parcial ou falhar.

Comando zappy (somente leitura):
  Consulta o Zappy Contábil com ZAPPY_BASE_URL e ZAPPY_API_KEY (lidas do ambiente ou do
  arquivo .env na pasta atual). "conexoes" lista as conexões de WhatsApp; "templates" lista
  os templates da API Oficial de uma conexão.

Comando preview:
  Lê fixtures JSON no formato da Acessórias, normaliza, mascara dados sensíveis,
  decide quem cobrar pelo motor de regras, compõe as mensagens e as registra no
  outbox em modo sombra. Nada é enviado; não usa rede nem variáveis de ambiente.

Parâmetros:
  --fixtures <pasta>   Pasta com users.json, requests.json e processes.json (obrigatórios),
                       companies.json, departments.json, estado.json e cadastro-time.json
                       (opcionais).
                       deliveries.json, se existir, é ignorado.
  --data YYYY-MM-DD    Data de referência (fuso America/Sao_Paulo). Obrigatório.
  --dados <pasta>      Pasta de dados do agente (ex.: .dados): o estado de cobranças vem dela,
                       no lugar do estado.json, e o cadastro-time.json (WhatsApp, líder e modo
                       de cada colaborador), se existir, é aplicado. Só leitura.
  --classificador heuristica|llm
                       Como ler os comentários (padrão: heuristica). "llm" usa o Claude
                       (ANTHROPIC_API_KEY; modelo em ANTHROPIC_MODEL, padrão claude-opus-5-5)
                       sobre os comentários já mascarados; sem a chave, avisa e usa a heurística.
  --regras <arquivo>   Arquivo de regras (padrão: rules/regras.v1.json).
  --formato texto|json Formato da saída (padrão: texto).
  -h, --help           Mostra esta ajuda.

Saída JSON (formato "gerente-virtual.preview.v1", chaves em ordem fixa):
  formato, modo, enviadas, run_id, data, regras{versao, provisorio}, estado{origem, itens},
  decisoes[], mensagens[], nao_cobrados[], depende_cliente[], sem_destinatario[], nao_elegiveis[]

Códigos de saída:
  0  sucesso
  1  fixture ausente ou inválida (inclui estado.json inválido) ou erro inesperado
  2  argumentos inválidos
  3  arquivo de regras ausente ou inválido
  4  falha de integração (configuração ausente, autenticação, rede ou resposta inesperada)

Mensagens de erro passam pelo mascaramento de dados sensíveis.
`;

/** `run_id` determinável: `run-YYYYMMDDTHHMMSSZ-<aleatório>`. */
export function criarRunId(agora: Date, aleatorio: string): string {
  const carimbo = agora.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/u, '');
  return `run-${carimbo}-${aleatorio}`;
}

interface ArgsPreview {
  fixtures: string;
  /** Pasta de dados do Store (Story 2.3); `null` = estado do `estado.json` das fixtures. */
  dados: string | null;
  classificador: 'heuristica' | 'llm';
  data: string;
  regras: string;
  formato: 'texto' | 'json';
}

type AcaoZappyCli = { tipo: 'conexoes' } | { tipo: 'templates'; conexao: number };

interface ArgsColetaCli {
  saida: string;
  /** `null` = hoje no fuso America/Sao_Paulo. */
  data: string | null;
  completo: boolean;
  semPassos: boolean;
  formato: 'texto' | 'json';
}

type Interpretado =
  | { ajuda: true }
  | { ajuda: false; comando: 'preview'; args: ArgsPreview }
  | { ajuda: false; comando: 'zappy'; acao: AcaoZappyCli }
  | { ajuda: false; comando: 'coletar'; args: ArgsColetaCli }
  | { ajuda: false; comando: 'respostas'; args: { dados: string; desde: string | null; formato: 'texto' | 'json' } }
  | { ajuda: false; comando: 'rodada'; nome: string; argv: string[] }
  | { ajuda: false; comando: 'rotina'; nome: 'rotina' | 'painel'; argv: string[] };

/** Comandos da rodada assistida (Story 2.6), com parser próprio em `rodada.ts`. */
const COMANDOS_RODADA = new Set(['cobrar', 'fila', 'enviar', 'conferir', 'discordancia']);

function formatoDe(valor: string | undefined): 'texto' | 'json' {
  const formato = valor ?? 'texto';
  if (formato !== 'texto' && formato !== 'json') {
    throw new ArgumentoError(`--formato deve ser "texto" ou "json" (recebido: ${formato}).`);
  }
  return formato;
}

function dataValida(valor: string): string {
  try {
    exigirHoje(valor);
  } catch (erro) {
    throw new ArgumentoError(erro instanceof Error ? erro.message : String(erro));
  }
  return valor;
}

function interpretarZappy(extras: readonly string[], conexao: string | undefined): Interpretado {
  const [sub, ...resto] = extras;
  if (resto.length > 0) throw new ArgumentoError(`Argumentos inesperados: ${resto.join(' ')}.`);
  if (sub === 'conexoes') {
    if (conexao !== undefined) throw new ArgumentoError('--conexao só vale para "zappy templates".');
    return { ajuda: false, comando: 'zappy', acao: { tipo: 'conexoes' } };
  }
  if (sub === 'templates') {
    if (conexao === undefined || !/^\d+$/.test(conexao.trim())) {
      throw new ArgumentoError('"zappy templates" exige --conexao <id> (número inteiro).');
    }
    return { ajuda: false, comando: 'zappy', acao: { tipo: 'templates', conexao: Number(conexao.trim()) } };
  }
  throw new ArgumentoError('Use "zappy conexoes" ou "zappy templates --conexao <id>".');
}

function interpretar(argv: readonly string[]): Interpretado {
  const [primeiro, ...resto] = argv;
  if (primeiro !== undefined && COMANDOS_RODADA.has(primeiro)) {
    if (resto.includes('--help') || resto.includes('-h')) return { ajuda: true };
    return { ajuda: false, comando: 'rodada', nome: primeiro, argv: resto };
  }
  if (primeiro === 'rotina' || primeiro === 'painel') {
    if (resto.includes('--help') || resto.includes('-h')) return { ajuda: true };
    return { ajuda: false, comando: 'rotina', nome: primeiro, argv: resto };
  }
  let valores;
  let posicionais;
  try {
    ({ values: valores, positionals: posicionais } = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        fixtures: { type: 'string' },
        data: { type: 'string' },
        regras: { type: 'string' },
        formato: { type: 'string' },
        conexao: { type: 'string' },
        saida: { type: 'string' },
        completo: { type: 'boolean' },
        'sem-passos': { type: 'boolean' },
        dados: { type: 'string' },
        classificador: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    }));
  } catch (erro) {
    throw new ArgumentoError(erro instanceof Error ? erro.message : String(erro));
  }
  if (valores.help === true) return { ajuda: true };
  const [comando, ...extras] = posicionais;
  if (comando === undefined) throw new ArgumentoError('Informe um comando (por exemplo: preview).');
  if (comando === 'zappy') return interpretarZappy(extras, valores.conexao);
  if (comando === 'respostas') {
    if (extras.length > 0) throw new ArgumentoError(`Argumentos inesperados: ${extras.join(' ')}.`);
    const proibidas = (['fixtures', 'regras', 'saida', 'completo', 'sem-passos', 'conexao', 'classificador'] as const).filter((k) => valores[k] !== undefined);
    if (proibidas.length > 0) throw new ArgumentoError(`"respostas" não aceita: ${proibidas.map((k) => `--${k}`).join(', ')}.`);
    if (valores.dados === undefined || valores.dados.trim() === '') throw new ArgumentoError('--dados é obrigatório.');
    return {
      ajuda: false,
      comando: 'respostas',
      args: {
        dados: valores.dados,
        desde: valores.data === undefined ? null : dataValida(valores.data),
        formato: formatoDe(valores.formato),
      },
    };
  }
  if (comando !== 'preview' && comando !== 'coletar') throw new ArgumentoError(`Comando desconhecido: ${comando}.`);
  if (extras.length > 0) throw new ArgumentoError(`Argumentos inesperados: ${extras.join(' ')}.`);
  if (valores.conexao !== undefined) throw new ArgumentoError('--conexao só vale para "zappy templates".');
  if (comando === 'coletar') {
    if (valores.fixtures !== undefined || valores.regras !== undefined) {
      throw new ArgumentoError('"coletar" não aceita --fixtures nem --regras.');
    }
    if (valores.saida === undefined || valores.saida.trim() === '') throw new ArgumentoError('--saida é obrigatório.');
    if (valores.dados !== undefined) throw new ArgumentoError('"coletar" não aceita --dados.');
    if (valores.classificador !== undefined) throw new ArgumentoError('"coletar" não aceita --classificador.');
    return {
      ajuda: false,
      comando: 'coletar',
      args: {
        saida: valores.saida,
        data: valores.data === undefined ? null : dataValida(valores.data),
        completo: valores.completo === true,
        semPassos: valores['sem-passos'] === true,
        formato: formatoDe(valores.formato),
      },
    };
  }
  if (valores.saida !== undefined || valores.completo !== undefined || valores['sem-passos'] !== undefined) {
    throw new ArgumentoError('--saida, --completo e --sem-passos só valem para "coletar".');
  }
  if (valores.fixtures === undefined || valores.fixtures.trim() === '') throw new ArgumentoError('--fixtures é obrigatório.');
  if (valores.data === undefined) throw new ArgumentoError('--data é obrigatório (YYYY-MM-DD).');
  dataValida(valores.data);
  const formato = formatoDe(valores.formato);
  const classificador = valores.classificador ?? 'heuristica';
  if (classificador !== 'heuristica' && classificador !== 'llm') {
    throw new ArgumentoError(`--classificador deve ser "heuristica" ou "llm" (recebido: ${classificador}).`);
  }
  return {
    ajuda: false,
    comando: 'preview',
    args: {
      fixtures: valores.fixtures,
      dados: valores.dados ?? null,
      classificador,
      data: valores.data,
      regras: valores.regras ?? REGRAS_PADRAO,
      formato,
    },
  };
}

/** Erros dos adaptadores de integração, reconhecidos pelo nome (evita importar os adaptadores aqui). */
const ERROS_INTEGRACAO = new Set(['ZappyConfigError', 'ZappyApiError', 'AcessoriasConfigError', 'AcessoriasError', 'StoreError']);

function codigoDe(erro: unknown): number {
  if (erro instanceof ArgumentoError) return SAIDA.argumentos;
  if (erro instanceof RegrasError) return SAIDA.regras;
  if (erro instanceof FixtureError) return SAIDA.fixtures;
  if (erro instanceof Error && ERROS_INTEGRACAO.has(erro.name)) return SAIDA.integracao;
  return SAIDA.fixtures;
}

/** Estado e cadastro do time de uma pasta de dados existente (somente leitura). */
async function lerPastaDeDados(pasta: string, mask: Mask) {
  try {
    if (!(await stat(pasta)).isDirectory()) throw new Error('não é pasta');
  } catch {
    throw new ArgumentoError(`Pasta de dados não encontrada: ${pasta}.`);
  }
  const store = await FileStore.abrir(pasta, mask);
  return { estado: new EstadoMotor(await store.estado.listar()), cadastro: await lerCadastroTime(pasta) };
}

/** Data de hoje no fuso America/Sao_Paulo (`YYYY-MM-DD`). */
export function hojeSaoPaulo(agora: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(agora);
}

async function executarComando(
  r: Exclude<Interpretado, { ajuda: true }>,
  io: IoCli,
  mask: Mask,
): Promise<{ texto: string; codigo: number }> {
  const agora = io.agora ?? (() => new Date());
  const runId = criarRunId(agora(), (io.aleatorio ?? (() => randomBytes(4).toString('hex')))());
  const fetchCli: FetchCli = io.fetch ?? ((url, init) => fetch(url, init));
  const cwd = io.cwd ?? process.cwd();
  if (r.comando === 'zappy') {
    const { executarZappy } = await import('./zappy.js');
    return { texto: await executarZappy(r.acao, io.env ?? process.env, fetchCli), codigo: SAIDA.ok };
  }
  if (r.comando === 'rodada') {
    const { executarRodada } = await import('./rodada.js');
    const env = io.env ?? process.env;
    return executarRodada(r.nome, r.argv, {
      cwd,
      env,
      fetch: fetchCli,
      agora,
      runId,
      mask,
      hoje: hojeSaoPaulo(agora()),
      carregarRegras,
      regrasPadrao: REGRAS_PADRAO,
      preClassificadorLlm: async (regras, cache) => {
        const { preClassificadorLlm } = await import('./classificar.js');
        return preClassificadorLlm({
          env,
          regras,
          mask,
          avisar: io.stderr,
          ...(cache === undefined ? {} : { cache }),
          ...(io.chamadaModelo === undefined ? {} : { chamada: io.chamadaModelo }),
        });
      },
    });
  }
  if (r.comando === 'rotina') {
    const { executarRotinaCli } = await import('./rotina.js');
    const env = io.env ?? process.env;
    const regras = await carregarRegras(REGRAS_PADRAO);
    return executarRotinaCli(r.nome, r.argv, {
      cwd,
      env,
      fetch: fetchCli,
      agora,
      mask,
      regras,
      avisar: io.stderr,
      novoRunId: () => criarRunId(agora(), (io.aleatorio ?? (() => randomBytes(4).toString('hex')))()),
      preClassificador: async (cache) => {
        const { preClassificadorLlm } = await import('./classificar.js');
        return preClassificadorLlm({
          env,
          regras,
          mask,
          cache,
          avisar: io.stderr,
          ...(io.chamadaModelo === undefined ? {} : { chamada: io.chamadaModelo }),
        });
      },
    });
  }
  if (r.comando === 'respostas') {
    const pasta = resolve(cwd, r.args.dados);
    try {
      if (!(await stat(pasta)).isDirectory()) throw new Error('não é pasta');
    } catch {
      throw new ArgumentoError(`Pasta de dados não encontrada: ${pasta}.`);
    }
    const { executarRespostas } = await import('./respostas.js');
    const { texto } = await executarRespostas(
      { dados: pasta, hoje: hojeSaoPaulo(agora()), desde: r.args.desde, formato: r.args.formato },
      { env: io.env ?? process.env, fetch: fetchCli, agora, mask },
    );
    return { texto, codigo: SAIDA.ok };
  }
  if (r.comando === 'coletar') {
    const { executarColeta } = await import('./coletar.js');
    const { status_encerrados: encerrados } = await carregarRegras(REGRAS_PADRAO);
    const { texto, resultado } = await executarColeta(
      {
        pasta: resolve(cwd, r.args.saida),
        data: r.args.data ?? hojeSaoPaulo(agora()),
        completo: r.args.completo,
        semPassos: r.args.semPassos,
        encerrados,
        formato: r.args.formato,
      },
      { env: io.env ?? process.env, fetch: fetchCli, agora, runId, mask },
    );
    return { texto, codigo: resultado.status === 'ok' ? SAIDA.ok : SAIDA.integracao };
  }
  const regras = await carregarRegras(resolve(cwd, r.args.regras));
  const dados = r.args.dados === null ? undefined : await lerPastaDeDados(resolve(cwd, r.args.dados), mask);
  let preClassificar;
  if (r.args.classificador === 'llm') {
    const { preClassificadorLlm } = await import('./classificar.js');
    preClassificar = preClassificadorLlm({
      env: io.env ?? process.env,
      regras,
      mask,
      avisar: io.stderr,
      ...(io.chamadaModelo === undefined ? {} : { chamada: io.chamadaModelo }),
    });
  }
  const resultado = await executarPreview({
    pasta: resolve(cwd, r.args.fixtures),
    data: r.args.data,
    regras,
    runId,
    mask,
    ...(dados === undefined ? {} : { dados }),
    ...(preClassificar === undefined ? {} : { preClassificar }),
  });
  return { texto: r.args.formato === 'json' ? renderJson(resultado) : renderTexto(resultado), codigo: SAIDA.ok };
}

export async function main(argv: readonly string[], io: IoCli): Promise<number> {
  const mask = io.mask ?? maskPadrao;
  try {
    const r = interpretar(argv);
    if (r.ajuda) {
      io.stdout(AJUDA);
      return SAIDA.ok;
    }
    const { texto, codigo } = await executarComando(r, io, mask);
    io.stdout(texto);
    return codigo;
  } catch (erro) {
    const codigo = codigoDe(erro);
    io.stderr(`gerente-virtual: erro: ${mensagemDeErroMascarada(erro, mask)}\n`);
    if (codigo === SAIDA.argumentos) io.stderr('Use "gerente-virtual --help" para ver os parâmetros.\n');
    return codigo;
  }
}

/** Verdadeiro quando este módulo é o ponto de entrada (inclusive via symlink do `bin`). */
export function ehPontoDeEntrada(urlModulo: string, argv1: string | undefined): boolean {
  if (argv1 === undefined) return false;
  try {
    return urlModulo === pathToFileURL(realpathSync(argv1)).href;
  } catch {
    return false;
  }
}

/* v8 ignore start -- execução direta: coberta pelo teste via processo filho */
if (ehPontoDeEntrada(import.meta.url, process.argv[1])) {
  // Credenciais locais: carrega `.env` da pasta atual, se existir (nunca versionado).
  try {
    process.loadEnvFile();
  } catch {
    // sem .env: segue só com o ambiente do processo
  }
  void main(process.argv.slice(2), {
    stdout: (t) => process.stdout.write(t),
    stderr: (t) => process.stderr.write(t),
  }).then((codigo) => {
    process.exitCode = codigo;
  });
}
/* v8 ignore stop */
