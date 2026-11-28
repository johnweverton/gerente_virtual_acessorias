# Épico 1: Núcleo do agente em modo sombra (sem credenciais externas)

**Status:** Done (6/6 stories, gates PASS sobre 940a57a) · **Data:** 2026-11-28 · **Dono:** @pm (Morgan)
**PRD:** [`docs/prd/prd.md`](../../../prd/prd.md) · **Arquitetura:** [`docs/architecture/architecture.md`](../../../architecture/architecture.md)
**Fase do roadmap:** Fase 1, parte offline (roda em paralelo à Fase 0)

---

## 1. Objetivo

Entregar o núcleo determinístico do Gerente Virtual (cliente da Acessórias, motor de regras, mascaramento, mensageria e CLI) **100% implementável e testável sem tokens da Acessórias, do Zappy ou da Anthropic**, usando fixtures e mocks. O resultado observável é o comando `gerente-virtual preview`, que mostra a cobrança da manhã que *seria* enviada, sem enviar nada (modo sombra, P3).

**Por que agora:** o spike do Zappy, o token da Acessórias e os parâmetros N/K dependem de terceiros (CON-9, CON-8, CON-14). Este épico tira o caminho crítico dessas pendências: quando elas chegarem, o Épico 2 só pluga adaptadores reais.

## 2. Escopo

**Dentro:** FR-3, FR-4 (heurística), FR-5, FR-6 (arquivo), FR-7 (suíte), FR-8, FR-9 (modelo), FR-10 (só sombra), FR-12 (núcleo em memória), FR-16 (decisão), FR-27 (CLI).

**Fora (vai para o Épico 2 ou depois):** coletor agendado, Supabase, classificação por LLM, redação por LLM, fila de aprovação web, envio real pelo Zappy, conferência do meio-dia, calendário de feriados.

## 3. Stack e convenções

| Item | Decisão |
|---|---|
| Runtime | Node 24, TypeScript em ESM (`"type": "module"`, `module: NodeNext`) |
| Pacote | Único, código em `src/`, sem dependência de Next.js/Supabase (CON-11) |
| Qualidade | `tsc` strict, `eslint` (flat config + typescript-eslint), `vitest` |
| Scripts | `lint`, `typecheck`, `test`, `build` (todos obrigatórios antes de marcar story como pronta) |
| Imports | Absolutos via subpath imports do `package.json` (`#src/*`), conforme Art. VI |
| Rede | **Proibida nos testes:** setup do vitest falha se `fetch` global for chamado |
| Tempo | Relógio injetável; datas em `America/Sao_Paulo` (NFR-8) |

## 4. Stories

| Story | Título | Depende de | Executor |
|---|---|---|---|
| 1.1 | Scaffold do projeto e modelo de domínio | — | @dev |
| 1.2 | Cliente HTTP da Acessórias | 1.1 | @dev |
| 1.3 | Motor de regras determinístico + casos-ouro | 1.1 | @dev |
| 1.4 | Mascaramento de dados sensíveis | 1.1 | @dev |
| 1.5 | Mensageria: canal, outbox e compositor | 1.1, 1.3, 1.4 | @dev |
| 1.6 | CLI `gerente-virtual preview` (modo sombra) | 1.2, 1.3, 1.4, 1.5 | @dev |

Ordem sugerida: 1.1 → (1.2, 1.3, 1.4 em paralelo) → 1.5 → 1.6.

### 1.1 Scaffold do projeto e modelo de domínio

**Objetivo:** base executável com qualidade automatizada e os tipos de domínio que todas as outras stories usam.

