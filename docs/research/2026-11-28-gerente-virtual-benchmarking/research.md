# Pesquisa e benchmarking: Gerente de Operação Virtual

**Data:** 2026-11-28
**Base:** guia "Seu gerente de operação virtual" (Luis Telles, RTCount, 26/11/2026) + pesquisa web
**Escopo:** o que pode ser implementado sobre Acessórias + Zappy Contábil + IA que gere valor, e como o mercado resolve isso hoje.

---

## 1. Ponto de partida: o que o guia propõe

Um agente que, todo dia útil, executa o ciclo **Coleta → Analisa → Cobra → Confere → Aprende** sobre os dados da Acessórias.

| Elemento | No guia | Limitação para escalar |
|---|---|---|
| Dados | MCP oficial da Acessórias, consultado ao vivo pela IA | Lento, sujeito a limite de consultas, sem histórico |
| Regras | Texto colado numa "instrução fixa" da IA | Não versionado, não auditável, depende de o LLM obedecer |
| Agendamento | Tarefas agendadas da IA (Claude/ChatGPT) | Sem retry, sem log de execução, sem fila de aprovação |
| Canal | Chat interno (Bitrix24) | Só fala com o time, não com o cliente |
| Aprendizado | Gestor edita o texto das regras na mão | Sem rastreabilidade de quem decidiu e por quê |
| Métricas | 4 indicadores, contados manualmente | Sem série histórica até entrar o Supabase |

**Resultado de referência (RTCount, 03/11 a 19/11/2026):** processos atrasados 29 → 9 (88% dos cobrados resolvidos); solicitações paradas 125 → 49 (81% resolvidos). É o único número de resultado com origem identificável nesta pesquisa.

**Tese do guia que vamos preservar:** o objetivo não é resposta no chat, é item **resolvido e registrado na Acessórias**. O agente confere no sistema, não na conversa.

---

## 2. O que as tecnologias disponíveis permitem

### 2.1 Acessórias (API REST + MCP)

