import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from "@nestjs/common";
import {
  DomainError, InvalidMoneyError, CurrencyMismatchError, InvalidInputError,
  UnsupportedKindError, IdempotencyConflictError, WalletAlreadyExistsError, WalletNotFoundError,
} from "../domain/errors";

type ErrorClass = new (...args: never[]) => Error;

/** Mapeamento único de erros de domínio para HTTP, válido para todos os endpoints. */
const STATUS_BY_ERROR: [ErrorClass, number][] = [
  [InvalidMoneyError, 400],
  [CurrencyMismatchError, 400],
  [InvalidInputError, 400],
  [UnsupportedKindError, 400],
  [WalletNotFoundError, 404],
  [IdempotencyConflictError, 409],
  [WalletAlreadyExistsError, 409],
];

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
    this.logger.error(exception instanceof Error ? exception.stack : String(exception));
    res.status(500).json({ error: "InternalError", message: "Erro interno" });
  }
}