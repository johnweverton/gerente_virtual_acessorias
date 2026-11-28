# Spike: API do Zappy Contábil (ZapContábil "Júpiter")

**Data:** 2026-11-28 · **Fonte:** documentação Swagger (`/api-docs/`) e Redoc (`/api/docs`, spec `/swagger2.json`) da instância do escritório · **Versão da API:** 2.1.0
**Objetivo:** resolver as incertezas CON-9/CON-10 do PRD e o risco "API do Zappy não documentada" da arquitetura (§4.5).

## 1. Conclusão

**A API do Zappy cobre tudo o que os Épicos 2 a 4 precisam.** Ela envia texto, mídia e templates da API Oficial, lista os templates aprovados, controla o atendimento (ticket) e informa o status de entrega por consulta e por webhook. Também lista as mensagens recebidas. O único ponto ainda em aberto é o **formato do webhook do tipo "Mensagens"**, que existe mas não tem o corpo documentado. Enquanto isso não for esclarecido, a entrada das respostas funciona por **polling** de `GET /api/messages`.

## 2. Base e autenticação

| Item | Valor |
|---|---|
| URL base | `https://api-{subdominio}.zapcontabil.chat` (variável `ZAPPY_BASE_URL`) |
| Autenticação | `Authorization: Bearer {chave}`. A chave é gerada em Configurações → Integração → Chaves de API (variável `ZAPPY_API_KEY`) |
| Formato | JSON. Mídia vai em `multipart/form-data` ou em JSON com `url` |

## 3. Endpoints relevantes para o projeto

### Envio

| Endpoint | Uso no projeto | Observações |
|---|---|---|
| `POST /api/send/{to}` | Cobrança do time e mensagens dentro da janela de 24h | Corpo `SendMessage`: `body`, `connectionFrom` (ID ou `'current'`), `queueId`, `userId`, `ticketStrategy` (`create\|nocreate\|close\|reuseOrClose`) |
| `POST /api/send/{type}/{to}` | Envio de guia ou arquivo | `type`: `image\|video\|audio\|voice\|document`. Multipart (`media`) ou JSON (`url`, `caption`) |
| `POST /api/messages/multiple/{to}` | Várias mensagens ou arquivos de uma vez | Array de `MessageData` |
| `POST /api/send-template/{to}` | Clientes fora da janela de 24h (pedido de documento, guia disponível) | `templateId`, `bodyParams`, `headerParams`, `buttonParams`. `connectionFrom` é **obrigatório** e precisa ser uma conexão da API Oficial |
| `POST /api/send-template-bulk` | Lembretes em lote (por exemplo D-2 de vencimento) | Devolve o resultado por número, aceitando falhas parciais |
| `POST /api/tickets/{id}/send`, `/send/{type}`, `/send-and-close` | Responder dentro de um atendimento existente | Envia mesmo com o atendimento fechado |

### Templates, conexões e atendimentos

| Endpoint | Uso |
|---|---|
| `GET /api/connections` | Escolher a conexão: `id`, `status` (`CONNECTED\|DISCONNECTED\|TIMEOUT`), `platform`, `isDefault`, `number` |
| `GET /api/connections/{id}/templates` | Listar os templates com `status` (`approved`, `wait-approval`, `rejected` etc.) e `variableType` (`NAMED\|POSITIONAL`) |
| `GET /api/tickets/{id}/info` | Saber se o atendimento é da API Oficial e se a janela de 24h está aberta |
| `GET/PUT /api/tickets/{id}`, `/transfer`, `/resolve`, `GET /api/tickets/search-by-contact` | Organizar o atendimento do agente, por exemplo num setor próprio e encerrando depois da conferência |
| `GET/POST/PUT /api/contacts`, `PUT /api/contacts/{id}/tags` | Cadastro de contatos de clientes e colaboradores |
| `GET /api/queues`, `GET /api/users` | Setores (queues) e atendentes |

