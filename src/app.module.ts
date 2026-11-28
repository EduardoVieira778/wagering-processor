import { Module } from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import { MikroOrmModule } from "@mikro-orm/nestjs";
import { EntityManager } from "@mikro-orm/postgresql";
import config from "./db/mikro-orm.config";
import { CreateWalletUseCase } from "./application/create-wallet";
import { SubmitTransactionUseCase } from "./application/submit-transaction";
import { QueryService } from "./application/queries";
import { ReconciliationService } from "./application/reconciliation";
import { WalletsController } from "./api/wallets.controller";
import { WageringController } from "./api/wagering.controller";
import { OpsController } from "./api/ops.controller";
import { DomainExceptionFilter } from "./api/domain-exception.filter";
import { MessagingService } from "./infrastructure/messaging.service";

@Module({
  imports: [MikroOrmModule.forRoot(config)],
  controllers: [WalletsController, WageringController, OpsController],
  providers: [
    { provide: CreateWalletUseCase, useFactory: (em: EntityManager) => new CreateWalletUseCase(em), inject: [EntityManager] },
    { provide: SubmitTransactionUseCase, useFactory: (em: EntityManager) => new SubmitTransactionUseCase(em), inject: [EntityManager] },
    { provide: QueryService, useFactory: (em: EntityManager) => new QueryService(em), inject: [EntityManager] },
    { provide: ReconciliationService, useFactory: (em: EntityManager) => new ReconciliationService(em), inject: [EntityManager] },
    { provide: APP_FILTER, useClass: DomainExceptionFilter },
    MessagingService,
  ],
})
export class AppModule {}