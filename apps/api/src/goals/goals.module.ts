// SPDX-License-Identifier: AGPL-3.0-or-later
import { Module } from '@nestjs/common';
import { HouseholdsModule } from '../households/households.module.js';
import { GoalsController } from './goals.controller.js';
import { GoalsService } from './goals.service.js';

@Module({
  imports: [HouseholdsModule],
  controllers: [GoalsController],
  exports: [GoalsService],
  providers: [GoalsService],
})
export class GoalsModule {}
