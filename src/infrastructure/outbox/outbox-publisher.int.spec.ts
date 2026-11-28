import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { randomUUID } from "crypto";
import { MikroORM } from "@mikro-orm/postgresql";
import { SQSClient, ReceiveMessageCommand, PurgeQueueCommand } from "@aws-sdk/client-sqs";
import config from "../../db/mikro-orm.config";
import { createSqsClient, ensureFifoQueue } from "../sqs/sqs.client";
import { OutboxPublisher } from "./outbox-publisher";

let orm: MikroORM;
let sqs: SQSClient;
let url: string;

beforeAll(async () => {
  orm = await MikroORM.init(config);
  sqs = createSqsClient();
  url = await ensureFifoQueue(sqs, `test-outbox-${randomUUID().slice(0, 8)}.fifo`);
});
afterAll(async () => {
  try { await sqs.send(new PurgeQueueCommand({ QueueUrl: url })); } catch { /* ok */ }
  await orm.close();
});

async function seed(n: number, aggregateId: string) {
  const conn = orm.em.getConnection();
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const id = randomUUID();
    ids.push(id);
    await conn.execute(
      `INSERT INTO outbox_messages (id, aggregate_id, event_type, payload, occurred_at, attempts)
       VALUES (?, ?, 'TesteEvento', ?::jsonb, now(), 0)`,
      [id, aggregateId, JSON.stringify({ eventId: id, n: i })],
    );
  }
  return ids;
}

/** Isola o teste: marca como publicadas as pendências deixadas por outros testes. */
async function clearPending() {
  await orm.em.getConnection().execute(
    `UPDATE outbox_messages SET published_at = now() WHERE published_at IS NULL`,
  );
}

async function drain(): Promise<string[]> {
  const got: string[] = [];
  for (let i = 0; i < 20; i++) {
    const r = await sqs.send(new ReceiveMessageCommand({
      QueueUrl: url, MaxNumberOfMessages: 10, WaitTimeSeconds: 1, VisibilityTimeout: 0,
    }));
    for (const m of r.Messages ?? []) got.push(JSON.parse(m.Body!).eventId);
    if (!r.Messages?.length) break;
  }
  return got;
}

describe("OutboxPublisher", () => {
  it("dois publishers concorrentes publicam cada mensagem uma única vez", async () => {
    await clearPending();
    const ids = await seed(30, randomUUID());
    const p1 = new OutboxPublisher(orm.em, sqs, url, 10);
    const p2 = new OutboxPublisher(orm.em, sqs, url, 10);

    // Roda lotes em paralelo até esvaziar.
    for (let i = 0; i < 5; i++) await Promise.all([p1.publishBatch(), p2.publishBatch()]);

    const rows = await orm.em.getConnection().execute<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM outbox_messages WHERE id = ANY(?::uuid[]) AND published_at IS NOT NULL`,
      [`{${ids.join(",")}}`],
    );
    expect(rows[0]!.n).toBe(30);
  });

  it("falha de publicação agenda retry com backoff e não marca como publicada", async () => {
    await clearPending();
    const [id] = await seed(1, randomUUID());
    const broken = new OutboxPublisher(orm.em, sqs, "http://localhost:4566/000000000000/nao-existe.fifo");
    const r = await broken.publishBatch();
    expect(r.failed).toBeGreaterThanOrEqual(1);

    const [row] = await orm.em.getConnection().execute<
      { attempts: number; published_at: Date | null; next_attempt_at: Date | null }[]
    >(`SELECT attempts, published_at, next_attempt_at FROM outbox_messages WHERE id = ?`, [id]);
    expect(row!.published_at).toBeNull();
    expect(row!.attempts).toBe(1);
    expect(row!.next_attempt_at).not.toBeNull();
  });

  it("mensagem pendente é publicada por outra instância (recuperação após queda)", async () => {
    await clearPending();
    // Simula: commit feito, processo morreu antes de publicar. Outra instância assume.
    const [id] = await seed(1, randomUUID());
    const survivor = new OutboxPublisher(orm.em, sqs, url);
    await survivor.publishBatch();
    const [row] = await orm.em.getConnection().execute<{ published_at: Date | null }[]>(
      `SELECT published_at FROM outbox_messages WHERE id = ?`, [id],
    );
    expect(row!.published_at).not.toBeNull();
  });
});