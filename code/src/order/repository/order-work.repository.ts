import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { queryRows } from '../../common/query-rows';
import { OrderEventsRepository } from '../../integration/outbox/order-events.repository';
import { OrderRow } from '../entity/order-row.entity';
import { OrderEvent } from '../enum/order-event.enum';
import { OrderStatus } from '../enum/order-status.enum';
import { OrderStep } from '../enum/order-step.enum';
import { OrderStateMachine } from '../service/order-state-machine';

@Injectable()
export class OrderWorkRepository {
  constructor(
    @InjectDataSource() private readonly source: DataSource,
    private readonly states: OrderStateMachine,
    private readonly events: OrderEventsRepository,
  ) {}

  claim(): Promise<OrderRow | null> {
    return this.claimNext();
  }

  claimConfirmation(orderUuid: string): Promise<OrderRow | null> {
    return this.claimNext(orderUuid);
  }

  private claimNext(orderUuid?: string): Promise<OrderRow | null> {
    return this.source.transaction(async (manager) => {
      const [row]: OrderRow[] = await manager.query(
        `SELECT * FROM orders WHERE step IS NOT NULL AND next_attempt_at<=now()
        AND ($1::uuid IS NULL OR (uuid=$1 AND status IN ('confirming','rejecting')))
        AND (lease_until IS NULL OR lease_until<=now()) ORDER BY next_attempt_at,uuid FOR UPDATE SKIP LOCKED LIMIT 1`,
        [orderUuid ?? null],
      );
      if (!row) return null;
      const [claimed] = queryRows<OrderRow>(
        await manager.query(
          `UPDATE orders SET lease_uuid=$2,lease_until=now()+interval '60 seconds' WHERE uuid=$1 RETURNING *`,
          [row.uuid, randomUUID()],
        ),
      );
      return claimed;
    });
  }

  apply(
    claim: OrderRow,
    event: OrderEvent | null,
    step: OrderStep | null,
    failureCode?: string,
  ): Promise<void> {
    return this.source.transaction(async (manager) => {
      const [current]: OrderRow[] = await manager.query(
        'SELECT * FROM orders WHERE uuid=$1 AND lease_uuid=$2 FOR UPDATE',
        [claim.uuid, claim.lease_uuid],
      );
      if (!current) return;
      const status = event === null ? current.status : this.states.transition(current.status, event);
      const [row] = queryRows<OrderRow>(
        await manager.query(
          `UPDATE orders SET status=$2,step=$3,failure_code=COALESCE($4,failure_code),version=version+1,
        payment_due_at=CASE WHEN $2='ready' THEN now()+interval '24 hours' ELSE payment_due_at END,
        lease_uuid=NULL,lease_until=NULL,next_attempt_at=now(),updated_at=now() WHERE uuid=$1 RETURNING *`,
          [current.uuid, status, step, failureCode ?? null],
        ),
      );
      await this.events.changed(manager, row);
      if (event === OrderEvent.RESERVED) await this.events.checkoutCompleted(manager, row);
    });
  }

  async retry(claim: OrderRow): Promise<void> {
    await this.source.query(
      `UPDATE orders SET lease_uuid=NULL,lease_until=NULL,next_attempt_at=now()+interval '5 seconds'
      WHERE uuid=$1 AND lease_uuid=$2`,
      [claim.uuid, claim.lease_uuid],
    );
  }

  expireDue(): Promise<void> {
    return this.source.transaction(async (manager) => {
      const [current]: OrderRow[] =
        await manager.query(`SELECT * FROM orders WHERE status='ready' AND management_busy=false AND payment_due_at<=now()
        ORDER BY payment_due_at,uuid FOR UPDATE SKIP LOCKED LIMIT 1`);
      if (!current) return;
      const status = this.states.transition(current.status, OrderEvent.EXPIRE, true);
      const [row] = queryRows<OrderRow>(
        await manager.query(
          `UPDATE orders SET status=$2,step=$3,version=version+1,
        next_attempt_at=now(),updated_at=now() WHERE uuid=$1 RETURNING *`,
          [current.uuid, status, OrderStep.RELEASE_STOCK],
        ),
      );
      await this.events.changed(manager, row);
    });
  }
}
