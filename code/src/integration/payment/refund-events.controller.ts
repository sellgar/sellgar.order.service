import { ConflictException, Controller, HttpException, Logger } from '@nestjs/common';
import { Ctx, EventPattern, Payload, RmqContext } from '@nestjs/microservices';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { RefundEventEntity } from './refund-event.entity';
import { RefundResultService } from './refund-result.service';

@Controller()
export class RefundEventsController {
  private readonly logger = new Logger(RefundEventsController.name);
  constructor(private readonly results: RefundResultService) {}

  @EventPattern(['payment.refund.succeeded', 'payment.refund.failed'])
  async apply(@Payload() input: unknown, @Ctx() context: RmqContext): Promise<void> {
    const channel = context.getChannelRef(),
      message = context.getMessage();
    try {
      const event = plainToInstance(RefundEventEntity, input);
      if (
        !event ||
        (await validate(event, { whitelist: true, forbidUnknownValues: true })).length ||
        event.aggregateUuid !== event.payload.refundUuid ||
        event.eventType !== `payment.refund.${event.payload.status}`
      )
        throw new ConflictException('Invalid refund event');
      await this.results.observe({ ...event.payload, version: event.aggregateVersion });
      channel.ack(message);
    } catch (error) {
      const permanent = error instanceof HttpException && [400, 404, 409].includes(error.getStatus());
      if (permanent) this.logger.error('Rejected refund event; inspect the dead-letter queue');
      channel.nack(message, false, !permanent);
    }
  }
}
