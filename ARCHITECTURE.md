# ARCHITECTURE

## 1. Visão geral

Camadas:

- `src/domain`: TypeScript puro (sem NestJS, sem ORM). `Money`, `Wallet`, `WagerTransaction`, `WalletLedgerEntry`, eventos, outbox/inbox, hash de payload.
- `src/application`: casos de uso (`SubmitTransactionUseCase`, `CreateWalletUseCase`, `ReconciliationService`, `QueryService`). Sem decorators; montados por factory no módulo.
- `src/infrastructure`: persistência (MikroORM), SQS, publisher da outbox, workers.
- `src/api`: controllers NestJS, validação de formato e filtro de exceções.

Os pontos de entrada HTTP e SQS usam o **mesmo** `SubmitTransactionUseCase`.

## 2. Escolhas técnicas

**MikroORM** (preferencial no desafio). Usamos `EntitySchema` com classes "row" simples, separadas do domínio, para que o domínio não dependa do ORM. Mappers convertem row ↔ domínio (`rehydrate`). `em.transactional()` e `LockMode.PESSIMISTIC_WRITE` dão controle explícito de transação e lock.

**Money.** `decimal.js` no domínio; entrada e saída como string com 2 casas; `numeric(19,2)` + coluna `currency` no banco. Nunca `number`. Zeros à esquerda são aceitos e normalizados (`"007"` → `"7.00"`). Entradas com menos de 2 casas são aceitas e normalizadas; mais de 2, rejeitadas.

**LocalStack fixado em 3.8**: as versões recentes exigem token de autenticação, o que quebraria a reprodutibilidade.

## 3. Concorrência

Unidade de concorrência: `walletId`. Estratégia: **lock pessimista** (`SELECT ... FOR UPDATE`) na linha da wallet, dentro da transação.

Por que não otimista: em uma wallet "quente" muitas operações disputam o mesmo saldo, e optimistic locking gera retries em cascata. O lock pessimista serializa só quem disputa a mesma wallet; wallets diferentes não se bloqueiam (sem lock global). Vale com N instâncias, pois o lock está no PostgreSQL.

Ordem de travas: wallet primeiro, depois inserção da transação. A wallet também é travada antes de ler a idempotency key, então a corrida de chave vira uma releitura sob lock.

Defesa em camadas no banco: `CHECK (balance >= 0)`, `UNIQUE` de idempotência, `UNIQUE (wallet_id, transaction_id)` no ledger, `CHECK` aritmético do ledger e trigger que bloqueia `UPDATE`/`DELETE` no ledger.

## 4. Idempotência

- Header `Idempotency-Key` obrigatório (default recomendado `{providerId}:{externalTransactionId}`).
- `payloadHash` = SHA-256 do **JSON canônico** (chaves ordenadas recursivamente, `undefined` ignorado) dos campos de negócio: `providerId`, `externalTransactionId`, `playerId`, `walletId`, `roundId`, `gameId`, `kind`, `money` (normalizado a 2 casas) e `referenceExternalTransactionId`. Header e metadados de transporte ficam fora.
- Mesma key e mesmo hash: replay (`idempotentReplay: true`). Mesma key com hash diferente: `409`.
- O replay devolve o **saldo observado na época** (`resulting_balance` gravado na transação).
- Persistência: `UNIQUE (idempotency_key)` e `UNIQUE (provider_id, external_transaction_id)`.
- Rejeições são persistidas (`REJECTED` + `failureCode`), então um reenvio devolve a mesma rejeição.

## 5. Modelo de estados da transação

```
PENDING           -> PROCESSED | REJECTED | PENDING_REFERENCE | FAILED
PENDING_REFERENCE -> PROCESSED | REJECTED | FAILED
PROCESSED / REJECTED / FAILED = terminais
```

Transicionar a partir de estado terminal lança `InvalidTransactionStateError` (erro de programação).

## 6. Regras de reversão (interpretações)

- Referência resolvida por `(providerId, referenceExternalTransactionId)`; deve ter mesma wallet, player, rodada e moeda.
- `REFUND` referencia só `BET`; `ROLLBACK` referencia `BET`, `WIN` ou `REFUND`.
- **Reversão única mais estrita que o README**: uma referência aceita no máximo uma reversão processada (`REFUND` *ou* `ROLLBACK`). Sem isso, `REFUND` e `ROLLBACK` da mesma `BET` creditariam duas vezes. O índice único parcial é a segunda barreira.
- Valor da reversão deve ser igual ao da referência (parcial fora de escopo).
- Reversão que deixaria saldo negativo: `REJECTED` com `REVERSAL_WOULD_OVERDRAW`, distinto de `INSUFFICIENT_FUNDS`.
- Referência ausente ou ainda não processada: `PENDING_REFERENCE`.

## 7. Taxonomia de `failureCode`

