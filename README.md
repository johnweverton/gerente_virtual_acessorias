# Gerente Virtual

Núcleo do Gerente de Operação Virtual: lê solicitações e processos da Acessórias,
decide de forma determinística quem cobrar, por quê e como, e monta as mensagens
para revisão humana (modo sombra).

> **Aviso:** o Épico 1 roda **só com fixtures locais**. Nenhuma credencial externa
> (Acessórias, Zappy, Anthropic) é necessária e os testes bloqueiam qualquer acesso à rede.

## Pré-requisitos

- Node.js 24 ou superior
- npm

## Comandos

```bash
npm install          # instala as dependências de desenvolvimento
npm run lint         # eslint (flat config + typescript-eslint)
npm run typecheck    # tsc strict, sem emitir arquivos
npm test             # vitest (rede bloqueada no setup)
npm run build        # compila src/ para dist/
npm run preview -- --fixtures tests/fixtures/preview --data 2026-11-28  # prévia em modo sombra
```

## Estrutura

```text
src/
  acessorias/   cliente HTTP e mapeamento da API Acessórias
  domain/       tipos do núcleo (Arquitetura §5)
  rules/        motor de regras determinístico
  privacy/      mascaramento de dados sensíveis
  messaging/    canal, outbox e compositor
  cli/          CLI gerente-virtual
tests/
  fixtures/     dados locais usados no Épico 1
```

Imports absolutos usam o subpath `#src/*` (por exemplo, `import type { Solicitacao } from '#src/domain/index.js'`).

## Prévia da cobrança (modo sombra)

O comando `gerente-virtual preview` lê fixtures locais no formato da Acessórias, mascara
dados sensíveis, decide quem cobrar, compõe as mensagens e as registra no outbox em
**modo sombra**: nada é enviado, sem rede e sem variáveis de ambiente.

```bash
# Direto do código-fonte (tsx)
npx tsx --conditions=source src/cli/index.ts preview --fixtures tests/fixtures/preview --data 2026-11-28
npm run preview -- --fixtures tests/fixtures/preview --data 2026-11-28   # atalho equivalente

# A partir do build
npm ci && npm run build
node dist/cli/index.js preview --fixtures tests/fixtures/preview --data 2026-11-28 --formato json
```

Saída em texto (trecho):

```text
Gerente Virtual — prévia da cobrança da manhã
run_id: run-20261128T110000Z-teste
Data de referência: 28/11/2026 (2026-11-28)
Regras: regras.v1 (provisórias)
Estado: estado.json com 3 item(ns)
MODO SOMBRA: nada foi enviado

== Mensagens (5) ==

--- Para: Ana Souza (201) · 5 itens · msg-04edd31b0a337f8a · rascunho ---
*Olá, Ana!*
Você tem *5 pendências* para tratar. Estas são as prioritárias:

*1. Ateliê Linha Fina ME*
Regularização cadastral do CNPJ
• 49 dias de atraso (prazo 10/10/2026)
• *Ação:* Atraso grave; trate como prioridade e informe o plano de conclusão até 30/11/2026.
...
```

| Parâmetro | Descrição |
|---|---|
| `--fixtures <pasta>` | `users.json`, `requests.json`, `processes.json` (obrigatórios); `companies.json`, `departments.json`, `estado.json`, `cadastro-time.json` (opcionais; WhatsApp e líder, que a Acessórias não informa); `deliveries.json` é ignorado |
| `--data YYYY-MM-DD` | data de referência (obrigatória) |
| `--regras <arquivo>` | arquivo de regras (padrão `rules/regras.v1.json`) |
| `--formato texto\|json` | `json` emite a estrutura estável `gerente-virtual.preview.v1` (ver `--help`) |

Sem `estado.json`, todos os itens usam o estado padrão (0 cobranças, sem discordância) e o
cabeçalho avisa. Códigos de saída: `0` sucesso; `1` fixture ausente/inválida (ou erro
inesperado); `2` argumentos inválidos; `3` arquivo de regras inválido. Mensagens de erro
são mascaradas. As fixtures de exemplo (`tests/fixtures/preview/`) são fictícias e trazem
segredos plantados que nunca podem aparecer na saída.

As variáveis de ambiente estão listadas, vazias, em `.env.example`. Copie-o para `.env`
(nunca versionado) e preencha lá. O CLI carrega o `.env` da pasta atual automaticamente.

## Rodada assistida (Épico 2)

