import { createHash } from "crypto";
import { Logger } from "@nestjs/common";
import { EntityManager } from "@mikro-orm/postgresql";
import {
  SQSClient, ReceiveMessageCommand, DeleteMessageCommand,
  ChangeMessageVisibilityCommand, SendMessageCommand, Message,
} from "@aws-sdk/client-sqs";
import { SubmitTransactionUseCase } from "../../application/submit-transaction";
import { DomainError } from "../../domain/errors";
import { InboxRef } from "../../domain/inbox-message";
import { parseSubmitBody } from "../../api/validation";
import { InboxRepository } from "../persistence/repositories";
import { metrics, M } from "../../observability/metrics";

class PermanentMessageError extends Error {}

export interface ConsumerOptions {
  consumerName?: string;
  maxReceives?: number;   // deve bater com o maxReceiveCount da redrive policy
  waitSeconds?: number;
}

export class WagerConsumer {
  private readonly logger = new Logger(WagerConsumer.name);
  private readonly consumerName: string;
  private readonly maxReceives: number;
  private readonly waitSeconds: number;
  private stopping = false;
  private loop?: Promise<void>;

  constructor(
    private readonly em: EntityManager,
    private readonly sqs: SQSClient,
    private readonly useCase: SubmitTransactionUseCase,
    private readonly queueUrl: string,
    private readonly dlqUrl: string,
    opts: ConsumerOptions = {},
  ) {
    this.consumerName = opts.consumerName ?? "wager-transactions-consumer";
    this.maxReceives = opts.maxReceives ?? 5;
    this.waitSeconds = opts.waitSeconds ?? 5;
  }

  start(): void {
    this.stopping = false;
    this.loop = this.run();
  }

  /** Shutdown gracioso: termina a mensagem em andamento e devolve as demais do lote. */
  async stop(): Promise<void> {
    this.stopping = true;
    await this.loop;
  }

  private async run(): Promise<void> {
    while (!this.stopping) {
      try {
        await this.pollOnce();
      } catch (e) {
        this.logger.error(`consumer: erro no polling: ${(e as Error).message}`);
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }

  /** Recebe e trata um lote. `skipAck` simula a morte do processo entre o commit e o ack. */
  async pollOnce(opts: { skipAck?: boolean } = {}): Promise<number> {
    const res = await this.sqs.send(new ReceiveMessageCommand({
      QueueUrl: this.queueUrl,
      MaxNumberOfMessages: 10,
      WaitTimeSeconds: this.waitSeconds,
      MessageSystemAttributeNames: ["All"],
    }));
    const messages = res.Messages ?? [];
    for (const m of messages) {
      if (this.stopping) {
        await this.changeVisibility(m, 0); // devolve na hora para outra instância
        continue;
      }
      await this.handle(m, opts.skipAck ?? false);
    }
    return messages.length;
  }

  private async handle(m: Message, skipAck: boolean): Promise<void> {
    const receiveCount = Number(m.Attributes?.ApproximateReceiveCount ?? "1");
    try {
      await this.process(m);
      if (!skipAck) await this.ack(m); // ack SOMENTE depois do commit
    } catch (e) {
      const permanent = e instanceof PermanentMessageError || e instanceof DomainError;
      const reason = (e as Error).message;
      if (permanent || receiveCount >= this.maxReceives) {
        this.logger.warn(`mensagem ${m.MessageId} -> DLQ (${permanent ? "permanente" : "tentativas esgotadas"}): ${reason}`);
        await this.sendToDlq(m, reason);
        metrics.inc(M.dlq);
        await this.ack(m);
      } else {
        const delay = Math.min(2 ** receiveCount, 300); // backoff: 2s, 4s, 8s...
        this.logger.warn(`mensagem ${m.MessageId} falhou (tentativa ${receiveCount}); retry em ${delay}s`);
        metrics.inc(M.retries);
        await this.changeVisibility(m, delay);
      }
    }
  }

  private async process(m: Message): Promise<void> {
    const body = m.Body ?? "";
    const payloadHash = createHash("sha256").update(body).digest("hex");

    let env: { messageId?: unknown; type?: unknown; data?: unknown };
    try { env = JSON.parse(body); } catch { throw new PermanentMessageError("JSON inválido"); }
    if (
      !env || typeof env.messageId !== "string" || env.type !== "WagerTransactionRequested" ||
      env.data === null || typeof env.data !== "object"
    ) throw new PermanentMessageError("Envelope inválido");

    const ref: InboxRef = { consumerName: this.consumerName, messageId: env.messageId, payloadHash };

    // Dedup persistente: a mesma mensagem não tem efeito duas vezes.
    const seen = await new InboxRepository(this.em.fork()).find(ref.consumerName, ref.messageId);
    if (seen) {
      if (seen.payloadHash !== payloadHash) {
        throw new PermanentMessageError("messageId reutilizado com payload diferente");
      }
      if (seen.isProcessed()) {
        this.logger.log(`duplicata ignorada: messageId=${ref.messageId}`);
        return;
      }
    }

    // Mesmo use case da API HTTP. A inbox é gravada dentro da transação dele.
    const data = env.data as Record<string, unknown>;
    const input = parseSubmitBody(data.idempotencyKey as string | undefined, data, ref.messageId);
    await this.useCase.execute(input, ref);

    // Caminho rápido de replay não abre transação: garante o registro (idempotente).
    await new InboxRepository(this.em.fork()).markProcessed(ref, new Date());
  }

  private ack(m: Message) {
    return this.sqs.send(new DeleteMessageCommand({ QueueUrl: this.queueUrl, ReceiptHandle: m.ReceiptHandle }));
  }

  private changeVisibility(m: Message, seconds: number) {
    return this.sqs.send(new ChangeMessageVisibilityCommand({
      QueueUrl: this.queueUrl, ReceiptHandle: m.ReceiptHandle, VisibilityTimeout: seconds,
    }));
  }

  private sendToDlq(m: Message, reason: string) {
    return this.sqs.send(new SendMessageCommand({
      QueueUrl: this.dlqUrl,
      MessageBody: m.Body ?? "",
      MessageGroupId: m.Attributes?.MessageGroupId ?? "unknown",
      MessageDeduplicationId: m.MessageId,
      MessageAttributes: {
        FailureReason: { DataType: "String", StringValue: reason.slice(0, 200) },
      },
    }));
  }
}