**Critérios de aceite:**
1. `package.json` com `"type": "module"`, `engines.node >= 24`, `bin.gerente-virtual` e scripts `lint`, `typecheck`, `test`, `build`; `npm run lint`, `npm run typecheck` e `npm test` passam no repositório recém-criado.
2. `tsconfig.json` com `strict: true` e `module`/`moduleResolution` `NodeNext`; `build` gera `dist/`.
3. Estrutura `src/` com módulos vazios ou mínimos: `acessorias/`, `domain/`, `rules/`, `privacy/`, `messaging/`, `cli/`; `tests/fixtures/` criado.
4. `src/domain/` define os tipos do núcleo derivados da Arq §5 (colaborador, departamento, empresa, solicitação, interação, processo, entrega, decisão, mensagem), sem campos inventados além dos listados.
5. Setup do vitest bloqueia `fetch` global (um teste prova que a chamada falha).
6. `.gitignore` cobre `node_modules/`, `dist/`, `.env*` (exceto `.env.example`) e `coverage/`.
7. `.env.example` lista `ACESSORIAS_BASE_URL`, `ACESSORIAS_API_TOKEN`, `ZAPPY_SUBDOMINIO`, `ZAPPY_API_KEY`, `ANTHROPIC_API_KEY` **com valores vazios**, comentando que nenhuma é necessária no Épico 1.
8. `README.md` curto: objetivo, pré-requisitos, comandos e aviso de que o Épico 1 roda só com fixtures.

### 1.2 Cliente HTTP da Acessórias

**Objetivo:** módulo único e reutilizável para a REST da Acessórias, que respeita as restrições CON-1 a CON-4 e CON-8.

**Critérios de aceite:**
1. `fetch` e relógio/`sleep` são injetáveis; todos os testes usam fakes (nenhuma chamada real).
2. Autenticação por header `Authorization: Bearer {token}`; URL base configurável (padrão vazio, sem host hardcoded de produção).
3. Limitador de **90 req/min em janela deslizante**: teste com relógio falso prova que a 91ª requisição dentro de 60 s espera até a janela liberar.
4. HTTP 429 → backoff exponencial com jitter e limite de tentativas configurável; esgotado o limite, lança erro tipado. Teste cobre sucesso após 429 e falha após esgotar.
5. **HTTP 200 com chave `"Erro"`** no JSON → lança `AcessoriasApiError` com a mensagem original (mascarada pela 1.4 quando disponível). Teste dedicado.
6. Paginação por `Pagina`, começando em 1, até vir lista vazia; teste com 3 páginas + página vazia retorna todos os registros na ordem.
7. Normalizador de datas aceita `YYYY-MM-DD` e `dd/mm/YYYY` e devolve `YYYY-MM-DD`; vazio/inválido vira `null` (item "sem prazo"). Testes de tabela para os dois formatos e inválidos.
8. Métodos de leitura para os recursos da pesquisa §2.1 usados pelo núcleo: `users`, `departments`, `companies`, `requests`, `processes`, `deliveries`. `deliveries` com `DtLastDH` diferente de hoje/ontem é rejeitado localmente (CON-3).
9. Fixtures em `tests/fixtures/acessorias/` montadas a partir da documentação da API e marcadas no README da pasta como **"formato não confirmado com dado real"** (risco R1).

### 1.3 Motor de regras determinístico + casos-ouro

**Objetivo:** dado o estado do dia, decidir de forma explicável quem cobrar, por quê e como (FR-3, FR-5, FR-6, FR-7, FR-16).

**Critérios de aceite:**
1. **Elegibilidade:** item atrasado (prazo < hoje) ou sem prazo entra; prazo futuro não entra. Ver [AUTO-DECISION] sobre prazo igual a hoje.
2. Interface `CommentClassifier` com a mesma forma de saída prevista para o LLM (Arq §4.3): situação sugerida, quem trava, protocolo encontrado, próxima data citada, IDs de comentários usados como evidência.
3. Implementação `HeuristicCommentClassifier` por palavras-chave, com listas lidas do arquivo de regras (por exemplo, "aguardando cliente" → `depende_cliente`; "protocolo" + nome de órgão → `orgao_publico_protocolo`; menção a colega cadastrado → `depende_colega` com `quem_trava`).
4. Situações suportadas: `parada`, `acompanhada`, `depende_colega`, `depende_cliente`, `orgao_publico_protocolo`, `grave`, `sem_retorno`, `em_validacao`, com ação e destinatário conforme a tabela da Arq §4.2. A precedência entre situações é parâmetro do arquivo de regras (ver [AUTO-DECISION]).
5. **Regras versionadas** em arquivo (`rules/regras.v1.json` ou equivalente) com `versao`, `autor`, `motivo`, `vigente_desde` e parâmetros `N` (dias sem comentário), `K` (cobranças até escalar) e limites de `grave`; valores iniciais marcados como **provisórios** (CON-14). Arquivo inválido é rejeitado com erro claro (validação de schema).
6. Cada `Decisao` grava `regra_versao_id` e a justificativa (dados e regra que levaram à situação).
7. Funções puras: mesma entrada + mesma versão de regras + mesma data → mesma saída (teste de determinismo, NFR-1).
8. **Suíte de casos-ouro** em `tests/golden/` com ao menos um caso por situação e casos de borda (sem prazo, prazo hoje, prazo futuro, exatamente N dias, exatamente K cobranças, colega citado inexistente). Roda em `npm test`.

