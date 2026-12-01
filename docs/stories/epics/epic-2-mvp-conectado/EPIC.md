# Épico 2: MVP interno conectado (rodada assistida via Zappy)

**Status:** InProgress — Parte A concluída (2.1 a 2.6 Done, gates PASS); Parte B: 2.7 Done (gate CONCERNS); 2.8 e 2.9 pendentes · **Data:** 2026-11-28 · **Dono:** @pm (Morgan)
**PRD:** [`docs/prd/prd.md`](../../../prd/prd.md) §8 · **Spike Zappy:** [`docs/research/2026-11-28-zappy-api-spike.md`](../../../research/2026-11-28-zappy-api-spike.md) · **Depende de:** Épico 1 (Done)

---

## 1. Objetivo

Levar o núcleo do Épico 1 (modo sombra sobre fixtures) para uma **rodada assistida real**. O agente coleta a Acessórias, classifica os comentários com o Claude, gera as mensagens numa fila de aprovação, envia pelo Zappy o que o gestor aprovar, recebe as respostas e faz a conferência do meio-dia. Tudo acionável por CLI (Constitution Art. I).

**Critério de saída (PRD §8):** 2 semanas em modo assistido, com pelo menos 90% das mensagens aprovadas sem edição.

## 2. Escopo

O épico tem duas partes, separadas pela dependência de credenciais:

- **Parte A (stories 2.1 a 2.6):** implementável e testável **sem credenciais**, com `fetch` e SDK mockados, como no Épico 1 (NFR-7). As credenciais só entram no teste real.
- **Parte B (stories 2.7 a 2.9):** precisa de credenciais e infraestrutura do escritório (token da Acessórias, chave do Zappy, chave da Anthropic, projeto Supabase). Só começa quando a pendência de credenciais (CON-14) estiver resolvida.

**Fora do escopo:** painel web e "Minha página" (Épico 3), aprendizado por discordâncias (Épico 3), frente cliente (Épico 4).

## 3. Stack e convenções

As mesmas do Épico 1: Node 24, TypeScript strict (ESM), vitest, eslint e o alias `#src`. Mais estas:
- **Claude:** SDK oficial `@anthropic-ai/sdk`. Modelos conforme Arq §4.3. Saída estruturada validada por schema.
- **Credenciais:** só por variável de ambiente (`.env`, nunca versionado): `ACESSORIAS_BASE_URL`, `ACESSORIAS_API_TOKEN`, `ZAPPY_BASE_URL`, `ZAPPY_API_KEY`, `ZAPPY_CONNECTION_ID_TIME`, `ZAPPY_CONNECTION_ID_OFICIAL`, `ANTHROPIC_API_KEY`.
- **Estado local da Parte A:** `Store` com implementação em arquivos JSON (`.dados/`, no `.gitignore`). O adaptador Supabase entra na 2.8, atrás da mesma interface.

## 4. Stories

### Parte A: sem credenciais

| Story | Título | Requisitos | Depende de |
|---|---|---|---|
| **2.1** | ZappyChannel real: envio de texto, documento e template; status de entrega; conexões e templates; CLI `zappy` | FR-12, FR-14 (status), CON-9, CON-10, NFR-4, NFR-10 | Épico 1 |
| **2.2** | Coletor real da Acessórias: CLI `coletar` grava a foto do dia no formato das fixtures, com cursor incremental e `run_id` | FR-1, FR-2, FR-25, FR-27, CON-1 a CON-4 | Épico 1 |
| **2.3** | Store de estado e execuções: estado por item, outbox persistente, registro de execuções e auditoria, em arquivos JSON | FR-12, FR-25, FR-26, NFR-2, NFR-6 | Épico 1 |
| **2.4** | Classificador de comentários com o Claude: saída estruturada, mascaramento antes do envio, cache por hash, fallback heurístico, métrica de custo | FR-4, FR-8, NFR-1, NFR-3, NFR-11 | Épico 1 |
| **2.5** | Recebimento e interpretação de respostas: polling `GET /api/messages`, cursor, intenção (`concorda`, `discorda`, `ja_resolvi`, `nova_data`, `duvida`) | FR-14, FR-15 (só marcar `discordanciaAberta`) | 2.1, 2.3 |
| **2.6** | Rodada assistida por CLI: `cobrar` gera rascunhos na fila; `fila` lista, aprova, edita e descarta; `enviar` manda as aprovadas; `conferir` faz a conferência do meio-dia | FR-10, FR-11, FR-13, FR-16, FR-26, FR-27 | 2.1 a 2.5 |

