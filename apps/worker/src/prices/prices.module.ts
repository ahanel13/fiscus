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
import { PriceRefresh } from './price-refresh.js';

/** Starts the daily price refresh with the app, and stops it before it shuts down. */
@Injectable()
export class PriceRefreshLifecycle implements OnApplicationBootstrap, BeforeApplicationShutdown {
  constructor(@Inject(PriceRefresh) private readonly refresh: PriceRefresh) {}

  onApplicationBootstrap(): void {
    this.refresh.start();
  }

  beforeApplicationShutdown(): Promise<void> {
    return this.refresh.stop();
  }
}

/** Daily prices (#143): the worker's side. */
@Module({})
export class PricesModule {
  static forRoot(config: { db: Database; crypto: FieldCrypto }): DynamicModule {
    return {
      module: PricesModule,
      providers: [
        { provide: PriceRefresh, useFactory: () => new PriceRefresh(config.db, config.crypto) },
        PriceRefreshLifecycle,
      ],
      exports: [PriceRefresh],
    };
  }
}
