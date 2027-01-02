import { queryRows } from '../../common/query-rows';
import { BadGatewayException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { DataSource, EntityManager } from 'typeorm';

import { OrderRow } from '../../order/entity/order-row.entity';
import { OrderOperationRow } from '../../order/management/entity/order-operation-row.entity';
import { OrderEventsRepository } from '../outbox/order-events.repository';
import { RefundFactEntity } from './refund-fact.entity';

@Injectable()
export class RefundResultService {
  constructor(
    @InjectDataSource() private readonly source: DataSource,
    private readonly events: OrderEventsRepository,
  ) {}

  async response(input: unknown): Promise<void> {
    if (!input || typeof input !== 'object') throw new BadGatewayException('Invalid refund response');
    const result = input as Record<string, unknown>;
    return this.observe({ ...result, refundUuid: result.uuid });
  }

  async observe(input: unknown): Promise<void> {
    const fact = await this.fact(input);
    await this.source.transaction((manager) => this.applyFact(manager, fact));
  }

  async apply(manager: EntityManager, input: unknown): Promise<void> {
    await this.applyFact(manager, await this.fact(input));
  }

  private async fact(input: unknown): Promise<RefundFactEntity> {
    const fact = plainToInstance(RefundFactEntity, input);
    if (!fact || (await validate(fact, { whitelist: true, forbidUnknownValues: true })).length)
      throw new BadGatewayException('Invalid refund result');
    return fact;
  }

  private async applyFact(manager: EntityManager, fact: RefundFactEntity): Promise<void> {
    const [row]: OrderRow[] = await manager.query('SELECT * FROM orders WHERE uuid=$1 FOR UPDATE', [
      fact.orderUuid,
    ]);
    if (!row) throw new NotFoundException('Order not found');
    const [operation]: OrderOperationRow[] = await manager.query(
      'SELECT * FROM order_operation WHERE refund_uuid=$1 AND order_uuid=$2 FOR UPDATE',
      [fact.refundUuid, row.uuid],
    );
    if (!operation) throw new NotFoundException('Refund operation not found');
    if (operation.status !== 'processing' || BigInt(fact.version) <= BigInt(operation.refund_source_version))
      return;
    if (
      !['refund', 'refund_wait'].includes(operation.step) ||
      row.payment_uuid !== fact.paymentUuid ||
      operation.amount !== fact.amount ||
      row.snapshot.currencyCode !== fact.currencyCode
    )
      throw new ConflictException('Refund does not match the order adjustment');
    if (fact.status === 'processing') {
      await manager.query('UPDATE order_operation SET refund_source_version=$2 WHERE uuid=$1', [
        operation.uuid,
        fact.version,
      ]);
      return;
    }
    await manager.query(
      `UPDATE order_operation SET refund_source_version=$2,status=$3,step='done',
      failure_code=$4,lease_uuid=NULL,lease_until=NULL,updated_at=now() WHERE uuid=$1`,
      [
        operation.uuid,
        fact.version,
        fact.status === 'succeeded' ? 'completed' : 'failed',
        fact.status === 'failed' ? 'refund_failed' : null,
      ],
    );
    const [next]: OrderRow[] = queryRows<OrderRow>(
      await manager.query(
        `UPDATE orders SET refund_pending_amount=refund_pending_amount-$2,
      refunded_amount=refunded_amount+$3,management_busy=false,version=version+1,updated_at=now() WHERE uuid=$1 RETURNING *`,
        [row.uuid, fact.amount, fact.status === 'succeeded' ? fact.amount : '0.00'],
      ),
    );
    await this.events.changed(manager, next);
  }
}
