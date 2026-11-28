/** Instância de teste: roda consumidor SQS + workers como um processo independente. */
import { MikroORM } from "@mikro-orm/postgresql";
import config from "../db/mikro-orm.config";
import { createSqsClient, ensureFifoQueue, queueArn } from "../infrastructure/sqs/sqs.client";
import { WagerConsumer } from "../infrastructure/sqs/wager-consumer";
import { OutboxPublisher } from "../infrastructure/outbox/outbox-publisher";
import { OutboxWorker } from "../infrastructure/outbox/outbox-worker";
import { PendingReferenceWorker } from "../infrastructure/pending-reference-worker";
import { SubmitTransactionUseCase } from "../application/submit-transaction";

async function main(): Promise<void> {
  const queueName = process.env.TEST_QUEUE!;
  const dlqName = process.env.TEST_DLQ!;
  const eventsName = process.env.TEST_EVENTS!;

  const orm = await MikroORM.init(config);
  const sqs = createSqsClient();
  const dlqUrl = await ensureFifoQueue(sqs, dlqName);
  const queueUrl = await ensureFifoQueue(sqs, queueName, {
    VisibilityTimeout: "5",
    RedrivePolicy: JSON.stringify({ deadLetterTargetArn: await queueArn(sqs, dlqUrl), maxReceiveCount: "5" }),
  });
  const eventsUrl = await ensureFifoQueue(sqs, eventsName);

  const useCase = new SubmitTransactionUseCase(orm.em);
  const consumer = new WagerConsumer(orm.em, sqs, useCase, queueUrl, dlqUrl, { waitSeconds: 1 });
  const outbox = new OutboxWorker(new OutboxPublisher(orm.em, sqs, eventsUrl));
  const pending = new PendingReferenceWorker(orm.em, useCase);

  consumer.start();
  outbox.start();
  pending.start();
  console.log("READY");

  const shutdown = async () => {
    await consumer.stop();
    await outbox.stop();
    await pending.stop();
    await orm.close();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((e) => { console.error(e); process.exit(1); });