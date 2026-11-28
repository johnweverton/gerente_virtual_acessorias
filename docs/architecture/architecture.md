# Arquitetura: Gerente de Operação Virtual

**Versão:** 0.1 (proposta) · **Data:** 2026-11-28
**Pesquisa de base:** [`docs/research/2026-11-28-gerente-virtual-benchmarking/research.md`](../research/2026-11-28-gerente-virtual-benchmarking/research.md)

---

## 1. Objetivo

Evoluir o agente do guia (prompt + MCP + tarefa agendada) para um **sistema confiável, auditável e de duas frentes**:

1. **Frente interna:** cobrar o time, conferir na Acessórias, escalar e aprender (núcleo do guia).
2. **Frente externa:** cobrar o cliente quando o atraso depende dele, entregar guias e responder dúvidas, pelo **Zappy Contábil**.

As duas frentes leem o **mesmo dado** (foto diária da Acessórias) e são medidas pelo **mesmo critério**: item resolvido e registrado no sistema.

## 2. Princípios de arquitetura

| # | Princípio | Consequência prática |
|---|---|---|
| P1 | **Regras decidem, IA interpreta e escreve** | Quem é elegível para cobrança é decidido por código (regras versionadas). O LLM só classifica comentários e respostas (saída estruturada) e redige mensagens |
| P2 | **A verdade está na Acessórias** | Conferência sempre relê a Acessórias; resposta no chat não fecha item |
| P3 | **Humano no circuito até provar confiança** | Modos `sombra → assistido → automático`, configuráveis por regra e por pessoa |
| P4 | **Canal é plugável** | Zappy é o primeiro adaptador de `MessageChannel`; Bitrix24/Slack/e-mail entram sem mexer no núcleo |
| P5 | **Tudo é rastreável** | Cada execução tem `run_id`; cada mensagem guarda as regras e os dados que a justificaram |
| P6 | **Privacidade por padrão** | Senhas e dados sensíveis mascarados antes de chegar ao LLM ou a uma mensagem |

## 3. Visão geral

```mermaid
flowchart LR
  subgraph Fontes
    ACS[(Acessórias<br/>REST API)]
    MCP[Acessórias MCP]
  end

  subgraph Plataforma["Plataforma (Vercel + Supabase)"]
    ING[Coletor incremental<br/>madrugada]
    DB[(Supabase Postgres<br/>foto diária + histórico)]
    RULES[Motor de regras<br/>versionadas]
    AI[Camada de IA<br/>Claude]
    ORQ[Orquestrador<br/>Workflows + Schedules]
    APR[Fila de aprovação]
    OUT[Outbox de mensagens]
    IN[Webhook / polling<br/>de respostas]
    WEB[Painel do gestor<br/>+ página individual]
  end

  subgraph Canais
    ZAP[Zappy Contábil<br/>WhatsApp]
  end

  GEST((Gestor))
  TIME((Colaboradores))
  CLI((Clientes))

  ACS --> ING --> DB
  ORQ --> ING
  ORQ --> RULES
  DB --> RULES --> AI --> APR --> OUT --> ZAP
  ZAP --> TIME
  ZAP --> CLI
  TIME --> ZAP
  CLI --> ZAP
  ZAP --> IN --> AI
  IN --> DB
  OUT -. anexo/comentário .-> ACS
  DB --> WEB
  GEST --> WEB
  GEST --> MCP
  MCP --> ACS
```

**Uso do MCP vs REST:** o MCP fica para o gestor conversar com os dados no Claude (exploração, perguntas ad hoc). O pipeline agendado usa a **REST**, porque precisa de paginação controlada, coleta incremental, retry e anexos, coisas que o MCP não oferece.

## 4. Componentes

### 4.1 Coletor (Ingestão)

- **Quando:** todo dia útil às 05h (Vercel Schedules) e uma recoleta leve às 12h30 antes da conferência.
- **O quê:** `users`, `departments`, `companies` (com `contacts`, `departments`), `requests` (com `SolInteracoes`), `processes`, `deliveries` do período.
- **Como:** incremental por `DtLastDH`; backfill completo na primeira execução e semanalmente aos domingos.
- **Cliente HTTP da Acessórias** (módulo único, reaproveitado por todos):
  - limitador de taxa de 90 req/min (folga sobre os 100 da janela deslizante), backoff exponencial em 429;
  - trata **HTTP 200 com chave `"Erro"`** como falha;
  - paginação por `Pagina` até lista vazia;
  - normaliza datas (`YYYY-MM-DD` e `dd/mm/YYYY` coexistem).
