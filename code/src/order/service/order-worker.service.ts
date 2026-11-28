import { OrderOperationProcessorService } from '../management/service/order-operation-processor.service';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { OrderProcessorService } from './order-processor.service';

@Injectable()
export class OrderWorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OrderWorkerService.name);
  private timer?: ReturnType<typeof setInterval>;
  private pending?: Promise<void>;

  constructor(
    private readonly processor: OrderProcessorService,
    private readonly config: ConfigService,
    private readonly management: OrderOperationProcessorService,
  ) {}

  onModuleInit(): void {
    if (String(this.config.get('ORDER_WORKER_ENABLED', 'true')) !== 'true') return;
    this.timer = setInterval(() => this.tick(), 1000);
    this.tick();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.pending;
  }

  private tick(): void {
    if (this.pending) return;
    this.pending = this.processor
      .runOnce()
      .then(async () => {
        await this.management.runOnce();
      })
      .catch(() => {
        this.logger.warn('Order processing will retry from its saved step');
      })
      .finally(() => {
        this.pending = undefined;
      });
  }
}
