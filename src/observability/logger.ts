/** Log JSON de uma linha. Nunca recebe payload financeiro completo, só identificadores. */
export interface LogContext {
  correlationId?: string; messageId?: string; transactionId?: string;
  walletId?: string; providerId?: string;
}

export function logEvent(level: "info" | "warn" | "error", msg: string, ctx: LogContext = {}): void {
  console.log(JSON.stringify({ ts: new Date().toISOString(), level, msg, ...ctx }));
}