| Código | Significado | Ação sugerida ao provedor |
|---|---|---|
| `INSUFFICIENT_FUNDS` | BET sem saldo | Pode tentar de novo com nova transação |
| `REVERSAL_WOULD_OVERDRAW` | Reversão deixaria saldo negativo | Não reenviar; intervenção operacional |
| `REFERENCE_NOT_FOUND` | Referência não chegou no prazo | Reenviar a referência e depois a reversão |
| `REFERENCE_MISMATCH` | Referência de outro provider/player/wallet/moeda/rodada | Corrigir payload |
| `INVALID_REFERENCE_KIND` | Ex.: REFUND de WIN | Corrigir payload |
| `ALREADY_REVERSED` | Referência já revertida | Desistir (já resolvido) |
| `REVERSAL_AMOUNT_MISMATCH` | Valor difere da referência | Corrigir payload |
| `REFERENCE_NOT_PROCESSED` | Referência rejeitada/falha | Desistir |
| `WALLET_MISMATCH` | playerId ou moeda não conferem com a wallet | Corrigir payload |
| `INTERNAL_ERROR` | Erro permanente de infraestrutura (`FAILED`) | Contatar suporte |

## 8. Mensageria

**Inbox**: PK `(consumer_name, message_id)`. A gravação ocorre **na mesma transação** do dinheiro, ledger e outbox. Ack (`DeleteMessage`) só depois do commit.

**Classificação de erros no consumidor**:
- Negócio (ex.: saldo insuficiente): persistido como `REJECTED`, ack.
- Permanente (JSON/envelope inválido, `kind` inválido, wallet inexistente, conflito): DLQ e ack.
- Transitório: não apaga; `ChangeMessageVisibility` com backoff (2s, 4s, 8s...); após 5 recebimentos, DLQ. A fila também tem redrive policy (`maxReceiveCount: 5`).

**Shutdown (`SIGTERM`)**: para de pegar mensagens novas, conclui a em andamento e devolve as demais do lote (visibility 0).

**FIFO é otimização**: `MessageGroupId` = wallet e `MessageDeduplicationId` = id da mensagem ajudam, mas a correção vem do banco (inbox + idempotência).

## 9. Transactional Outbox

Evento gravado na mesma transação SQL da mudança financeira. O publisher usa `SELECT ... FOR UPDATE SKIP LOCKED` em lotes: várias instâncias pegam lotes disjuntos. Falha de publicação: `attempts++` e backoff exponencial (1s até 5min). Se o processo morrer entre publicar e marcar, a mensagem é publicada de novo (at-least-once); o consumidor deduplica. Eventos: `WagerTransactionProcessed`, `WagerTransactionRejected`, `WalletBalanceChanged` (só quando o saldo muda), `WagerTransactionPendingReference`. Fila de eventos separada da fila de entrada.

## 10. `PENDING_REFERENCE`

Worker agendado reprocessa transações vencidas (`next_reference_attempt_at`) sob lock da wallet, relendo o status. Backoff exponencial, **8 tentativas** (~4 min no total). Esgotado: `REJECTED` com `REFERENCE_NOT_FOUND` e evento publicado. Ao reprocessar, aplica as mesmas regras do fluxo normal.

## 11. Mapeamento HTTP

| Situação | Status |
|---|---|
| Payload inválido / header ausente | 400 |
| Não encontrado | 404 |
| Conflito de idempotência / wallet duplicada | 409 |
| Rejeição por regra de negócio | 422 |
| Aceito, pendente de referência | 202 |
| Sucesso / replay | 200 (wallet criada: 201) |
| Falha transitória de infraestrutura | 503 + `Retry-After` |

Um único filtro de exceções aplica o mapeamento em todos os endpoints.

## 12. Observabilidade

Logs JSON de uma linha com `correlationId`, `messageId`, `transactionId`, `walletId`, `providerId`, sem valores monetários. Métricas em `/metrics` (texto Prometheus): transações por status, duplicatas, retries, DLQ, conflitos de lock, outbox lag, latência. `health/live` e `health/ready` (PostgreSQL e SQS).

Limitação: métricas são em memória, por processo.

## 13. Reconciliação

`POST /wallets/:id/reconciliation` lê saldo e soma do ledger na mesma transação. Divergência é logada, contada em métrica e sinalizada na resposta, **nunca corrigida**.

## 14. Autenticação

Não implementada (não pontua; priorizei correção financeira, concorrência e idempotência). Desenho que adotaria: Keycloak como IdP OIDC; um `AuthGuard` valida o JWT (assinatura via JWKS, `iss`, `aud`) e extrai o `providerId` do token (client credentials por provedor), que seria cruzado com o `providerId` do payload. Os endpoints de health ficam abertos. Mensagens da fila são tratadas como canal interno confiável, mas a identidade do provedor no payload continua validada pelas regras de domínio. Ponto de extensão: um guard global no `AppModule`.

## 15. Limitações e trade-offs

- Lote do publisher roda numa transação; um `SendMessage` lento segura as linhas travadas (lotes pequenos mitigam).
- Consumidor processa o lote em sequência por instância; escala horizontal vem de mais instâncias e grupos FIFO distintos.
- Reprocesso de `PENDING_REFERENCE` não passa pela inbox (já registrada na primeira passagem).
- Métricas por processo, sem agregação.
- Trigger não bloqueia `TRUNCATE`.
- Testes de multi-instância sobem só consumidor e workers (sem HTTP); a API é stateless e usa o mesmo use case.
- Teste de carga não implementado.
- O shutdown por sinal encerra com código de saída ≠ 0 (o Nest reemite o sinal após os hooks). O consumidor e os workers são parados antes disso.
- Não há teste automatizado de SIGTERM gracioso; os testes de queda usam SIGKILL.