Fonte: [documentação da API Acessórias](https://api.develop.acessorias.com/documentation) (host `develop`; confirmar URL de produção `api.acessorias.com`).

| Recurso | Endpoint | Uso no projeto |
|---|---|---|
| Empresas | `GET /companies/{CNPJ\|ListAll}` (+ `obligations`, `departments`, `contacts`, `DtLastDH`) | Cadastro, contatos do cliente para WhatsApp, responsável por departamento |
| Prazos/entregas (obrigações e tarefas) | `GET /deliveries/{id\|ListAll}` (`DtInitial`, `DtFinal`, `situation`, `config`) | Guias, obrigações, lembretes preventivos, anexos |
| Processos | `GET /processes/{id\|ListAll}`, `POST /processes` | Processos atrasados, onboarding parado em passo X |
| Solicitações | `GET /requests/{id\|ListAll}`, `POST /requests`, `POST /requests/{id}` | Núcleo da cobrança; interações em `SolInteracoes`; comentar e anexar |
| Usuários, departamentos, matrizes, tags, grupos | `GET /users`, `/departments`, `/matrices`, `/tags`, `/company_groups` | Mapa colaborador ↔ setor ↔ líder |
| Boletos | `GET /invoices/{CNPJ\|Geral}` | Lembrete de honorários (fase futura) |
| e-Contínuo | `POST /econtinuo` (PDF multipart) | Robô da própria Acessórias |
| MCP | `POST /mcp` | Uso conversacional pelo gestor (Claude/ChatGPT/Cursor) |

**Restrições técnicas que moldam a arquitetura:**

- **Rate limit:** 100 requisições/minuto em janela deslizante (HTTP 429 ao estourar).
- **Paginação:** parâmetro `Pagina`, 20 a 50 registros por página; percorrer até vir vazio.
- **`/deliveries/ListAll` só aceita `DtLastDH` do dia atual ou do anterior.** Ou seja: se não sincronizarmos todo dia, perdemos a janela incremental. A coleta diária precisa existir desde o primeiro dia.
- **Erros chegam com HTTP 200** e chave `"Erro"` no JSON. O cliente HTTP precisa tratar isso.
- **Links de anexos expiram em 60 minutos.** Baixar e reenviar na hora, ou gerar sob demanda.
- **Não encontramos webhooks** na documentação. Mudanças são detectadas por polling incremental (`DtLastDH`).
- O MCP **não envia arquivos**; anexos só pela REST (confirmado também no guia).

### 2.2 Zappy Contábil (WhatsApp)

Fontes: [página de produto](https://zappycontabil.com.br/novadazap/), [artigo sobre API oficial](https://zappycontabil.com.br/qual-o-melhor-sistema-de-whatsapp-para-escritorio-de-contabilidade/), [integração Conexa ↔ Zappy](https://ajuda.conexa.app/pt/articles/11163960-integracao-zappy-contabil-whatsapp).

| Item | O que se sabe | Status |
|---|---|---|
| URL da API | Padrão `https://api-{subdominio}.zapcontabil.chat` | Confirmado via Conexa |
| Autenticação | Chave de API gerada em Configurações → Conexões | Confirmado via Conexa |
| Modos de conexão | QR code (WhatsApp Web) **e** API Oficial da Meta (Meta Partner) | Confirmado |
| Recursos | Multiatendimento por departamento, carteira por atendente, chatbot 24h, integração ChatGPT, agendamento, grupos, PABX | Marketing da Zappy |
| Endpoints, webhooks, envio de mídia, templates | **Não há documentação pública** | **Validar com o suporte da Zappy (spike obrigatório)** |
| Preço (site, nov/2026) | 2–7 usuários R$ 347,90/mês; 7–12 R$ 397,90; 41–50 R$ 797,90 | Sem fidelidade, teste de 7 dias |

**Custo de mensagens na API Oficial da Meta (Brasil, a partir de 01/10/2026):** cobrança por mensagem entregue. Fornecedores citam cerca de **R$ 0,035 por mensagem de utilidade** e **R$ 0,32 por mensagem de marketing**, mais markup do BSP ([ChatMaxima](https://chatmaxima.com/pt-br/whatsapp-api-pricing/brazil/), [eesel](https://www.eesel.ai/pt/blog/precos-whatsapp-business-api)). Confirmar na tabela oficial da Meta. Cobranças, lembretes de guia e pedidos de documento se enquadram como **utilidade**: o custo de mensagem é irrelevante perto do valor gerado.

**Implicação:** para o **time interno**, o modo QR code tende a bastar (poucos destinatários, conversa bidirecional). Para **clientes**, usar a API Oficial com templates aprovados, para evitar bloqueio de número.

---

## 3. Benchmarking de mercado

> Quase todo material disponível é de fornecedores. Trate números de "economia" e "produtividade" como publicidade, exceto o caso RTCount.

| Solução | Categoria | O que faz bem | O que não faz (ou não encontramos evidência) |
|---|---|---|---|
| **Acessórias** (nativo) | Gestão de processos/prazos | Processos, prazos, portal do cliente, robô e-Contínuo, **MCP oficial** | Agente autônomo que cobra o time, lê comentários e aprende |
| **Gestta / Domínio Messenger** (Thomson Reuters) | Processos + WhatsApp | Entrega de guias integrada ao Domínio/Onvio, WhatsApp multiatendente, honorários ([ebook](https://suporte.dominioatendimento.com/ctsfiles/ebook_gestta_processos_ok3.pdf?id=9420179&ds=centralSolucao), [FAQ](https://suporte.dominioatendimento.com/central/faces/solucao.html?codigo=8700)) | Dependência do ecossistema Domínio; envio automático só para clientes habilitados no Onvio Gestão |
| **Omie G-Click + Digisac** | Tarefas + WhatsApp | Envio de arquivos pelo WhatsApp como **etapa obrigatória** da tarefa ([Digisac](https://www.digisac.com.br/solucoes/integracoes/g-click), [Omie](https://ajuda.omie.com.br/pt-BR/articles/15209971-omie-g-click-envio-automatico-de-mensagens-para-o-whatsapp)) | Análise de comentários e cobrança interna |
| **Zappy Contábil** | WhatsApp para contabilidade | Multiatendimento, API Oficial, chatbot com ChatGPT, preço acessível | Não lê a Acessórias nem conhece o estado das solicitações |
| **RMChat, Chatwoot BR, Integgri, Confi** | WhatsApp/CRM contábil | Campanhas de vencimento, sem cobrança por mensagem (Chatwoot), gestor de tarefas com IA (Confi) | Citados pela Zappy; não verificados |
| **Agentes de IA de atendimento** (Vanquish, Humanoide, Eupresa e outros) | Atendimento ao cliente | Responder "vencimento do DAS", enviar guia, cobrar documento ([Vanquish](https://www.vanquish.com.br/blog/agentes-ia-whatsapp-escritorios-contabeis-atendimento), [Eupresa](https://eupresa.ia.br/blog/ia-para-contadores-2026/), [Humanoide](https://humanoide.dev/blog/agente-de-ia-para-contabilidade/)) | Foco externo; não fazem gestão do time. Alegação de "80% das mensagens repetitivas" é de fornecedor |
| **Guia RTCount** (este projeto) | Gestão operacional interna | Cobrança do time com leitura de comentários, conferência no sistema, regras escritas, resultado medido | Só interno; regras em prompt; sem cliente; sem fila de aprovação |

### 3.1 Leitura do mercado

1. **O mercado está saturado no atendimento ao cliente** (chatbot, envio de guias, FAQ). Competir só aí não diferencia.
2. **Quase ninguém faz gestão do time com IA**: cobrar o responsável certo, ler o comentário antes, cobrar quem trava, escalar ao líder e transformar discordância em regra. Esse é o diferencial do guia e deve continuar sendo o núcleo.
3. **A lacuna real é juntar os dois lados sobre o mesmo dado.** Grande parte do atraso interno é "aguardando cliente". Hoje o colaborador cobra o cliente manualmente pelo WhatsApp. Se o agente identifica, nos comentários, que o item depende do cliente e dispara o pedido pelo Zappy, ele ataca a causa do atraso em vez de só cobrar o colaborador.
4. **Fornecedores grandes (Thomson Reuters, Omie) amarram ao próprio ERP.** Acessórias + Zappy + camada própria mantém a independência.

---

## 4. Oportunidades priorizadas

Escala: Valor e Esforço de 1 (baixo) a 5 (alto). Fase conforme o roadmap da arquitetura.

### 4.1 Gestão do time (interno)

| # | Oportunidade | Valor | Esforço | Fase |
|---|---|---|---|---|
| I1 | Cobrança da manhã por pessoa (núcleo do guia), via Zappy | 5 | 3 | 1 |
| I2 | Conferência do meio do dia na Acessórias + mensagem de reconhecimento | 5 | 2 | 1 |
| I3 | Leitura de comentários com classificação estruturada: parada, acompanhada, depende de colega, depende de cliente, órgão público com protocolo | 5 | 3 | 1 |
| I4 | Fila de aprovação (rodada assistida) antes do envio automático | 5 | 2 | 1 |
| I5 | Discordância pelo WhatsApp → fila de validação → regra versionada | 5 | 3 | 2 |
| I6 | Escalonamento automático ao líder após N cobranças sem movimento | 4 | 2 | 2 |
| I7 | Briefing diário do gestor no WhatsApp (4 KPIs + 5 maiores riscos) | 4 | 2 | 2 |
| I8 | Painel do gestor + página individual de cada colaborador (mensagem curta com link) | 4 | 3 | 2 |
| I9 | Aviso preventivo de obrigações vencendo em D-3 sem progresso (separado da cobrança) | 4 | 2 | 3 |
| I10 | Mapa de carga por pessoa/departamento e sugestão de redistribuição | 3 | 3 | 4 |
| I11 | Onboarding de clientes: processo parado em qual passo, e por quê | 3 | 2 | 2 |

### 4.2 Relacionamento com o cliente (externo, via Zappy)

| # | Oportunidade | Valor | Esforço | Fase |
|---|---|---|---|---|
| E1 | **Cobrança de documentos do cliente** quando a solicitação depende dele, com resposta e anexo voltando para a solicitação na Acessórias | 5 | 4 | 3 |
| E2 | Envio de guias e obrigações (deliveries com anexo) + lembrete D-2 do vencimento | 4 | 3 | 3 |
| E3 | Atendimento de 1º nível com dados reais ("qual o vencimento?", "me manda a guia") | 4 | 4 | 4 |
| E4 | Pesquisa de satisfação após entregas e sinais de risco de churn | 3 | 2 | 4 |
| E5 | Lembrete de honorários vencidos (`/invoices`) | 3 | 2 | 4 |

> Antes de E2, verificar se a Acessórias já entrega guias ao cliente por e-mail ou portal, para não duplicar o envio.

### 4.3 Gestão do conhecimento

| # | Oportunidade | Valor | Esforço | Fase |
|---|---|---|---|---|
| G1 | Manual de gestão vivo: regras versionadas, com autor, motivo e exemplo | 4 | 2 | 2 |
| G2 | Assistente conversacional do gestor via MCP da Acessórias (passos 1 e 2 do guia) | 4 | 1 | 0 |
| G3 | Relatório semanal automático para a rotina de ajuste de 15 minutos | 4 | 2 | 2 |

---

## 5. Riscos e premissas a validar

| Risco | Mitigação |
|---|---|
| API do Zappy sem documentação pública (endpoints, webhooks, mídia, templates) | **Spike na Fase 0** com o suporte da Zappy; canal isolado atrás de uma interface `MessageChannel` |
| Bloqueio de número ao enviar para clientes em modo QR code | API Oficial com templates de utilidade para clientes; QR só para o time |
| Rate limit de 100 req/min da Acessórias | Coleta incremental (`DtLastDH`) de madrugada, com fila e backoff |
| Janela de `deliveries/ListAll` limitada a hoje/ontem | Coleta diária obrigatória desde o primeiro dia; backfill por empresa |
| IA cobrar indevidamente e minar a confiança | Elegibilidade decidida por regras em código; LLM só classifica comentários e redige; fila de aprovação nas primeiras semanas |
| Time enxergar como vigilância | Apresentação prévia ("secretário executivo"); mensagem de reconhecimento; página individual só para a própria pessoa |
| Senhas de portal nos comentários vazarem para mensagens ou LLM | Redação (mascaramento) antes do envio ao modelo e antes de qualquer mensagem |
| LGPD (dados de clientes em LLM e WhatsApp) | Registrar fornecedores no inventário LGPD; plano pago corporativo; opt-out para clientes |

---

## Fontes

- Guia "Seu gerente de operação virtual" — https://guia-gerente-virtual.vercel.app/
- [Documentação da API Acessórias](https://api.develop.acessorias.com/documentation)
- [Zappy Contábil: sistema de atendimento](https://zappycontabil.com.br/novadazap/)
- [Zappy Contábil: melhor sistema de WhatsApp para escritório contábil em 2026](https://zappycontabil.com.br/qual-o-melhor-sistema-de-whatsapp-para-escritorio-de-contabilidade/)
- [Conexa: integração Zappy Contábil](https://ajuda.conexa.app/pt/articles/11163960-integracao-zappy-contabil-whatsapp)
- [Acessórias: ferramentas de IA para contabilidade](https://acessorias.com/site/ferramentas-ia-contabilidade/)
- [Gestta Processos (ebook)](https://suporte.dominioatendimento.com/ctsfiles/ebook_gestta_processos_ok3.pdf?id=9420179&ds=centralSolucao)
- [Domínio Messenger: requisitos](https://suporte.dominioatendimento.com/central/faces/solucao.html?codigo=8700)
- [Gestta: o que é e como funciona](https://andersonhernandes.com.br/gesta-o-que-e-como-funciona/)
- [Digisac + Omie G-Click](https://www.digisac.com.br/solucoes/integracoes/g-click)
- [Omie G-Click: envio automático para WhatsApp](https://ajuda.omie.com.br/pt-BR/articles/15209971-omie-g-click-envio-automatico-de-mensagens-para-o-whatsapp)
- [Vanquish: agentes de IA no WhatsApp para escritórios contábeis](https://www.vanquish.com.br/blog/agentes-ia-whatsapp-escritorios-contabeis-atendimento)
- [Eupresa: IA para contadores 2026](https://eupresa.ia.br/blog/ia-para-contadores-2026/)
- [Humanoide: agente de IA para contabilidade](https://humanoide.dev/blog/agente-de-ia-para-contabilidade/)
- [ChatMaxima: preço da API do WhatsApp no Brasil](https://chatmaxima.com/pt-br/whatsapp-api-pricing/brazil/)
- [eesel: preços da API do WhatsApp Business em 2026](https://www.eesel.ai/pt/blog/precos-whatsapp-business-api)
