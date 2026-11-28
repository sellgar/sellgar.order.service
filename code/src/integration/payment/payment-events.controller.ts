import { ConflictException, Controller, HttpException, Logger } from '@nestjs/common';
import { Ctx, EventPattern, Payload, RmqContext } from '@nestjs/microservices';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { PaymentEventEntity } from './payment-event.entity';
import { PaymentResultService } from './payment-result.service';

@Controller()
export class PaymentEventsController {
  private readonly logger = new Logger(PaymentEventsController.name);

  constructor(private readonly results: PaymentResultService) {}

  @EventPattern(['payment.succeeded', 'payment.failed'])
  async apply(@Payload() input: unknown, @Ctx() context: RmqContext): Promise<void> {
    const channel = context.getChannelRef(),
      message = context.getMessage();
    try {
      const event = plainToInstance(PaymentEventEntity, input);
      if (
        !event ||
        (await validate(event, { whitelist: true, forbidUnknownValues: true })).length ||
        event.aggregateUuid !== event.payload.paymentUuid ||
        event.eventType !== `payment.${event.payload.status}`
      )
        throw new ConflictException('Invalid payment event');
      await this.results.observe({ ...event.payload, version: event.aggregateVersion });
      channel.ack(message);
    } catch (error) {
      const permanent = error instanceof HttpException && [400, 404, 409].includes(error.getStatus());
      if (permanent) this.logger.error('Rejected payment event; inspect the dead-letter queue');
      channel.nack(message, false, !permanent);
    }
  }
}
