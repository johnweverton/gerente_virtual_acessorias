# PRD: Gerente de Operação Virtual

**Versão:** 0.1 (rascunho) · **Data:** 2026-11-28 · **Autor:** @pm (Morgan)
**Entradas:** [pesquisa](../research/2026-11-28-gerente-virtual-benchmarking/research.md) · [arquitetura v0.1](../architecture/architecture.md)
**Rastreabilidade:** cada requisito cita a origem: oportunidade da pesquisa (I*, E*, G*), seção da arquitetura (Arq §) ou princípio (P*). Requisitos sem origem não entram (Constitution, Art. IV).

---

## 1. Objetivo

Transformar o agente do guia RTCount (prompt + MCP + tarefa agendada) em um sistema **confiável, auditável e de duas frentes** sobre os dados da Acessórias:

1. **Frente interna:** cobrar o responsável certo, conferir na Acessórias, escalar e aprender com as discordâncias.
2. **Frente externa:** cobrar o cliente quando o atraso depende dele e entregar guias pelo Zappy Contábil.

**Critério único de sucesso:** item **resolvido e registrado na Acessórias**. Resposta no chat não fecha item (P2).

**Diferencial (pesquisa §3.1):** o mercado está saturado em atendimento ao cliente; quase ninguém faz gestão do time com IA. O núcleo do produto é a gestão do time; a frente cliente ataca a causa de boa parte do atraso ("aguardando cliente").

## 2. Personas

| Persona | Necessidade | Como usa |
|---|---|---|
| **Gestor** do escritório | Saber o que está parado e por quê, sem cobrar um a um; manter as regras | Fila de aprovação, discordâncias, regras, painel, briefing e relatório semanal; MCP no Claude para perguntas ad hoc |
| **Líder de setor** | Receber só o que escalou e ver o setor | Mensagens de escalonamento; painel do setor |
| **Colaborador** | Saber o que fazer hoje, em poucas linhas, e poder discordar | Cobrança da manhã e conferência pelo WhatsApp; "Minha página" (só os próprios itens) |
| **Cliente** do escritório (Fase 3) | Saber o que falta enviar e receber guias | WhatsApp pela API Oficial, com templates de utilidade e opt-out |

## 3. Requisitos funcionais