### 1.4 Mascaramento de dados sensíveis

**Objetivo:** garantir que nenhum segredo citado em comentário saia do núcleo (FR-8, NFR-3).

**Critérios de aceite:**
1. Função pura `mask(texto)` com lista de padrões configurável: `senha:`/`senha =`/`password`, `login`+`senha` na mesma linha, tokens `Bearer ...`, sequências longas tipo chave de API, CPF completo.
2. O valor mascarado é substituído por marcador fixo (por exemplo, `[REDACTED]`), preservando o restante do texto legível.
3. Testes de tabela com positivos e negativos (texto comum sem segredo não é alterado; números de protocolo não são mascarados).
4. Teste de propriedade/varredura: todos os segredos plantados nas fixtures **não aparecem** em nenhuma saída do núcleo (corpo de mensagem, saída do CLI, mensagens de erro).
5. Mascaramento é aplicado ao converter interações para o domínio (campo `texto_mascarado`, Arq §5), antes do classificador e do compositor.

### 1.5 Mensageria: canal, outbox e compositor

**Objetivo:** montar e registrar as mensagens da cobrança sem depender do Zappy (FR-9, FR-10, FR-12; NFR-6, NFR-10).

**Critérios de aceite:**
1. Interface `MessageChannel` conforme Arq §4.5 (`send`, `parseInbound`, `fetchInbound?`).
2. `FakeChannel` para testes registra chamadas e permite simular sucesso/erro.
3. `ZappyChannel` **provisório**: lê `ZAPPY_SUBDOMINIO`/`ZAPPY_API_KEY`, monta a URL `https://api-{subdominio}.zapcontabil.chat`, e todo trecho de contrato não confirmado é marcado `PENDENTE-SPIKE` (CON-9). Testado só com `fetch` falso; não é usado pelo CLI neste épico.
4. Outbox com estados `rascunho → aprovada → enviada → entregue → lida → respondida` (mais `descartada` a partir de `rascunho`, Arq §4.6); transição inválida lança erro. Repositório por interface, com implementação em memória (Supabase no Épico 2).
5. **Idempotência:** chave derivada de destinatário + data + itens; registrar a mesma mensagem duas vezes não cria duplicata; falha de envio mantém a mensagem reenviável sem duplicar.
6. **Modo sombra:** com `modo = sombra`, nenhuma mensagem sai de `rascunho` e `send` nunca é chamado (teste com `FakeChannel` conta zero chamadas).
7. Compositor por pessoa a partir das decisões: **no máximo 4 itens**, o restante como "e mais X itens"; cada item com dado concreto (empresa, título, dias de atraso), ação em uma linha e prazo; fecho com porta aberta para discordar. Itens ordenados por gravidade e dias de atraso.
8. Cada mensagem guarda `run_id`, IDs das decisões e `regra_versao_id` (NFR-2). Testes de snapshot do texto composto para 1, 4 e 7 itens.

### 1.6 CLI `gerente-virtual preview` (modo sombra)

**Objetivo:** prova ponta a ponta do núcleo pela linha de comando (CLI First, Art. I).

