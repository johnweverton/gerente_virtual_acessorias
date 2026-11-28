# Fixtures da API Acessórias

> **FORMATO NÃO CONFIRMADO COM DADO REAL** (risco R1, Decisão do PO 4).

Estes arquivos foram montados a partir da documentação pública da API Acessórias
(pesquisa §2.1), **sem amostra real**. Nomes de campos (por exemplo `SolInteracoes`),
formatos de data e estrutura de `contacts` podem divergir do payload real.

- Todo o conhecimento de nomes de campos fica em `src/acessorias/mapper.ts`.
- No Épico 2, substituir por amostras reais anonimizadas e ajustar só o mapper.
- Dados fictícios: nomes, CNPJs e telefones não pertencem a pessoas ou empresas reais.
- As datas misturam `YYYY-MM-DD` e `dd/mm/YYYY` de propósito (Arq §4.1).

| Arquivo | Endpoint |
|---|---|
| `users.json` | `GET /users` |
| `departments.json` | `GET /departments` |
| `companies.json` | `GET /companies/ListAll` |
| `requests.json` | `GET /requests/ListAll` (com `SolInteracoes`) |
| `processes.json` | `GET /processes/ListAll` |
| `deliveries.json` | `GET /deliveries/ListAll` (`DtLastDH` de hoje ou ontem) |
