import { Injectable, OnModuleInit } from '@nestjs/common';
import { EventContractError, EventEnvelope, InboxHandler, InboxHandlerRegistry } from '@sellgar/outbox';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { EntityManager } from 'typeorm';
import { PaymentFactEntity } from './payment-fact.entity';
import { PaymentResultService } from './payment-result.service';

@Injectable()
export class PaymentEventsHandler implements InboxHandler, OnModuleInit {
  constructor(
    private readonly registry: InboxHandlerRegistry,
    private readonly results: PaymentResultService,
  ) {}
  onModuleInit(): void {
    this.registry.register('payment.succeeded', this);
    this.registry.register('payment.failed', this);
  }
  async validate(event: EventEnvelope): Promise<void> {
    const fact = plainToInstance(PaymentFactEntity, event.payload);
    if (
      event.producer !== 'payment_srv' ||
      event.schemaVersion !== 1 ||
      (await validate(fact, { whitelist: true, forbidUnknownValues: true })).length ||
      event.eventType !== `payment.${fact.status}`
    )
      throw new EventContractError('Invalid payment event');
  }
  apply(manager: EntityManager, event: EventEnvelope): Promise<void> {
    return this.results.apply(manager, event.payload);
  }
}
