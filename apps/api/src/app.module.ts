// SPDX-License-Identifier: AGPL-3.0-or-later
import { type DynamicModule, Global, Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { AccountsModule } from './accounts/accounts.module.js';
import { AuthModule } from './auth/auth.module.js';
import { ConnectionsModule } from './connections/connections.module.js';
import { ConsentRequestsModule } from './consent-requests/consent-requests.module.js';
import { ProblemFilter } from './common/problem.filter.js';
import { APP_CONFIG, type AppConfig } from './config.js';
import { CryptoModule } from './crypto/crypto.module.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthController } from './health/health.controller.js';
import { HouseholdsModule } from './households/households.module.js';
import { ImportsModule } from './imports/imports.module.js';
import { LedgerModule } from './ledger/ledger.module.js';
import { BudgetsModule } from './budgets/budgets.module.js';
import { DeparturesModule } from './departures/departures.module.js';
import { GoalsModule } from './goals/goals.module.js';
import { McpModule } from './mcp/mcp.module.js';
import { RecapModule } from './recap/recap.module.js';
import { InvestmentsModule } from './investments/investments.module.js';
import { RecurringModule } from './recurring/recurring.module.js';
import { RulesModule } from './rules/rules.module.js';
import { SharedCostsModule } from './shared-costs/shared-costs.module.js';
import { MeController } from './me/me.controller.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { WebhooksModule } from './webhooks/webhooks.module.js';

@Global()
@Module({})
class ConfigModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: ConfigModule,
      providers: [{ provide: APP_CONFIG, useValue: config }],
      exports: [APP_CONFIG],
    };
  }
}

@Module({})
export class AppModule {
  static register(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot(config),
        DatabaseModule.forRoot(config.databaseUrl),
        CryptoModule.forRoot(config),
        AuthModule,
        HouseholdsModule,
        AccountsModule,
        ConnectionsModule,
        ConsentRequestsModule,
        LedgerModule,
        ImportsModule,
        BudgetsModule,
        GoalsModule,
        DeparturesModule,
        McpModule,
        RecapModule,
        RecurringModule,
        InvestmentsModule,
        NotificationsModule,
        RulesModule,
        SharedCostsModule,
        WebhooksModule,
      ],
      controllers: [HealthController, MeController],
      providers: [{ provide: APP_FILTER, useClass: ProblemFilter }],
    };
  }
}
