# Fixtures de exemplo do `gerente-virtual preview`

> Formato conferido com a API real em 2026-11-30 (Story 2.7). Todo o conhecimento de nomes de
> campos fica em `src/acessorias/mapper.ts`. Os dados são fictícios.

Escritório fictício (nomes, CNPJs, telefones e e-mails inventados; domínios `.invalid`).
Data de referência sugerida: `2026-11-28`. Os comentários contêm **segredos fictícios
plantados** (senha, login, Bearer, chave de API e CPFs de teste), listados em
`tests/helpers/secret-scan.ts`; nenhum deles pode aparecer na saída do CLI.

A API não informa líder nem WhatsApp: eles vêm do `cadastro-time.json` desta pasta.

| Item | Cenário esperado (regras.v1) |
|---|---|
| 9101, 9113, 9112, 7101 | `parada` → Ana (9112 sem prazo) |
| 9102 | `acompanhada` (comentário de ontem) |
| 9103 | `depende_colega` → Diego |
| 9104 | `depende_cliente` (reservado para a Fase 3) |
| 9105 | `orgao_publico_protocolo` (protocolo preservado) |
| 9106 | `grave` → Ana + Fernanda (líder) |
| 9107 | `sem_retorno` → Helena (líder) via `estado.json` |
| 9108 | `em_validacao` (discordância aberta no `estado.json`) |
| 7102 | `parada` → Bruno |
| 9109, 7103 | encerrados (não elegíveis) |
| 9110, 7104 / 9111 | prazo futuro / prazo hoje (não elegíveis) |
| `deliveries.json` | ignorado pelo preview (Decisão do PO 3) |
