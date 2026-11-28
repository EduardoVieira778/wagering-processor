import { createHash } from "crypto";
import { Money, MoneyProps } from "./money";

export interface PayloadFields {
  providerId: string;
  externalTransactionId: string;
  playerId: string;
  walletId: string;
  roundId: string;
  gameId: string;
  kind: string;
  money: MoneyProps;
  referenceExternalTransactionId?: string;
}

/** JSON com chaves ordenadas; chaves undefined são ignoradas. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const parts = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`);
    return `{${parts.join(",")}}`;
  }
  return JSON.stringify(value);
}

/** SHA-256 (hex) do JSON canônico dos campos de negócio. Header e transporte ficam de fora. */
export function computePayloadHash(f: PayloadFields): string {
  const normalized = { ...f, money: Money.from(f.money).toJSON() }; // "25" e "25.00" => mesmo hash
  return createHash("sha256").update(canonicalJson(normalized)).digest("hex");
}