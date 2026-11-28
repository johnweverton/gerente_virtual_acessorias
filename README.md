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

As variáveis de ambiente previstas para os próximos épicos estão listadas, vazias, em `.env.example`.
