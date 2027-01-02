import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { EventContractError, EventEnvelope, InboxHandler, InboxHandlerRegistry } from '@sellgar/outbox';
import { EntityManager } from 'typeorm';
import { IdentityProjectionRepository } from './identity-projection.repository';

@Injectable()
export class IdentityProjectionHandler implements InboxHandler, OnModuleInit {
  constructor(
    private readonly registry: InboxHandlerRegistry,
    private readonly projections: IdentityProjectionRepository,
  ) {}
  onModuleInit(): void {
    this.registry.register('identity.staff.updated.v1', this);
    this.registry.register('identity.customer.updated.v1', this);
  }
  async validate(event: EventEnvelope): Promise<void> {
    try {
      await this.projections.validate(event);
    } catch (error) {
      if (error instanceof BadRequestException) throw new EventContractError(error.message);
      throw error;
    }
  }
  apply(manager: EntityManager, event: EventEnvelope): Promise<void> {
    return this.projections.apply(manager, event);
  }
}
