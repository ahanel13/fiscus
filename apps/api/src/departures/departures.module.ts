// SPDX-License-Identifier: AGPL-3.0-or-later
import { Module } from '@nestjs/common';
import { BudgetsModule } from '../budgets/budgets.module.js';
import { GoalsModule } from '../goals/goals.module.js';
import { HouseholdsModule } from '../households/households.module.js';
import { DepartureProtectionController } from './departure-protection.controller.js';
import { DepartureProtectionService } from './departure-protection.service.js';
import { DepartureStatements } from './departure-statement.js';
import { HistoryCopiesController } from './history-copies.controller.js';
import { HistoryCopiesService } from './history-copies.service.js';
import { MoveOutController } from './move-out.controller.js';
import { MoveOutService } from './move-out.service.js';

// Leaving a household (ADR 0012 §Departures): moving out with what's yours (#253, D37), and the
// read-only copy of what you could see (#257, D38), built as you, from the screens you saw.
@Module({
  imports: [HouseholdsModule, BudgetsModule, GoalsModule],
  controllers: [MoveOutController, HistoryCopiesController, DepartureProtectionController],
  providers: [
    MoveOutService,
    DepartureStatements,
    HistoryCopiesService,
    DepartureProtectionService,
  ],
})
export class DeparturesModule {}
