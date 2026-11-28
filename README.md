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
Bom dia, Ana! Estes itens precisam da sua atenção hoje:

1. Ateliê Linha Fina ME — Regularização cadastral do CNPJ
   49 dias de atraso (prazo 10/10/2026)
   Ação: atraso grave; trate como prioridade e informe o plano de conclusão até 28/11/2026.
...
```

| Parâmetro | Descrição |
|---|---|
| `--fixtures <pasta>` | `users.json`, `requests.json`, `processes.json` (obrigatórios); `companies.json`, `departments.json`, `estado.json` (opcionais); `deliveries.json` é ignorado |
| `--data YYYY-MM-DD` | data de referência (obrigatória) |
| `--regras <arquivo>` | arquivo de regras (padrão `rules/regras.v1.json`) |
| `--formato texto\|json` | `json` emite a estrutura estável `gerente-virtual.preview.v1` (ver `--help`) |

Sem `estado.json`, todos os itens usam o estado padrão (0 cobranças, sem discordância) e o
cabeçalho avisa. Códigos de saída: `0` sucesso; `1` fixture ausente/inválida (ou erro
inesperado); `2` argumentos inválidos; `3` arquivo de regras inválido. Mensagens de erro
são mascaradas. As fixtures de exemplo (`tests/fixtures/preview/`) são fictícias e trazem
segredos plantados que nunca podem aparecer na saída.

As variáveis de ambiente previstas para os próximos épicos estão listadas, vazias, em `.env.example`.
