import { Module } from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import { MikroOrmModule } from "@mikro-orm/nestjs";
import { EntityManager } from "@mikro-orm/postgresql";
import config from "./db/mikro-orm.config";
import { CreateWalletUseCase } from "./application/create-wallet";
import { WalletsController } from "./api/wallets.controller";
import { DomainExceptionFilter } from "./api/domain-exception.filter";

@Module({
  imports: [MikroOrmModule.forRoot(config)],
  controllers: [WalletsController],
  providers: [
    {
      provide: CreateWalletUseCase,
      useFactory: (em: EntityManager) => new CreateWalletUseCase(em),
      inject: [EntityManager],
    },
    { provide: APP_FILTER, useClass: DomainExceptionFilter },
  ],
})
export class AppModule {}