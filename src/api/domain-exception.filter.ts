import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from "@nestjs/common";
import { ConnectionException, DeadlockException, LockWaitTimeoutException } from "@mikro-orm/core";
import {
  DomainError, InvalidMoneyError, CurrencyMismatchError, InvalidInputError,
  UnsupportedKindError, IdempotencyConflictError, WalletAlreadyExistsError,
  WalletNotFoundError, TransactionNotFoundError,
} from "../domain/errors";
import { metrics, M } from "../observability/metrics";

type ErrorClass = new (...args: never[]) => Error;

/** Mapeamento único de erros de domínio para HTTP, válido para todos os endpoints. */
const STATUS_BY_ERROR: [ErrorClass, number][] = [
  [InvalidMoneyError, 400],
  [CurrencyMismatchError, 400],
  [InvalidInputError, 400],
  [UnsupportedKindError, 400],
  [WalletNotFoundError, 404],
  [TransactionNotFoundError, 404],
  [IdempotencyConflictError, 409],
  [WalletAlreadyExistsError, 409],
];

const NETWORK_CODES = ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "57P01", "53300"];

function isTransientInfra(e: unknown): boolean {
  if (e instanceof ConnectionException || e instanceof DeadlockException ||
    e instanceof LockWaitTimeoutException) return true;
  const code = (e as { code?: string } | null)?.code;
  return typeof code === "string" && NETWORK_CODES.includes(code);
}

@Catch()
export class DomainExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(DomainExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse();

    if (exception instanceof HttpException) {
      res.status(exception.getStatus()).json(exception.getResponse());
      return;
    }
    if (exception instanceof DomainError) {
      const status = STATUS_BY_ERROR.find(([cls]) => exception instanceof cls)?.[1] ?? 422;
      res.status(status).json({ error: exception.name, message: exception.message });
      return;
    }
    if (isTransientInfra(exception)) {
      this.logger.warn(`Falha transitória de infraestrutura: ${(exception as Error).message}`);
      if (exception instanceof DeadlockException || exception instanceof LockWaitTimeoutException) {
        metrics.inc(M.lockConflicts);
      }
      res.setHeader("Retry-After", "1");
      res.status(503).json({
        error: "ServiceUnavailable", message: "Falha transitória; pode reenviar", retryable: true,
      });
      return;
    }
    this.logger.error(exception instanceof Error ? exception.stack : String(exception));
    res.status(500).json({ error: "InternalError", message: "Erro interno" });
  }
}