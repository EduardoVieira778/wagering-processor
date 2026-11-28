import { Logger } from "@nestjs/common";
import { EntityManager } from "@mikro-orm/postgresql";
import { SubmitTransactionUseCase } from "../application/submit-transaction";
import { WagerTransactionRepository } from "./persistence/repositories";

export class PendingReferenceWorker {
  private readonly logger = new Logger(PendingReferenceWorker.name);
  private running = false;
  private loop?: Promise<void>;

  constructor(
    private readonly em: EntityManager,
    private readonly useCase: SubmitTransactionUseCase,
    private readonly intervalMs = 1000,
  ) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loop = this.run();
  }

  async stop(): Promise<void> {
    this.running = false;
    await this.loop;
  }

  /** Um ciclo: tenta reprocessar as vencidas. Seguro com várias instâncias (lock da wallet + relê status). */
  async runOnce(): Promise<number> {
    const ids = await new WagerTransactionRepository(this.em.fork()).findDuePendingReference(20);
    for (const id of ids) {
      try { await this.useCase.retryPendingReference(id); }
      catch (e) { this.logger.error(`pending-reference ${id}: ${(e as Error).message}`); }
    }
    return ids.length;
  }

  private async run(): Promise<void> {
    while (this.running) {
      try { if ((await this.runOnce()) > 0) continue; }
      catch (e) { this.logger.error(`pending-reference: ${(e as Error).message}`); }
      await new Promise((r) => setTimeout(r, this.intervalMs));
    }
  }
}