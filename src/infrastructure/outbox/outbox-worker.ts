import { Logger } from "@nestjs/common";
import { OutboxPublisher } from "./outbox-publisher";

/** Laço de polling. Várias instâncias podem rodar juntas (SKIP LOCKED). */
export class OutboxWorker {
  private readonly logger = new Logger(OutboxWorker.name);
  private running = false;
  private loop?: Promise<void>;

  constructor(private readonly publisher: OutboxPublisher, private readonly intervalMs = 500) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loop = this.run();
  }

  /** Para de pegar lotes novos e espera o lote em andamento terminar (shutdown gracioso). */
  async stop(): Promise<void> {
    this.running = false;
    await this.loop;
  }

  private async run(): Promise<void> {
    while (this.running) {
      try {
        const { published, failed } = await this.publisher.publishBatch();
        if (published + failed > 0) {
          this.logger.log(`outbox: publicadas=${published} falhas=${failed}`);
          continue; // havia trabalho: tenta de novo sem esperar
        }
      } catch (e) {
        this.logger.error(`outbox: erro no lote: ${(e as Error).message}`);
      }
      await new Promise((r) => setTimeout(r, this.intervalMs));
    }
  }
}