### Parte B: credenciais e infraestrutura

Renumeração em 2026-11-30: com o token da Acessórias disponível, a 2.7 passou a ser a adequação ao formato real; o Supabase virou 2.8 e o agendamento, 2.9.

| Story | Título | Requisitos |
|---|---|---|
| **2.7** | Adequar a coleta ao formato real da Acessórias: mapper, detalhes, paginação instável e fixtures | FR-1, FR-8, NFR-3, NFR-5 |
| **2.8** | Persistência no Supabase (migrações do Arq §5, RLS, adaptador do `Store`) | FR-2, NFR-9 |
| **2.9** | Agendamento (05h coleta, 07h30 cobrança, 12h30 conferência), feriados e primeira rodada assistida real | FR-1, FR-25, NFR-6 |
| **2.10** | Cobrar todos os responsáveis de uma solicitação (decisão do gestor em 2026-12-01) | FR-9, FR-16 |
| **2.11** | Respostas só do time, discordância por item e decisão do gestor | FR-14, FR-15 (parcial), FR-26 | 2.5, 2.6 |
| **2.12** | Aviso à liderança e devolutiva da discordância | FR-15 (parcial), FR-26 | 2.11 |
| **2.13** | Layout das mensagens no WhatsApp, com agrupamento de pendências repetidas | FR-9, NFR-12 | 2.12 |

## 5. Definição de pronto do épico (Parte A)

- Stories 2.1 a 2.6 em Done, com gate do @qa.
- `npm run lint`, `typecheck`, `test` e `build` verdes. Nenhum teste usa rede (o bloqueio de rede do Épico 1 continua ativo).
- O fluxo `coletar → cobrar → fila aprovar → enviar → conferir` roda ponta a ponta com mocks num teste de integração.
- A varredura de segredos cobre também o que vai ao LLM e o que vai ao Zappy.

## 6. Executores

@sm cria as stories · @po valida · @dev implementa · @qa faz o gate · @devops faz o push. Todos rodam em **primeiro plano** (ativação por Skill).

## 7. Decisões do PM

- **D1:** o estado local da Parte A fica em arquivos JSON, atrás de uma interface `Store`. **Motivo:** permite a rodada assistida já no PC do escritório, sem esperar o Supabase. A 2.8 troca o adaptador.
- **D2:** a `CommentClassifier` passa a ser **assíncrona** (o LLM exige). A heurística do Épico 1 vira o fallback.
- **D3:** a entrada de respostas é por **polling** (o spike não achou o corpo do webhook "Mensagens"). O webhook fica para quando o suporte do Zappy documentar o formato.
- **D4:** na Parte A, o envio para clientes (templates) fica implementado no canal, mas **o fluxo não manda nada para clientes**. A frente cliente é o Épico 4.

## 8. Riscos

| # | Risco | Mitigação |
|---|---|---|
| R1 | Payload real da Acessórias diferente das fixtures | O coletor guarda o bruto; o mapper é o único ponto de ajuste; teste real na 2.7 |
| R2 | Formato real das respostas do Zappy diferente do Swagger | Contrato isolado em `zappy-channel.ts`; teste real com uma mensagem interna na 2.9 |
| R3 | Custo ou latência do LLM | Cache por hash de conteúdo; reclassificação só com interação nova; métrica de custo por execução |
| R4 | Envio duplicado | Outbox idempotente persistido (2.3) e chave de idempotência por destinatário + data + itens |
