import { Controller, Get, Header, Inject, Param, Post, ServiceUnavailableException } from "@nestjs/common";
import { EntityManager } from "@mikro-orm/postgresql";
import { ReconciliationService } from "../application/reconciliation";
import { createSqsClient, queueUrl } from "../infrastructure/sqs/sqs.client";
import { metrics } from "../observability/metrics";
import { assertUuid } from "./validation";

@Controller()
export class OpsController {
  private readonly sqs = createSqsClient();

  constructor(
    @Inject(EntityManager) private readonly em: EntityManager,
    @Inject(ReconciliationService) private readonly recon: ReconciliationService,
  ) {}

  @Post("wallets/:walletId/reconciliation")
  reconcile(@Param("walletId") id: string) {
    assertUuid(id, "walletId");
    return this.recon.reconcile(id);
  }

  @Get("health/live")
  live() { return { status: "ok" }; }

  @Get("health/ready")
  async ready() {
    const checks: Record<string, string> = {};
    try { await this.em.fork().execute("SELECT 1"); checks.postgres = "up"; }
    catch { checks.postgres = "down"; }
    try {
      await queueUrl(this.sqs, process.env.SQS_WAGER_QUEUE ?? "wager-transactions.fifo");
      checks.sqs = "up";
    } catch { checks.sqs = "down"; }
    if (Object.values(checks).includes("down")) {
      throw new ServiceUnavailableException({ status: "unavailable", checks });
    }
    return { status: "ok", checks };
  }

  @Get("metrics")
  @Header("Content-Type", "text/plain; version=0.0.4")
  metrics() { return metrics.render(); }
}