**Critérios de aceite:**
1. `gerente-virtual preview --fixtures <pasta> --data YYYY-MM-DD [--regras <arquivo>] [--formato texto|json]` lê fixtures JSON no formato da Acessórias, normaliza (1.2), mascara (1.4), decide (1.3), compõe e registra na outbox (1.5) e imprime a prévia.
2. Saída em texto: cabeçalho com `run_id`, data, versão das regras e "MODO SOMBRA: nada foi enviado"; uma mensagem por destinatário; resumo dos itens não cobrados (`acompanhada`, `orgao_publico_protocolo`, `em_validacao`) e dos `depende_cliente` (reservados para a Fase 3).
3. `--formato json` emite estrutura estável (decisões + mensagens) para uso por scripts.
4. Nenhuma chamada de rede e nenhuma variável de ambiente exigida; teste de integração roda o CLI sobre `tests/fixtures/` e compara com snapshot.
5. Códigos de saída: `0` sucesso; diferente de zero para fixture ausente/inválida ou arquivo de regras inválido, com mensagem de erro mascarada.
6. `--help` documenta todos os parâmetros; README atualizado com um exemplo de execução.

## 5. Definição de pronto do épico

- [ ] Stories 1.1 a 1.6 em `Done` com gate do @qa `PASS` ou `CONCERNS` aceitos.
- [ ] `npm run lint`, `npm run typecheck` e `npm test` verdes; cobertura ≥ 80% em `rules/`, `acessorias/`, `privacy/` e `messaging/`.
- [ ] `gerente-virtual preview` roda em máquina limpa só com `npm ci && npm run build`, sem `.env`.
- [ ] Nenhum segredo das fixtures aparece em saída (varredura ponta a ponta da 1.6 verde, com harness da 1.4; Decisão do PO 5).
- [ ] Casos-ouro cobrem as 8 situações.

## 6. Executores (fluxo SDC)

| Papel | Agente | Responsabilidade |
|---|---|---|
| Cria stories | @sm (River) | `*draft` de 1.1 a 1.6 a partir deste épico, em `docs/stories/` |
| Valida | @po (Pax) | `*validate-story-draft` (checklist de 10 pontos) |
| Implementa | @dev (Dex) | `*develop` com lint/typecheck/test antes de marcar pronto |
| Gate | @qa (Quinn) | `*qa-gate` por story |
| Revisão técnica | @architect (Aria) | Revisar a estrutura de módulos da 1.1 e a precedência de situações da 1.3 |
| Push/PR | @devops (Gage) | Exclusivo |

## 7. Decisões autônomas

- [AUTO-DECISION] Prazo igual a hoje é elegível? → **Não** (só prazo < hoje é atrasado). Motivo: "prazo futuro não entra" e a cobrança é de atraso; avisos de vencimento próximo são o FR-24 (D-3). Confirmar com o gestor nas regras v1.
- [AUTO-DECISION] Precedência entre situações → `em_validacao` > `sem_retorno` > `grave` > `orgao_publico_protocolo` > `depende_cliente` > `depende_colega` > `acompanhada` > `parada`, como parâmetro versionado. Motivo: discordância aberta suspende cobrança (Arq §4.2); escalonamento e gravidade superam a recência do comentário. Validar com @architect e o gestor.
- [AUTO-DECISION] Contagem de N em dias corridos no Épico 1 → calendário de dias úteis e feriados entra no Épico 2 junto com a tabela `feriado`. Motivo: o épico não tem banco nem calendário.
- [AUTO-DECISION] Sem link no compositor ("e mais X itens" em texto) → o link para "Minha página" entra no Épico 3, quando a página existir.
- [AUTO-DECISION] Tipos de domínio na 1.1 (e não na 1.2) → permite fazer 1.2, 1.3 e 1.4 em paralelo.

### Decisões do PO (2026-11-28, Pax, na validação das stories 1.1 a 1.6)

Estas decisões prevalecem sobre o texto das §4 e §5 quando houver diferença; as stories já as incorporam.

