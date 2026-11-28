import { EntityManager } from "@mikro-orm/postgresql";
import { Money, MoneyProps } from "../domain/money";
import { WalletNotFoundError } from "../domain/errors";
import { WalletRepository, LedgerRepository } from "../infrastructure/persistence/repositories";
import { metrics, M } from "../observability/metrics";
import { logEvent } from "../observability/logger";

export interface ReconciliationResult {
  walletId: string;
  storedBalance: MoneyProps;
  calculatedBalance: MoneyProps;
  difference: MoneyProps;
  consistent: boolean;
  checkedEntries: number;
}

export class ReconciliationService {
  constructor(private readonly em: EntityManager) {}

  async reconcile(walletId: string): Promise<ReconciliationResult> {
    // Snapshot consistente: saldo e ledger lidos na mesma transação.
    return this.em.fork().transactional(async (em) => {
      const wallet = await new WalletRepository(em).findById(walletId);
      if (!wallet) throw new WalletNotFoundError(`Wallet ${walletId} não encontrada`);

      const total = await new LedgerRepository(em).sumForWallet(walletId);
      const [{ n }] = await em.execute<{ n: number }[]>(
        "SELECT count(*)::int AS n FROM wallet_ledger_entries WHERE wallet_id = ?", [walletId],
      );

      const negative = total.startsWith("-");
      const abs = Money.from({ amount: negative ? total.slice(1) : total, currency: wallet.currency });
      const calculated = negative ? abs.negate() : abs;
      const difference = wallet.balance.subtract(calculated);
      const consistent = difference.isZero();

      if (!consistent) {
        metrics.inc(M.reconDivergence);
        logEvent("error", "divergência de reconciliação", { walletId });
      }
      return {
        walletId,
        storedBalance: wallet.balance.toJSON(),
        calculatedBalance: calculated.toJSON(),
        difference: difference.toJSON(),
        consistent,
        checkedEntries: n,
      };
    });
  }
}