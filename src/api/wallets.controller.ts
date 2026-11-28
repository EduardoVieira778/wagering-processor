import { Body, Controller, Get, Inject, Param, Post, Query } from "@nestjs/common";
import { CreateWalletUseCase } from "../application/create-wallet";
import type { CreateWalletInput } from "../application/create-wallet";
import { QueryService } from "../application/queries";
import { assertUuid } from "./validation";

@Controller("wallets")
export class WalletsController {
  constructor(
    @Inject(CreateWalletUseCase) private readonly createWallet: CreateWalletUseCase,
    @Inject(QueryService) private readonly queries: QueryService,
  ) {}

  @Post()
  create(@Body() body: CreateWalletInput) {
    return this.createWallet.execute(body);
  }

  @Get(":walletId")
  get(@Param("walletId") id: string) {
    assertUuid(id, "walletId");
    return this.queries.getWallet(id);
  }

  @Get(":walletId/ledger")
  ledger(
    @Param("walletId") id: string,
    @Query("cursor") cursor?: string,
    @Query("limit") limit?: string,
  ) {
    assertUuid(id, "walletId");
    return this.queries.getLedger(id, cursor, limit);
  }
}