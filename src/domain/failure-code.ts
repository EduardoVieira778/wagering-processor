/** Códigos estáveis e legíveis por máquina. Documentar no ARCHITECTURE.md. */
export enum FailureCode {
    InsufficientFunds = "INSUFFICIENT_FUNDS",             // BET sem saldo (reenviar pode funcionar depois)
    ReversalWouldOverdraw = "REVERSAL_WOULD_OVERDRAW",    // reversão deixaria saldo negativo
    ReferenceNotFound = "REFERENCE_NOT_FOUND",            // referência não chegou no prazo
    ReferenceMismatch = "REFERENCE_MISMATCH",             // outro provider/player/wallet/moeda/rodada
    InvalidReferenceKind = "INVALID_REFERENCE_KIND",      // ex.: REFUND referenciando WIN
    AlreadyReversed = "ALREADY_REVERSED",                 // referência já revertida
    ReversalAmountMismatch = "REVERSAL_AMOUNT_MISMATCH",  // valor diferente da referência
    ReferenceNotProcessed = "REFERENCE_NOT_PROCESSED",    // referência rejeitada/falha
    WalletNotFound = "WALLET_NOT_FOUND",
    InternalError = "INTERNAL_ERROR",                     // usado em FAILED
    WalletMismatch = "WALLET_MISMATCH", // playerId ou moeda não conferem com a wallet
}