| ID | Requisito | Origem | Épico |
|---|---|---|---|
| FR-1 | Coletar diariamente (dias úteis, 05h) `users`, `departments`, `companies` (com `contacts`, `departments`), `requests` (com `SolInteracoes`), `processes` e `deliveries`, de forma incremental por `DtLastDH`; backfill completo na primeira execução e aos domingos; recoleta leve às 12h30 | Arq §4.1 | 2 |
| FR-2 | Guardar o payload bruto (para reprocessar), as tabelas normalizadas e a foto do dia (`snapshot_dia`) | Arq §4.1, §5 | 2 |
| FR-3 | Elegibilidade por regra em código: entra o item **atrasado ou sem prazo**; prazo futuro não entra | Arq §4.2, P1 | 1 |
| FR-4 | Classificar as interações de cada solicitação em situação, quem trava, protocolo encontrado, próxima data citada e evidências (IDs dos comentários), com saída estruturada. Épico 1: heurística por palavras-chave; Épico 2: LLM | I3, Arq §4.3 | 1, 2 |
| FR-5 | Decidir **situação → ação → destinatário** conforme a tabela de situações (`parada`, `acompanhada`, `depende_colega`, `depende_cliente`, `orgao_publico_protocolo`, `grave`, `sem_retorno`, `em_validacao`) | Arq §4.2 | 1 |
| FR-6 | Regras versionadas (parâmetros como N dias sem comentário e K cobranças até escalar, texto, autor, motivo, vigência); cada decisão grava a versão da regra usada | G1, Arq §4.2 | 1 (arquivo), 3 (banco + tela) |
| FR-7 | Suíte de casos-ouro executada a cada mudança de regra; discordâncias procedentes viram novos casos | Arq §4.2, §5 | 1, 3 |
| FR-8 | Mascarar senhas, tokens e dados sensíveis antes do LLM, de qualquer mensagem, do banco de mensagens e do painel | P6, Arq §4.3, §7 | 1 |
| FR-9 | Compor a cobrança da manhã por pessoa: no máximo 4 itens (o restante resumido), dado concreto, ação em uma linha, prazo e porta aberta para discordar | I1, Arq §4.3 | 1 (modelo), 2 (LLM + envio) |
| FR-10 | Modos de operação `sombra → assistido → automático`, configuráveis por regra e por pessoa | P3 | 1 (sombra), 2 (assistido), 3 (automático) |
| FR-11 | Fila de aprovação: editar, aprovar, descartar e aprovar em lote as mensagens do dia | I4, Arq §4.6 | 2 |
| FR-12 | Outbox transacional com estados `rascunho → aprovada → enviada → entregue → lida → respondida` e idempotência (reexecução não duplica envio) | Arq §4.5 | 1 (núcleo), 2 (persistência + Zappy) |
| FR-13 | Conferência do meio-dia: reler a Acessórias, comparar com a manhã e enviar retorno ou reconhecimento | I2, Arq §4.4 | 2 |
| FR-14 | Receber respostas (webhook do Zappy ou polling a cada 5 min) e interpretar a intenção (`concorda`, `discorda`, `ja_resolvi`, `nova_data`, `duvida`) | Arq §4.3, §4.5 | 3 |
| FR-15 | Discordância → fila de validação → decisão do gestor → nova versão de regra e caso-ouro; item com discordância aberta fica `em_validacao` e não é cobrado | I5, Arq §4.2 | 3 |
| FR-16 | Escalar ao líder do setor após K cobranças sem movimento (`sem_retorno`) e acionar responsável + líder em itens `grave` | I6, Arq §4.2 | 1 (decisão), 3 (envio) |
| FR-17 | Briefing diário do gestor às 08h: 4 KPIs do guia + 5 maiores riscos | I7, Arq §4.4 | 3 |
| FR-18 | Painel do gestor/líderes (KPIs com série histórica por setor e pessoa) e "Minha página" do colaborador (só os próprios itens, motivo da cobrança e botão "discordo") | I8, Arq §4.6 | 3 |
| FR-19 | Relatório semanal (sexta, 16h): métricas, discordâncias e itens cobrados 3 ou mais vezes | G3, Arq §4.4 | 3 |
| FR-20 | Onboarding de clientes: identificar processo parado, em qual passo e por quê | I11 | 3 |
| FR-21 | Pedir documento/informação ao cliente pelo Zappy (API Oficial, template de utilidade) quando a situação for `depende_cliente`, respeitando opt-out | E1, Arq §4.5 | 4 |
| FR-22 | Anexo recebido do cliente volta para a solicitação (`POST /requests/{id}`) com o comentário "recebido via WhatsApp em {data}" | E1, Arq §4.5 | 4 |
| FR-23 | Envio de guias/obrigações com anexo e lembrete D-2, só depois de confirmar que a Acessórias não envia o mesmo por e-mail/portal | E2 | 4 |
| FR-24 | Aviso preventivo interno de obrigações vencendo em D-3 sem progresso, separado da cobrança | I9 | 4 |
| FR-25 | Toda execução tem `run_id` e log (início, fim, status, erros); calendário de feriados nacional + municipal | P5, Arq §4.4 | 2 |
| FR-26 | Log de auditoria: quem aprovou, editou ou decidiu cada mensagem e discordância | Arq §7 | 2, 3 |
| FR-27 | Toda operação do núcleo é acionável por CLI antes de ter tela (prévia, coleta, execução de workflow) | Constitution Art. I | 1, 2 |
| FR-28 | Assistente conversacional do gestor via MCP da Acessórias no Claude (configuração, sem código) | G2 | Fase 0 |

## 4. Requisitos não funcionais

