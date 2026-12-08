// SPDX-License-Identifier: AGPL-3.0-or-later
import { Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { BudgetsModule } from '../budgets/budgets.module.js';
import { ConnectionsModule } from '../connections/connections.module.js';
import { GoalsModule } from '../goals/goals.module.js';
import { HouseholdsModule } from '../households/households.module.js';
import { InvestmentsModule } from '../investments/investments.module.js';
import { LedgerModule } from '../ledger/ledger.module.js';
import { RecurringModule } from '../recurring/recurring.module.js';
import { RulesModule } from '../rules/rules.module.js';
import { SharedCostsModule } from '../shared-costs/shared-costs.module.js';
import { AccessTokensController } from './access-tokens.controller.js';
import { AccessTokensService } from './access-tokens.service.js';
import { ChangeBatches } from './change-batches.js';
import { McpController } from './mcp.controller.js';
import { McpTools } from './tools.js';

// MCP (#26, #204, #208; assistant walkthrough): access tokens, and the endpoint an MCP client
// connects to, with the tools it may call.
@Module({
  imports: [
    AuthModule,
    HouseholdsModule,
    AccountsModule,
    LedgerModule,
    BudgetsModule,
    GoalsModule,
    RecurringModule,
    RulesModule,
    ConnectionsModule,
    SharedCostsModule,
    InvestmentsModule,
  ],
  controllers: [AccessTokensController, McpController],
  providers: [AccessTokensService, ChangeBatches, McpTools],
})
export class McpModule {}
