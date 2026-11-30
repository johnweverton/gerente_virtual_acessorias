# Fixtures da API Acessórias

> Formato conferido com a API real em 2026-11-30 (Story 2.7). Todo o conhecimento de nomes de
> campos fica em `src/acessorias/mapper.ts`. Os dados são fictícios.

- Dados fictícios: nomes, CNPJs e telefones não pertencem a pessoas ou empresas reais.
- As datas misturam `YYYY-MM-DD` e `dd/mm/YYYY` como a API.

| Arquivo | Endpoint |
|---|---|
| `users.json` | `GET /users/ListAll` |
| `departments.json` | `GET /departments/ListAll` |
| `companies.json` | `GET /companies/ListAll` |
| `requests.json` | `GET /requests/ListAll` (`SolInteracoes` vem de `GET /requests/{SolID}`) |
| `processes.json` | `GET /processes/ListAll` (`ProcPassos` vem de `GET /processes/{ProcID}`) |
| `deliveries.json` | `GET /deliveries/ListAll` (`DtLastDH` de hoje ou ontem) |