- **Saída:** JSON bruto em `raw_*` (jsonb, para reprocessar) + tabelas normalizadas + `snapshot_dia`.

### 4.2 Motor de regras

Avalia cada item da foto do dia e produz uma **decisão** determinística e explicável.

```text
Item ─► elegível? ─► classificação de comentários (IA) ─► situação ─► ação ─► destinatário
          │                                                 │
   atrasada ou sem prazo                     parada | acompanhada | depende_colega |
   (prazo futuro não entra)                  depende_cliente | orgao_publico_protocolo | grave
```

| Situação | Ação | Destinatário |
|---|---|---|
| `parada` (atrasada e sem comentário há ≥ N dias) | cobrar motivo + próximo passo com data | responsável principal |
| `acompanhada` (comentário recente) | não cobrar; só entra no resumo | — |
| `depende_colega` | cobrar quem trava | colega citado |
| `depende_cliente` | pedir documento/informação ao cliente (fase 3) | contato da empresa via Zappy |
| `orgao_publico_protocolo` | acompanhamento, não cobrança | — |
| `grave` (muito tempo aberta ou muitas prorrogações) | pedir ação enérgica | responsável + líder |
| `sem_retorno` (≥ K cobranças sem movimento) | escalar | líder do setor |
| `em_validacao` (discordância aberta) | suspender cobrança | gestor decide |

- **Regras versionadas** na tabela `regra` (parâmetros como N dias e K cobranças, texto, autor, motivo, vigência). Cada decisão grava `regra_versao_id`.
- Teste de regressão: um conjunto de casos reais anotados (`casos_ouro`) roda a cada mudança de regra.

### 4.3 Camada de IA (Claude)

Três funções, todas com **saída estruturada (JSON schema)** e citando os IDs de comentário usados:

| Função | Entrada | Saída | Modelo sugerido |
|---|---|---|---|
| `classificarComentarios` | interações da solicitação (mascaradas) | situação, quem trava, protocolo encontrado, próxima data citada, evidências | `claude-sonnet-5-5` |
| `redigirMensagem` | lista de itens decididos por pessoa + modelo de voz | mensagem curta (≤ 4 itens; resto vai para link) | `claude-sonnet-5-5` |
| `interpretarResposta` | resposta recebida no WhatsApp + contexto | `concorda`, `discorda`, `ja_resolvi`, `nova_data`, `duvida`, motivo | `claude-haiku-5-5` |
| `relatorioSemanal` | métricas e discordâncias da semana | resumo para a rotina de 15 min | `claude-opus-5-5` |

- O prompt de sistema é **montado a partir das regras ativas** (não colado à mão).
- **Mascaramento antes do LLM:** regex + lista de padrões (senhas, "senha:", tokens, CPF completo quando desnecessário).
- Cache por hash do conteúdo dos comentários: só reclassifica se houve interação nova.

### 4.4 Orquestração

**Vercel Workflows** (execução durável, retoma após falha) disparados por **Vercel Schedules**:

| Horário (dias úteis) | Workflow | Passos |
|---|---|---|
| 05:00 | `coleta-diaria` | coletar → normalizar → snapshot |
| 07:30 | `cobranca-manha` | regras → IA → montar mensagens → fila de aprovação ou envio |
| 08:00 | `briefing-gestor` | KPIs + 5 maiores riscos para o gestor |
| 12:30 | `conferencia-meio-dia` | recoleta → comparar com a manhã → retorno/reconhecimento |
| Sexta 16:00 | `relatorio-semanal` | métricas + discordâncias + itens cobrados ≥ 3 vezes |

Feriados: calendário em tabela (nacional + municipal do escritório).

### 4.5 Mensageria (Zappy Contábil)

```ts
interface MessageChannel {
  send(msg: OutboundMessage): Promise<SendResult>;        // texto, link, anexo, template
  parseInbound(payload: unknown): InboundMessage | null;   // webhook
  fetchInbound?(since: Date): Promise<InboundMessage[]>;   // fallback por polling
}
```

