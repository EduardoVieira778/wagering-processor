import { Body, Controller, Inject, Post } from "@nestjs/common";
import { CreateWalletUseCase } from "../application/create-wallet";
import type { CreateWalletInput } from "../application/create-wallet";

@Controller("wallets")
export class WalletsController {
  constructor(@Inject(CreateWalletUseCase) private readonly createWallet: CreateWalletUseCase) {}

  @Post()
  create(@Body() body: CreateWalletInput) {
    return this.createWallet.execute(body);
  }
}