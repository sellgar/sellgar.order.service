import { BadGatewayException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { DataSource, EntityManager } from 'typeorm';

import { queryRows } from '../../common/query-rows';
import { OrderRow } from '../../order/entity/order-row.entity';
import { OrderEvent } from '../../order/enum/order-event.enum';
import { OrderStateMachine } from '../../order/service/order-state-machine';
import { OrderEventsRepository } from '../outbox/order-events.repository';
import { PaymentFactEntity } from './payment-fact.entity';

@Injectable()
export class PaymentResultService {
  constructor(
    @InjectDataSource() private readonly source: DataSource,
    private readonly states: OrderStateMachine,
    private readonly events: OrderEventsRepository,
  ) {}

  async response(input: unknown): Promise<void> {
    if (!input || typeof input !== 'object') throw new BadGatewayException('Invalid payment response');
    const result = input as Record<string, unknown>;
    return this.observe({ ...result, paymentUuid: result.uuid });
  }

  async observe(input: unknown): Promise<void> {
    const fact = await this.fact(input);
    await this.source.transaction((manager) => this.applyFact(manager, fact));
  }

  async apply(manager: EntityManager, input: unknown): Promise<void> {
    await this.applyFact(manager, await this.fact(input));
  }

  private async fact(input: unknown): Promise<PaymentFactEntity> {
    const fact = plainToInstance(PaymentFactEntity, input);
    if (!fact || (await validate(fact, { whitelist: true, forbidUnknownValues: true })).length)
      throw new BadGatewayException('Invalid payment result');
    return fact;
  }

  private async applyFact(manager: EntityManager, fact: PaymentFactEntity): Promise<void> {
    const [row]: OrderRow[] = await manager.query('SELECT * FROM orders WHERE uuid=$1 FOR UPDATE', [
      fact.orderUuid,
    ]);
    if (!row) throw new NotFoundException('Current order payment not found');
    if (row.payment_uuid !== fact.paymentUuid) return;
    if (BigInt(fact.version) <= BigInt(row.payment_source_version)) return;
    if (
      fact.amount !== (row.payment_amount ?? row.snapshot.itemsTotal) ||
      fact.currencyCode !== row.snapshot.currencyCode
    )
      throw new ConflictException('Payment does not match the agreement');
    const status =
      fact.status === 'processing'
        ? row.status
        : this.states.transition(
            row.status,
            fact.status === 'succeeded' ? OrderEvent.PAYMENT_SUCCEEDED : OrderEvent.PAYMENT_FAILED,
          );
    const [next] = queryRows<OrderRow>(
      await manager.query(
        `UPDATE orders SET status=$2,step=NULL,payment_source_version=$3,
      payment_provider=$4,paid_amount=CASE WHEN $2='paid' THEN payment_amount ELSE paid_amount END,lease_uuid=NULL,lease_until=NULL,version=version+1,updated_at=now() WHERE uuid=$1 RETURNING *`,
        [row.uuid, status, fact.version, fact.provider],
      ),
    );
    await this.events.changed(manager, next);
  }
}