- **Outbox transacional:** a mensagem é gravada em `mensagem` (status `rascunho → aprovada → enviada → entregue → lida → respondida`) antes de chamar o Zappy. Garante idempotência e reenvio seguro.
- **Time interno:** número do escritório no Zappy, um "departamento" dedicado ao agente. Modo QR é aceitável.
- **Clientes:** API Oficial com **templates de utilidade** aprovados (pedido de documento, guia disponível, lembrete de vencimento). Respeitar opt-out.
- **Entrada de respostas:** webhook do Zappy → `/api/zappy/webhook` (validar assinatura/segredo). Se o Zappy não tiver webhook, polling a cada 5 min.
- **Anexos do cliente:** baixar do Zappy → anexar na solicitação via `POST /requests/{id}` da Acessórias → comentar "recebido via WhatsApp em {data}".
- **Spike obrigatório (Fase 0):** confirmar com a Zappy endpoints de envio (texto, mídia, template), webhook de mensagens recebidas, identificação de contato e limites.

### 4.6 Aplicação web (Next.js na Vercel)

| Tela | Quem usa | Conteúdo |
|---|---|---|
| Fila de aprovação | gestor | mensagens do dia, editar/aprovar/descartar, aprovar em lote |
| Discordâncias | gestor | item, argumento da pessoa, evidência; decidir → criar/ajustar regra |
| Regras | gestor | regras ativas, histórico de versões, parâmetros, casos de teste |
| Painel | gestor e líderes | 4 KPIs do guia com série histórica, por setor e por pessoa |
| Minha página | colaborador | só os próprios itens, o motivo de cada cobrança e o botão "discordo" |

Login com e-mail do escritório (Supabase Auth, magic link ou Google Workspace). **RLS** garante que cada pessoa veja só o que é seu.

## 5. Modelo de dados (Supabase / Postgres)

```text
-- espelho da Acessórias
colaborador(id, acessorias_user_id, nome, email, whatsapp, departamento_id, lider_id, modo_envio)
departamento(id, acessorias_id, nome, lider_id)
empresa(id, cnpj, nome, regime, ativa, contato_whatsapp, opt_out)
solicitacao(id, acessorias_id, empresa_id, titulo, responsavel_id, prazo, status, atualizado_em)
interacao(id, solicitacao_id, autor_id, texto_mascarado, criado_em)
processo(id, acessorias_id, empresa_id, matriz, passo_atual, responsavel_id, prazo, status)
entrega(id, acessorias_id, empresa_id, obrigacao, tipo, vencimento, situacao, responsavel_id)
raw_payload(id, recurso, chave, payload jsonb, coletado_em)

-- operação do agente
execucao(run_id, workflow, inicio, fim, status, erros jsonb)
snapshot_dia(data, item_tipo, item_id, situacao, dias_parado, vezes_cobrado)
classificacao_ia(item_id, hash_conteudo, situacao, quem_trava_id, evidencias jsonb, modelo, criado_em)
decisao(id, run_id, item_tipo, item_id, situacao, acao, destinatario_id, regra_versao_id)
mensagem(id, run_id, canal, destinatario, publico[interno|cliente], corpo, template, status, enviada_em, externa_id)
resposta(id, mensagem_id, texto, intencao, nova_data, criado_em)
discordancia(id, decisao_id, argumento, status[aberta|procedente|improcedente], decidido_por, regra_versao_criada_id)
regra(id, chave, descricao, parametros jsonb, versao, vigente, autor_id, motivo, criado_em)
caso_ouro(id, entrada jsonb, situacao_esperada, origem_discordancia_id)
metrica_dia(data, escopo, itens_parados, pct_resolvido, cobrados_3x, cobrancas_indevidas)
feriado(data, abrangencia)
```

## 6. Decisões de arquitetura (ADRs resumidos)

