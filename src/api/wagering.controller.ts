import { Body, Controller, Get, Headers, Inject, Param, Post, Res } from "@nestjs/common";
import type { Response } from "express";
import { SubmitTransactionUseCase } from "../application/submit-transaction";
import { QueryService } from "../application/queries";
import { WagerTransactionStatus } from "../domain/wager-transaction";
import { assertUuid, parseSubmitBody } from "./validation";

@Controller()
export class WageringController {
  constructor(
    @Inject(SubmitTransactionUseCase) private readonly submit: SubmitTransactionUseCase,
    @Inject(QueryService) private readonly queries: QueryService,
  ) {}

  @Post("wagering/transactions")
  async submitTransaction(
    @Headers("idempotency-key") key: string | undefined,
    @Headers("x-correlation-id") correlationId: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.submit.execute(parseSubmitBody(key, body, correlationId));
    // 200 = processada (inclui replay) | 202 = aguardando referência | 422 = rejeitada por regra
    if (result.status === WagerTransactionStatus.Rejected) res.status(422);
    else if (result.status === WagerTransactionStatus.PendingReference) res.status(202);
    else res.status(200);
    return result;
  }

  @Get("wagering/transactions/:transactionId")
  byId(@Param("transactionId") id: string) {
    assertUuid(id, "transactionId");
    return this.queries.getTransactionById(id);
  }

  @Get("providers/:providerId/wagering/transactions/:externalTransactionId")
  byProvider(
    @Param("providerId") providerId: string,
    @Param("externalTransactionId") externalId: string,
  ) {
    return this.queries.getTransactionByProvider(providerId, externalId);
  }
}