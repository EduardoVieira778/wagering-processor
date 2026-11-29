import { BeforeApplicationShutdown, Inject, Injectable, OnApplicationBootstrap } from "@nestjs/common";
import { EntityManager } from "@mikro-orm/postgresql";
import { SubmitTransactionUseCase } from "../application/submit-transaction";
import { createSqsClient, ensureFifoQueue, queueArn } from "./sqs/sqs.client";
import { WagerConsumer } from "./sqs/wager-consumer";
import { OutboxPublisher } from "./outbox/outbox-publisher";
import { OutboxWorker } from "./outbox/outbox-worker";
import { PendingReferenceWorker } from "./pending-reference-worker";

@Injectable()
export class MessagingService implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private consumer?: WagerConsumer;
  private outboxWorker?: OutboxWorker;
  private pendingWorker?: PendingReferenceWorker;

  constructor(
    @Inject(EntityManager) private readonly em: EntityManager,
    @Inject(SubmitTransactionUseCase) private readonly submit: SubmitTransactionUseCase,
  ) { }

  async onApplicationBootstrap(): Promise<void> {
    const sqs = createSqsClient();

    const dlqUrl = await ensureFifoQueue(sqs, process.env.SQS_WAGER_DLQ ?? "wager-transactions-dlq.fifo");
    const dlqArn = await queueArn(sqs, dlqUrl);
    const queueUrl = await ensureFifoQueue(sqs, process.env.SQS_WAGER_QUEUE ?? "wager-transactions.fifo", {
      VisibilityTimeout: "30",
      RedrivePolicy: JSON.stringify({ deadLetterTargetArn: dlqArn, maxReceiveCount: "5" }),
    });
    const eventsUrl = await ensureFifoQueue(sqs, process.env.SQS_EVENTS_QUEUE ?? "wager-events.fifo");

    this.consumer = new WagerConsumer(this.em, sqs, this.submit, queueUrl, dlqUrl);
    this.outboxWorker = new OutboxWorker(new OutboxPublisher(this.em, sqs, eventsUrl));
    this.consumer.start();
    this.outboxWorker.start();
    this.pendingWorker = new PendingReferenceWorker(this.em, this.submit);
    this.pendingWorker.start();

  }

  /** SIGTERM: para de pegar trabalho novo e conclui o que está em andamento. */
  async beforeApplicationShutdown(): Promise<void> {
    console.log("shutdown: parando consumidor e workers");
    await this.consumer?.stop();
    await this.outboxWorker?.stop();
    await this.pendingWorker?.stop();
  }
}