1. **`vezes_cobrado` e discordância aberta:** no Épico 1 entram como estado explícito de entrada do motor, no arquivo de fixture `estado.json` (por item: `vezesCobrado`, `ultimaCobrancaEm`, `discordanciaAberta`). Persistência real fica para o épico com Supabase. Afeta 1.3 (AC 9) e 1.6 (AC 7).
2. **Precedência das situações:** mantida a proposta do @pm (§7 acima), marcada como **"provisória — confirmar com o gestor"**. Afeta 1.3.
3. **Escopo de elegibilidade:** solicitações **e** processos (ambos têm prazo e responsável). Entregas/obrigações (`deliveries`) só são modeladas e lidas pelo cliente HTTP; não entram no motor de regras no Épico 1. Afeta 1.1, 1.2, 1.3, 1.5 e 1.6.
4. **Mapeamento de campos da API:** isolado em um único módulo, `src/acessorias/mapper.ts`, com fixtures marcadas "formato não confirmado". Afeta 1.2 (AC 10) e 1.6.
5. **Varredura de segredos ponta a ponta:** é AC da 1.6 (AC 8); a 1.4 testa a função isoladamente e entrega o harness. Afeta 1.4 (AC 4), 1.6 e a §5.
6. **Campos extras em `Decisao`/`Mensagem`:** aceitos (`Decisao.justificativa`; `Mensagem.decisao_ids`, `regra_versao_id`, `chave_idempotencia`); o tipo nasce completo na 1.1. Afeta 1.1, 1.3 e 1.5.

Decisões derivadas registradas nas stories como [AUTO-DECISION]: item sem entrada no `estado.json` usa estado padrão (1.3); "sem movimento" = nenhuma interação após `ultimaCobrancaEm` (1.3); título de processo no compositor = `matriz` + `passo_atual` (1.5); `estado.json` ausente no CLI = estado padrão com aviso no cabeçalho (1.6).

## 8. Riscos

| # | Risco | Prob. | Impacto | Mitigação |
|---|---|---|---|---|
| R1 | Fixtures divergirem do payload real da Acessórias (campos de `SolInteracoes`, formatos de data) | Média | Médio | Fixtures a partir da documentação, marcadas como não confirmadas; normalizador isolado; trocar por amostras reais anonimizadas no Épico 2 |
| R2 | Heurística de comentários com baixa precisão | Alta | Baixo | É provisória e não vai para produção sem LLM + modo assistido; mesma interface do LLM (Épico 2) |
| R3 | Valores provisórios de N, K e limites de `grave` virarem padrão sem decisão do gestor | Média | Médio | Marcados como provisórios no arquivo de regras; CON-14 bloqueia o Épico 2 |
| R4 | Adaptador Zappy provisório criar falsa sensação de integração pronta | Média | Médio | Marcação `PENDENTE-SPIKE`; fora do caminho do CLI; spike é a story 2.1 |
| R5 | Pacote único precisar ser reorganizado quando o app Next.js entrar | Média | Baixo | Núcleo sem dependência de framework (CON-11); @architect decide o layout no Épico 2 |

## 9. Encerramento

| Story | Status | Gate | Revisão | Chave |
|---|---|---|---|---|
| 1.1 | Done | PASS | 940a57a | [closure-key: 1.1:commit:940a57a] |
| 1.2 | Done | PASS | 940a57a | [closure-key: 1.2:commit:940a57a] |
| 1.3 | Done | PASS | 940a57a | [closure-key: 1.3:commit:940a57a] |
| 1.4 | Done | PASS | 940a57a | [closure-key: 1.4:commit:940a57a] |
| 1.5 | Done | PASS | 940a57a | [closure-key: 1.5:commit:940a57a] |
| 1.6 | Done | PASS | 940a57a | [closure-key: 1.6:commit:940a57a] |

## 10. Rastreabilidade (verificação do @pm em primeiro plano, 2026-11-28)

Todos os 25 requisitos citados no épico e nas stories existem no PRD (nenhum órfão). Requisitos do escopo sem citação explícita nas stories foram mapeados abaixo:

| Requisito | Story | Evidência |
|---|---|---|
| FR-4 (classificação heurística das interações) | 1.3 | `src/rules/classifier.ts` (`CommentClassifier`), `tests/rules/classifier.test.ts` |
| FR-27 (CLI First) | 1.6 | `src/cli/index.ts` (`gerente-virtual preview`), `tests/cli/preview.test.ts` |
| FR-24 (aviso preventivo D-3) | fora do Épico 1 | Citado só para justificar que prazo igual a hoje não entra; planejado no Épico 4 |