| ID | Requisito | Origem |
|---|---|---|
| NFR-1 | **Determinismo:** a mesma foto + a mesma versão de regras produz as mesmas decisões. O LLM não decide elegibilidade | P1, ADR-005 |
| NFR-2 | **Rastreabilidade:** cada mensagem guarda `run_id`, as decisões e a versão de regra que a justificaram | P5 |
| NFR-3 | **Privacidade:** nenhum segredo de comentário chega a LLM, mensagem, log ou painel (verificado por teste) | P6, Arq §7 |
| NFR-4 | **Credenciais** (Acessórias, Zappy, Anthropic) só em variáveis de ambiente/Supabase Vault; nunca em código, repositório ou mensagem | Arq §7 |
| NFR-5 | **Rate limit:** no máximo 90 req/min contra a Acessórias, com backoff em 429 | CON-1, Arq §4.1 |
| NFR-6 | **Durabilidade e idempotência:** workflows retomam após falha; reexecução não duplica mensagem | ADR-003, Arq §4.5 |
| NFR-7 | **Testabilidade:** núcleo testável sem rede e sem credenciais; `lint`, `typecheck` e `test` obrigatórios; casos-ouro a cada mudança de regra | Constitution Art. V, Arq §4.2 |
| NFR-8 | **Tempo:** datas no fuso `America/Sao_Paulo`; relógio injetável para testes | Arq §4.4 (dias úteis, feriados) |
| NFR-9 | **Acesso:** RLS em todas as tabelas expostas; colaborador vê só os próprios itens | Arq §4.6, §7 |
| NFR-10 | **Canal plugável:** o núcleo não conhece o Zappy, só `MessageChannel` | P4, ADR-006 |
| NFR-11 | **Observabilidade:** duração e falhas por workflow, 429 da Acessórias, falhas de entrega do Zappy, custo de LLM por execução | Arq §8 |
| NFR-12 | **Tom:** mensagens em PT-BR, curtas, com reconhecimento e porta para discordar, para não soar como vigilância | Pesquisa §5 |

## 5. Restrições

| ID | Restrição | Consequência |
|---|---|---|
| CON-1 | Acessórias: **100 req/min em janela deslizante** (429 ao estourar) | Limitador de 90 req/min + backoff; coleta de madrugada |
| CON-2 | Acessórias: paginação por `Pagina`, 20 a 50 registros por página | Percorrer até lista vazia |
| CON-3 | Acessórias: `/deliveries/ListAll` só aceita `DtLastDH` de hoje ou ontem | Coleta diária obrigatória desde o primeiro dia; backfill por empresa |
| CON-4 | Acessórias: erros chegam com **HTTP 200** e chave `"Erro"` | Cliente HTTP trata como falha |
| CON-5 | Acessórias: links de anexo expiram em 60 min | Baixar e reenviar na hora, ou gerar sob demanda |
| CON-6 | Acessórias: sem webhooks documentados | Polling incremental por `DtLastDH` |
| CON-7 | Acessórias: o MCP não envia arquivos | Pipeline usa REST; MCP só para o gestor (ADR-004) |
| CON-8 | Acessórias: documentação no host `develop`; URL de produção e token admin pendentes; datas em `YYYY-MM-DD` e `dd/mm/YYYY` | URL configurável; normalizador de datas; fixtures marcadas como "não confirmadas" até haver amostra real |
| CON-9 | **Zappy: sem documentação pública** de endpoints, webhooks, mídia e templates. Confirmado apenas: URL `https://api-{subdominio}.zapcontabil.chat` e chave de API (via Conexa) | **Spike obrigatório** com o suporte (Fase 0); adaptador isolado atrás de `MessageChannel`; nenhum contrato do Zappy é definitivo antes do spike |
| CON-10 | Zappy/Meta: clientes só pela API Oficial com templates de utilidade aprovados; QR code só para o time. Custo citado (~R$ 0,035/mensagem de utilidade) a confirmar na tabela da Meta | Frente cliente depende de aprovação de templates (Épico 4) |
| CON-11 | Stack: TypeScript; Next.js + Vercel Workflows/Schedules + Supabase (ADR-001 a 003). O Épico 1 é um pacote Node 24 (ESM) sem dependência de framework, para ser reaproveitado pelo app depois | Núcleo isolado de Next.js/Supabase |
| CON-12 | Constitution AIOX: CLI First, Story-Driven, No Invention, Quality First | CLI antes de tela; stories antes de código |
| CON-13 | LGPD: Anthropic, Zappy, Vercel e Supabase como operadores no inventário; opt-out de clientes | Pré-requisito do Épico 4 |
| CON-14 | Pendências do escritório: valores de N e K, horários, lista colaborador ↔ WhatsApp ↔ setor ↔ líder, regras v1 aprovadas | Épico 1 usa valores provisórios marcados; Épico 2 exige os definitivos |

## 6. Métricas de sucesso

