import { Injectable, OnModuleInit } from '@nestjs/common';
import { EventContractError, EventEnvelope, InboxHandler, InboxHandlerRegistry } from '@sellgar/outbox';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { EntityManager } from 'typeorm';
import { RefundFactEntity } from './refund-fact.entity';
import { RefundResultService } from './refund-result.service';

@Injectable()
export class RefundEventsHandler implements InboxHandler, OnModuleInit {
  constructor(
    private readonly registry: InboxHandlerRegistry,
    private readonly results: RefundResultService,
  ) {}
  onModuleInit(): void {
    this.registry.register('payment.refund.succeeded', this);
    this.registry.register('payment.refund.failed', this);
  }
  async validate(event: EventEnvelope): Promise<void> {
    const fact = plainToInstance(RefundFactEntity, event.payload);
    if (
      event.producer !== 'payment_srv' ||
      event.schemaVersion !== 1 ||
      (await validate(fact, { whitelist: true, forbidUnknownValues: true })).length ||
      event.eventType !== `payment.refund.${fact.status}`
    )
      throw new EventContractError('Invalid refund event');
  }
  apply(manager: EntityManager, event: EventEnvelope): Promise<void> {
    return this.results.apply(manager, event.payload);
  }
}
