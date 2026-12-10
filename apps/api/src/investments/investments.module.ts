// SPDX-License-Identifier: AGPL-3.0-or-later
import { Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module.js';
import { HouseholdsModule } from '../households/households.module.js';
import { InvestmentsController } from './investments.controller.js';
import { InvestmentsService } from './investments.service.js';
import { SymbolSearchService } from './symbol-search.service.js';

// Investments (M6, #87, #142, investments walkthrough).
@Module({
  imports: [HouseholdsModule, AccountsModule],
  controllers: [InvestmentsController],
  providers: [InvestmentsService, SymbolSearchService],
  exports: [InvestmentsService, SymbolSearchService],
})
export class InvestmentsModule {}