| ADR | Decisão | Alternativa descartada | Motivo |
|---|---|---|---|
| 001 | **TypeScript + Next.js na Vercel** para app, API e workflows | n8n como orquestrador principal | Código versionado, testável e com tipagem; n8n pode continuar para integrações pontuais |
| 002 | **Supabase** (Postgres, Auth, RLS, Vault) | Planilha / banco do n8n | Histórico, métricas, RLS por pessoa; já previsto no guia |
| 003 | **Vercel Workflows + Schedules** | Tarefas agendadas da IA (Claude/ChatGPT) | Retry, durabilidade, logs, idempotência |
| 004 | **REST no pipeline, MCP para o gestor** | MCP em tudo | Paginação, incremental, anexos e controle de rate limit |
| 005 | **Regras em código + LLM com saída estruturada** | Regras só no prompt | Reprodutível, testável com casos-ouro, auditável |
| 006 | **Zappy atrás de `MessageChannel` + outbox** | Chamar o Zappy direto | API não documentada publicamente; troca de canal sem reescrever |
| 007 | **API Oficial para clientes, QR para o time** | Tudo por QR | Risco de bloqueio do número em envios a clientes |

## 7. Segurança e LGPD

- Tokens (Acessórias, Zappy, Anthropic) em variáveis de ambiente da Vercel e/ou Supabase Vault. Nunca em código, planilha ou mensagem.
- Rotação: se o token da Acessórias vazar, gerar outro (o antigo deixa de valer) e atualizar a variável.
- Mascaramento de credenciais nos comentários antes de LLM, banco de mensagens e painel.
- RLS em todas as tabelas expostas; colaborador vê só os próprios itens.
- Registro de Anthropic, Zappy, Vercel e Supabase no inventário LGPD como operadores.
- Clientes: base legal de execução de contrato para comunicações operacionais; opt-out respeitado.
- Log de auditoria: quem aprovou, editou ou decidiu cada mensagem e discordância.

## 8. Observabilidade e métricas

- **Métricas do produto (guia):** itens parados, % resolvido dos cobrados, cobrados ≥ 3 vezes, cobranças indevidas.
- **Métricas novas:** tempo médio até resolução após cobrança, taxa de resposta, % de mensagens aprovadas sem edição (sinal para liberar o automático), documentos de clientes recebidos via WhatsApp, itens "depende de cliente" resolvidos.
- **Métricas técnicas:** duração e falhas por workflow, 429 da Acessórias, falhas de entrega do Zappy, custo de LLM por execução.

## 9. Roadmap

| Fase | Duração | Entregas | Critério de saída |
|---|---|---|---|
| **0. Descoberta** | 1 semana | MCP da Acessórias no Claude do gestor; perguntas do passo 2; regras escritas (passo 3); **spike Zappy**; mapa colaborador ↔ WhatsApp ↔ líder | Regras v1 aprovadas; envio e recebimento pelo Zappy testados |
| **1. MVP interno** | 3 semanas | Coletor + snapshot; motor de regras; classificação de comentários; fila de aprovação; cobrança da manhã e conferência do meio-dia via Zappy | 2 semanas em modo assistido com ≥ 90% das mensagens aprovadas sem edição |
| **2. Aprender e medir** | 4 semanas | Discordâncias → regras versionadas; escalonamento ao líder; briefing do gestor; painel + página individual; relatório semanal; casos-ouro | Envio automático liberado; cobranças indevidas em queda |
| **3. Frente cliente** | 6 semanas | Cobrança de documentos do cliente; anexos de volta na Acessórias; envio de guias + lembrete D-2; aviso preventivo interno D-3 | Templates aprovados na Meta; queda dos itens "depende de cliente" |
| **4. Expansão** | contínuo | Atendimento de 1º nível com IA; carga por pessoa; satisfação/churn; honorários | Definido após a Fase 3 |

## 10. Próximos passos no AIOX

1. **@pm** transforma este documento e a pesquisa em PRD + épico "Gerente Virtual" (fases 0 a 2).
2. **@architect** valida os ADRs e detalha a Fase 1; **@data-engineer** escreve o DDL e as políticas de RLS.
3. **@sm** cria as stories da Fase 0 e da Fase 1 (primeira: *spike da API do Zappy Contábil*).
4. **@po** valida; **@dev** implementa; **@qa** aplica o gate.

### Pendências que dependem de vocês

- [ ] Pedir ao suporte da Zappy a documentação da API (envio, mídia, templates, webhook de recebidas).
- [ ] Gerar o token da API da Acessórias (admin) e confirmar a URL de produção.
- [ ] Definir N (dias sem comentário) e K (cobranças até escalar) e os horários.
- [ ] Lista de colaboradores com WhatsApp, setor e líder.
- [ ] Confirmar se a Acessórias já envia guias ao cliente (evitar duplicar na Fase 3).
