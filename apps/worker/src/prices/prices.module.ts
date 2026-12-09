// SPDX-License-Identifier: AGPL-3.0-or-later
import type { FieldCrypto } from '@fiscus/crypto';
import type { Database } from '@fiscus/db';
import {
  type BeforeApplicationShutdown,
  type DynamicModule,
  Inject,
  Injectable,
  Module,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { HomeValues } from '../valuations/home-values.js';
import { PriceRefresh } from './price-refresh.js';

/** Starts the price refresh and home values with the app, and stops them before it shuts down. */
@Injectable()
export class PriceRefreshLifecycle implements OnApplicationBootstrap, BeforeApplicationShutdown {
  constructor(
    @Inject(PriceRefresh) private readonly refresh: PriceRefresh,
    @Inject(HomeValues) private readonly homes: HomeValues,
  ) {}

  onApplicationBootstrap(): void {
    this.refresh.start();
    this.homes.start();
  }

  async beforeApplicationShutdown(): Promise<void> {
    await Promise.all([this.refresh.stop(), this.homes.stop()]);
  }
}

/** Daily prices (#143) and values set by hand (#152): the worker's side. */
@Module({})
export class PricesModule {
  static forRoot(config: { db: Database; crypto: FieldCrypto }): DynamicModule {
    return {
      module: PricesModule,
      providers: [
        { provide: PriceRefresh, useFactory: () => new PriceRefresh(config.db, config.crypto) },
        { provide: HomeValues, useFactory: () => new HomeValues(config.db, config.crypto) },
        PriceRefreshLifecycle,
      ],
      exports: [PriceRefresh],
    };
  }
}