| Métrica | Fonte | Meta / referência |
|---|---|---|
| Itens parados (solicitações e processos atrasados) | Guia | Queda contínua. Referência RTCount (03 a 19/11/2026): processos atrasados 29 → 9; solicitações paradas 125 → 49 |
| % resolvido dos cobrados | Guia | Referência RTCount: 88% (processos) e 81% (solicitações); meta definida após 2 semanas de linha de base |
| Itens cobrados 3 ou mais vezes | Guia | Queda semana a semana |
| Cobranças indevidas | Guia | Em queda (critério de saída da Fase 2) |
| % de mensagens aprovadas sem edição | Arq §8 | **≥ 90% por 2 semanas em modo assistido** (critério de saída da Fase 1) |
| Tempo médio até resolução após cobrança; taxa de resposta | Arq §8 | Acompanhar a partir da Fase 2 |
| Itens `depende_cliente` resolvidos; documentos recebidos via WhatsApp | Arq §8 | Queda dos itens "depende de cliente" (critério de saída da Fase 3) |

## 7. Fora de escopo (desta versão)

- Itens da Fase 4: atendimento de 1º nível com IA (E3), satisfação/churn (E4), honorários via `/invoices` (E5), mapa de carga e redistribuição (I10). Reavaliar após a Fase 3.
- Adaptadores Bitrix24, Slack e e-mail (a arquitetura permite, mas não serão construídos agora).
- n8n como orquestrador principal (ADR-001).
- Envio a clientes por QR code (ADR-007).
- Criação de processos, uso do e-Contínuo e qualquer escrita na Acessórias além de comentar/anexar em solicitações.
- Integração com ERPs (Domínio, Omie) e aplicativo móvel.

## 8. Épicos

| Épico | Nome | Fase do roadmap | Depende de | Critério de saída |
|---|---|---|---|---|
| **1** | [Núcleo do agente em modo sombra (sem credenciais externas)](../stories/epics/epic-1-nucleo-offline/EPIC.md) | Fase 1, parte offline (roda em paralelo à Fase 0) | — | CLI `gerente-virtual preview` gera a cobrança da manhã a partir de fixtures; casos-ouro verdes; zero chamadas de rede nos testes |
| **2** | MVP interno conectado: spike Zappy, coletor real + Supabase, classificação por LLM, fila de aprovação, cobrança da manhã e conferência do meio-dia via Zappy, workflows agendados | Fases 0 e 1 | Épico 1; spike Zappy; token Acessórias; CON-14 | 2 semanas em modo assistido com ≥ 90% das mensagens aprovadas sem edição |
| **3** | Aprender e medir: respostas e discordâncias → regras versionadas, escalonamento ao líder, briefing do gestor, painel + "Minha página", relatório semanal, onboarding parado | Fase 2 | Épico 2 | Envio automático liberado; cobranças indevidas em queda |
| **4** | Frente cliente: cobrança de documentos, anexos de volta na Acessórias, guias + lembrete D-2, aviso preventivo D-3 | Fase 3 | Épico 3; templates aprovados na Meta; CON-13 | Queda dos itens "depende de cliente" |

**Fase 0 (Descoberta)** não é épico de código: MCP no Claude do gestor (FR-28), perguntas do passo 2 do guia, regras v1 escritas, mapa de colaboradores. O **spike Zappy** é a primeira story do Épico 2.

## 9. Riscos principais

| Risco | Impacto | Mitigação |
|---|---|---|
| API do Zappy não suportar webhook, mídia ou templates | Alto: Épicos 2 a 4 | Spike na Fase 0; `MessageChannel` + outbox; fallback por polling |
| Fixtures do Épico 1 divergirem do payload real da Acessórias | Médio: retrabalho no normalizador | Montar fixtures a partir da documentação; trocar por amostras reais anonimizadas no Épico 2 |
| IA cobrar indevidamente | Alto: perda de confiança | Elegibilidade em código, modo sombra/assistido, casos-ouro |
| Time enxergar como vigilância | Alto: adoção | Reconhecimento, porta para discordar, página só da própria pessoa |
| Vazamento de senhas de portal citadas em comentários | Alto: segurança/LGPD | Mascaramento antes de qualquer saída (FR-8) |
| Perder a janela de `deliveries` (CON-3) | Médio: buracos no histórico | Coleta diária desde o primeiro dia; backfill por empresa |
