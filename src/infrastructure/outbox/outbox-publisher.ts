import { randomUUID } from "crypto";
import { EntityManager } from "@mikro-orm/postgresql";
import { SQSClient, SendMessageCommand } from "@aws-sdk/client-sqs";
import { OutboxMessage } from "../../domain/outbox-message";
import { metrics, M } from "../../observability/metrics";

interface OutboxDbRow {
  id: string; aggregate_id: string; event_type: string; payload: Record<string, unknown>;
  occurred_at: Date; attempts: number; next_attempt_at: Date | null; published_at: Date | null;
}

export interface PublishBatchResult { published: number; failed: number }

export class OutboxPublisher {
  constructor(
    private readonly em: EntityManager,
    private readonly sqs: SQSClient,
    private readonly queueUrl: string,
    private readonly batchSize = 20,
  ) { }

  /**
   * Pega um lote de mensagens vencidas, travando-as com SKIP LOCKED, publica e marca.
   * Tudo numa transação: se o processo morrer antes do commit, as linhas voltam a ficar
   * disponíveis e outra instância publica (duplicata possível, tratada pelo consumidor).
   */
  async publishBatch(): Promise<PublishBatchResult> {
    let published = 0;
    let failed = 0;

    await this.em.fork().transactional(async (em) => {
      const rows = await em.execute<OutboxDbRow[]>(
        `SELECT id, aggregate_id, event_type, payload, occurred_at, attempts, next_attempt_at, published_at
           FROM outbox_messages
          WHERE published_at IS NULL AND (next_attempt_at IS NULL OR next_attempt_at <= now())
          ORDER BY occurred_at
          LIMIT ?
          FOR UPDATE SKIP LOCKED`,
        [this.batchSize],
      );

      for (const r of rows) {
        const msg = OutboxMessage.rehydrate({
          id: r.id, aggregateId: r.aggregate_id, eventType: r.event_type,
          payload: r.payload, occurredAt: new Date(r.occurred_at), attempts: r.attempts,
          nextAttemptAt: r.next_attempt_at ? new Date(r.next_attempt_at) : undefined,
          publishedAt: undefined,
        });
        const now = new Date();
        try {
          await this.sqs.send(new SendMessageCommand({
            QueueUrl: this.queueUrl,
            MessageBody: JSON.stringify(msg.payload),
            MessageGroupId: msg.aggregateId,
            MessageDeduplicationId: msg.id,
          }));
          msg.markPublished(now);
          await em.execute(
            `UPDATE outbox_messages SET published_at = ? WHERE id = ?`, [now, msg.id],
          );
          published++;
        } catch {
          msg.scheduleRetry(now);
          await em.execute(
            `UPDATE outbox_messages SET attempts = ?, next_attempt_at = ? WHERE id = ?`,
            [msg.attempts, msg.nextAttemptAt, msg.id],
          );
          failed++;
        }
      }
    });

    metrics.set(M.outboxLag, await this.lagSeconds());
    if (failed > 0) metrics.inc(M.retries, { source: "outbox" }, failed);

    return { published, failed };
  }

  /** Lag = idade da mensagem pendente mais antiga, em segundos (métrica). */
  async lagSeconds(): Promise<number> {
    const [r] = await this.em.fork().getConnection().execute<{ lag: number | null }[]>(
      `SELECT EXTRACT(EPOCH FROM (now() - min(occurred_at)))::float AS lag
         FROM outbox_messages WHERE published_at IS NULL`,
    );
    return r?.lag ?? 0;
  }
}

export const newId = () => randomUUID();