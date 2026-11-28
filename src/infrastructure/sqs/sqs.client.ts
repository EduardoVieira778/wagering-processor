import {
  SQSClient, CreateQueueCommand, GetQueueUrlCommand, GetQueueAttributesCommand,
} from "@aws-sdk/client-sqs";

export function createSqsClient(): SQSClient {
  return new SQSClient({
    region: process.env.AWS_REGION ?? "us-east-1",
    endpoint: process.env.SQS_ENDPOINT ?? "http://localhost:4566",
    credentials: {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID ?? "test",
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY ?? "test",
    },
  });
}

/** Cria (se preciso) a fila FIFO e devolve a URL. Idempotente. */
export async function ensureFifoQueue(
  sqs: SQSClient, name: string, extra: Record<string, string> = {},
): Promise<string> {
  const res = await sqs.send(new CreateQueueCommand({
    QueueName: name,
    Attributes: { FifoQueue: "true", ContentBasedDeduplication: "false", ...extra },
  }));
  return res.QueueUrl!;
}

export async function queueUrl(sqs: SQSClient, name: string): Promise<string> {
  return (await sqs.send(new GetQueueUrlCommand({ QueueName: name }))).QueueUrl!;
}

export async function queueArn(sqs: SQSClient, url: string): Promise<string> {
  const r = await sqs.send(new GetQueueAttributesCommand({
    QueueUrl: url, AttributeNames: ["QueueArn"],
  }));
  return r.Attributes!.QueueArn!;
}