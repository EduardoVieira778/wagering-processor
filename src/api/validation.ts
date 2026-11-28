import { InvalidInputError } from "../domain/errors";
import type { SubmitTransactionInput } from "../application/submit-transaction";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertUuid(value: string, name: string): void {
  if (!UUID.test(value)) throw new InvalidInputError(`${name} deve ser um UUID`);
}

function requiredString(obj: Record<string, unknown>, field: string): string {
  const v = obj[field];
  if (typeof v !== "string" || v.trim() === "") {
    throw new InvalidInputError(`${field} é obrigatório e deve ser texto`);
  }
  return v;
}

/** Valida o formato do JSON de entrada. Regras de domínio (Money, kind) ficam no use case. */
export function parseSubmitBody(
  idempotencyKey: string | undefined,
  body: unknown,
  correlationId?: string,
): SubmitTransactionInput {
  if (typeof idempotencyKey !== "string" || idempotencyKey.trim() === "") {
    throw new InvalidInputError("Header Idempotency-Key é obrigatório");
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new InvalidInputError("Corpo da requisição deve ser um objeto JSON");
  }
  const b = body as Record<string, unknown>;

  const playerId = requiredString(b, "playerId");
  const walletId = requiredString(b, "walletId");
  assertUuid(playerId, "playerId");
  assertUuid(walletId, "walletId");

  const money = b.money as Record<string, unknown> | undefined;
  if (money === null || typeof money !== "object") {
    throw new InvalidInputError("money é obrigatório");
  }

  const ref = b.referenceExternalTransactionId;
  if (ref !== undefined && ref !== null && (typeof ref !== "string" || ref.trim() === "")) {
    throw new InvalidInputError("referenceExternalTransactionId deve ser texto");
  }

  return {
    idempotencyKey,
    providerId: requiredString(b, "providerId"),
    externalTransactionId: requiredString(b, "externalTransactionId"),
    playerId,
    walletId,
    roundId: requiredString(b, "roundId"),
    gameId: requiredString(b, "gameId"),
    kind: requiredString(b, "kind"),
    money: { amount: money.amount as string, currency: money.currency as string },
    referenceExternalTransactionId: (ref as string | null | undefined) ?? undefined,
    correlationId,
  };
}