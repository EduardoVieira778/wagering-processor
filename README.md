# Wagering Processor

Serviço financeiro distribuído que processa transações de apostas (`BET`, `WIN`, `LOSS`, `REFUND`, `ROLLBACK`) de múltiplos provedores, com idempotência persistente, ledger imutável, outbox transacional e processamento via SQS.

Stack: Bun, TypeScript (strict), NestJS, MikroORM, PostgreSQL 16, AWS SQS (LocalStack 3.8), Docker Compose.

## Pré-requisitos

- Bun 1.x
- Docker e Docker Compose

## Como rodar

```bash
bun install
cp .env.example .env
docker compose up -d        # PostgreSQL + LocalStack (SQS)
bun run migrate:up          # aplica o schema
bun run start               # API em http://localhost:3000
```

As filas SQS são criadas automaticamente na subida da aplicação.

## Comandos

| Comando | Descrição |
|---|---|
| `bun run start` | Sobe a API, o consumidor SQS e os workers |
| `bun test` | Todos os testes (exige Docker no ar) |
| `bun run test:unit` | Testes de domínio, sem infraestrutura |
| `bun run test:int` | Integração e concorrência (PostgreSQL e LocalStack reais) |
| `bun run migrate:up` / `migrate:down` | Aplica / desfaz a última migration |
| `bunx tsc --noEmit` | Verificação de tipos |

## Endpoints

| Método | Rota | Descrição |
|---|---|---|
| POST | `/wallets` | Cria wallet (gera `OPENING` + ledger) |
| GET | `/wallets/:id` | Consulta wallet |
| GET | `/wallets/:id/ledger?cursor=&limit=` | Ledger paginado por cursor opaco |
| POST | `/wallets/:id/reconciliation` | Compara saldo armazenado com o ledger |
| POST | `/wagering/transactions` | Submete transação (header `Idempotency-Key` obrigatório) |
| GET | `/wagering/transactions/:id` | Consulta por id interno |
| GET | `/providers/:providerId/wagering/transactions/:externalId` | Consulta por id do provedor |
| GET | `/health/live`, `/health/ready` | Liveness / readiness |
| GET | `/metrics` | Métricas em texto Prometheus |

### Status HTTP

| Situação | Status |
|---|---|
| Payload inválido, header ausente | 400 |
| Wallet / transação inexistente | 404 |
| Conflito de idempotência, wallet duplicada | 409 |
| Rejeição por regra de negócio (`failureCode` no corpo) | 422 |
| Aceita, aguardando referência | 202 |
| Processada / replay | 200 (criação de wallet: 201) |
| Falha transitória de infraestrutura (com `Retry-After`) | 503 |

## Exemplo

```bash
curl -X POST localhost:3000/wagering/transactions \
  -H "Idempotency-Key: provider-a:tx-1" -H "Content-Type: application/json" \
  -d '{"providerId":"provider-a","externalTransactionId":"tx-1","playerId":"<uuid>","walletId":"<uuid>","roundId":"r1","gameId":"g1","kind":"BET","money":{"amount":"25.00","currency":"BRL"}}'
```

## Autenticação

Não implementada, por decisão de escopo. Ver `ARCHITECTURE.md`.

## Mais detalhes

Decisões, trade-offs e limitações: `ARCHITECTURE.md`.