### Recebimento e status

| Recurso | Uso |
|---|---|
| `GET /api/messages` (`ticketId`, `contactId`, `dateFrom`, `dateTo`, `page`, `pageSize`) | **Polling de respostas**: mensagens com `fromMe=false` desde a última leitura. Sem filtro, devolve os últimos 30 dias |
| `GET /api/messages/{id}` | Status de uma mensagem enviada: `status` (`pending\|sent\|delivered\|read\|played\|failed\|unconfirmed`), `statusError`, `errorCode` |
| Webhook `message_status` | Mudanças de status (`delivered`, `read`, `played`, `failed`, `unconfirmed`). POST com o envelope `data`; `eventId` serve para descartar repetidos; resposta 2xx em até 5 s; até 3 tentativas (2 s e depois 6 s) |
| Webhook `contact_tags` | Tag nova aplicada a um contato |
| Webhook do tipo **"Mensagens"** (e "Atendimentos") | **Existe** (cadastro em Configurações → Integração → Webhooks), mas o **corpo não está documentado** |

### Custo

`GET /api/message-billing/events`, `/events/{messageId}` e `/cost` permitem conferir a cobrança das mensagens da API Oficial, para a métrica de custo por execução (Arq §8).

## 4. Regras importantes

1. **Janela de 24h (API Oficial):** fora da janela, a API **aceita o envio e devolve um ID**, mas a Meta recusa a entrega. A mensagem fica com `status = failed` e `statusError.code = 131047`. A API também pode responder `400` com `OfficialApiWindowError`. Consequências:
   - **Clientes:** usar sempre `send-template` para o primeiro contato.
   - O outbox **não pode considerar o envio concluído só porque recebeu um ID**. É preciso confirmar pelo status (consulta ou webhook).
2. **Conexão QR ("WhatsApp Alternativo") também é suportada.** O status `unconfirmed` só existe nela. Isso confirma a ADR-007: QR para o time, API Oficial para clientes.
3. **`ticketStrategy`** controla se o envio cria, reaproveita ou fecha o atendimento. Sugestão: `reuseOrClose` para a cobrança do time, evitando abrir atendimentos novos a cada envio.
4. **Sem webhook documentado de mensagem recebida:** fazer polling a cada 5 minutos com `dateFrom` e guardar o último ID processado (idempotência).

## 5. Impacto no código existente (Épico 1)

| Item | Ajuste |
|---|---|
| `src/messaging/zappy-channel.ts` (PENDENTE-SPIKE) | Trocar o contrato provisório pelos endpoints reais: `POST /api/send/{to}`, `/send/{type}/{to}`, `/send-template/{to}`. Bearer no cabeçalho. Tratar `400` e `OfficialApiWindowError` |
| Estados do outbox | Hoje: `enviada → entregue → lida`. Mapear: `sent→enviada`, `delivered→entregue`, `read/played→lida`, `failed/unconfirmed→falhou` (com `errorCode`) |
| `MessageChannel.fetchInbound` | Implementar com `GET /api/messages` filtrando `fromMe=false` |
| `.env.example` | Acrescentar `ZAPPY_BASE_URL`, `ZAPPY_API_KEY`, `ZAPPY_CONNECTION_ID_TIME`, `ZAPPY_CONNECTION_ID_OFICIAL` |

## 6. Pendências para o Épico 2

- [ ] Pedir ao suporte do Zappy o **exemplo do corpo do webhook "Mensagens"** (para trocar o polling por push).
- [ ] Confirmar se `GET /api/messages` aceita filtro por `fromMe` ou se é preciso filtrar no cliente.
- [ ] Listar as conexões do escritório e definir qual é a do time (QR) e qual é a da API Oficial.
- [ ] Criar e aprovar na Meta os templates de utilidade: pedido de documento, guia disponível e lembrete de vencimento.
- [ ] Teste real com uma chave de API: um envio de texto para um número interno, conferindo o status.
