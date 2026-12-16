// SPDX-License-Identifier: AGPL-3.0-or-later
import { Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module.js';
import { HouseholdsModule } from '../households/households.module.js';
import { EquityController } from './equity.controller.js';
import { EquityService } from './equity.service.js';
import { InvestmentsController } from './investments.controller.js';
import { InvestmentsService } from './investments.service.js';
import { SymbolSearchService } from './symbol-search.service.js';

// Investments (M6, #87, #142, investments walkthrough), and equity compensation (#149).
@Module({
  imports: [HouseholdsModule, AccountsModule],
  controllers: [InvestmentsController, EquityController],
  providers: [InvestmentsService, SymbolSearchService, EquityService],
  exports: [InvestmentsService, SymbolSearchService, EquityService],
})
export class InvestmentsModule {}