O gestor aprova cada mensagem antes do envio. O modo automático só é liberado depois de
2 semanas de rodada assistida com pelo menos 90% das mensagens aprovadas sem edição.

### Preparação (uma vez)

1. Preencha o `.env`: `ACESSORIAS_BASE_URL`, `ACESSORIAS_API_TOKEN`, `ZAPPY_BASE_URL`,
   `ZAPPY_API_KEY`, `ZAPPY_CONNECTION_ID_TIME` e, se for usar o Claude, `ANTHROPIC_API_KEY`.
2. Confira a conexão do Zappy: `gerente-virtual zappy conexoes`.
3. Crie a pasta de dados `.dados/` (fora do Git) e copie `cadastro-time.example.json` para
   `.dados/cadastro-time.json`, com o WhatsApp, o líder e o modo (`assistido` ou `sombra`)
   de cada colaborador. Quem estiver em `sombra` ou sem WhatsApp não recebe mensagem.

### Todo dia útil

| Horário | Comando | O que faz |
|---|---|---|
| 05h | `gerente-virtual coletar --saida .dados/coletas` | Foto do dia da Acessórias, já mascarada. Busca os comentários das solicitações abertas e o passo atual dos processos atrasados; com centenas de processos leva alguns minutos |
| 07h30 | `gerente-virtual cobrar --fotos .dados/coletas/AAAA-MM-DD --dados .dados [--classificador llm]` | Gera as cobranças como rascunho na fila (nada é enviado) |
| 07h30–08h | `gerente-virtual fila listar --dados .dados` | Revisão do gestor |
| | `gerente-virtual fila ver <id> --dados .dados` | Lê uma mensagem inteira |
| | `gerente-virtual fila editar <id> --texto arquivo.txt --dados .dados` | Ajusta o texto (rascunho) |
| | `gerente-virtual fila descartar <id> --dados .dados` | Descarta uma mensagem |
| | `gerente-virtual fila aprovar <id...>` ou `aprovar --todas --dados .dados` | Aprova |
| 08h | `gerente-virtual enviar --dados .dados` | Prévia do envio |
| 08h | `gerente-virtual enviar --dados .dados --confirmar` | Envia só as aprovadas pelo Zappy. Um envio interrompido fica "pendente de verificação": confira no Zappy e, se não chegou, use `--liberar <id>` |
| durante o dia | `gerente-virtual respostas --dados .dados` | Lê só as conversas de quem recebeu cobrança; discordâncias claras suspendem o item citado ("item 2"), ou todos se não houver número; as ambíguas ficam para o gestor |
| quando houver discordância | `gerente-virtual discordancia listar --dados .dados`; `avisar --fotos <foto>`; depois `aceitar` ou `recusar` com `--motivo` e `--fotos <foto>` | A liderança é avisada, o gestor decide e quem contestou recebe a devolutiva; tudo entra como rascunho |
| 12h30 | `gerente-virtual coletar --saida .dados/coletas-meio-dia --sem-passos` | Recoleta rápida, sem o passo atual dos processos |
| 12h30 | `gerente-virtual conferir --fotos .dados/coletas-meio-dia/AAAA-MM-DD --dados .dados` | Retorno a quem não mexeu e reconhecimento a quem resolveu (vai para a fila) |
| 13h | `fila aprovar` e `enviar --confirmar` | Envia a conferência aprovada |

Toda ação na fila fica na auditoria (`.dados/auditoria.json`) com quem fez (`--usuario` ou
a variável `GERENTE_USUARIO`) e quando. A pasta de dados tem trava: dois comandos não a
alteram ao mesmo tempo. Código de saída `4` indica falha de integração (configuração,
autenticação, rede, coleta parcial ou falha de envio).

## Painel e rotina automática

Dê dois cliques em `iniciar-painel.cmd` (ou rode `gerente-virtual painel --dados .dados`) e abra http://127.0.0.1:4321. A página só abre neste computador.

A rotina nasce **desligada**. Ligada pelo botão do painel (ou `rotina ligar --dados .dados`), ela coleta, gera e envia **sem aprovação** a quem está em `assistido` no `cadastro-time.json`, nos dias úteis, enquanto a janela do painel estiver aberta e o computador ligado. Horários, limite diário (`max_mensagens_dia`, padrão 10) e `feriados` ficam em `.dados/rotina.json`. Discordâncias continuam esperando a sua decisão.

Com `GROQ_API_KEY` no `.env`, os comentários (já mascarados) são classificados pela Groq.
