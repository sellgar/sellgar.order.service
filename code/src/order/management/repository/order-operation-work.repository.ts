import { queryRows } from '../../../common/query-rows';
import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { OrderEventsRepository } from '../../../integration/outbox/order-events.repository';
import { OrderRow } from '../../entity/order-row.entity';
import { OrderOperationRow } from '../entity/order-operation-row.entity';

@Injectable()
export class OrderOperationWorkRepository {
  constructor(
    @InjectDataSource() private readonly source: DataSource,
    private readonly events: OrderEventsRepository,
  ) {}

  claim(): Promise<OrderOperationRow | null> {
    return this.source.transaction(async (manager) => {
      const [operation]: OrderOperationRow[] = await manager.query(`SELECT * FROM order_operation
        WHERE status='processing' AND next_attempt_at<=now() AND (lease_until IS NULL OR lease_until<=now())
        ORDER BY next_attempt_at,uuid FOR UPDATE SKIP LOCKED LIMIT 1`);
      if (!operation) return null;
      const [claimed]: OrderOperationRow[] = queryRows<OrderOperationRow>(
        await manager.query(
          `UPDATE order_operation SET lease_uuid=$2,lease_until=now()+interval '60 seconds'
        WHERE uuid=$1 RETURNING *`,
          [operation.uuid, randomUUID()],
        ),
      );
      return claimed;
    });
  }

  async stockApplied(claim: OrderOperationRow): Promise<void> {
    await this.source.transaction(async (manager) => {
      const [order]: OrderRow[] = await manager.query('SELECT * FROM orders WHERE uuid=$1 FOR UPDATE', [
        claim.order_uuid,
      ]);
      const [operation]: OrderOperationRow[] = await manager.query(
        'SELECT * FROM order_operation WHERE uuid=$1 AND lease_uuid=$2 FOR UPDATE',
        [claim.uuid, claim.lease_uuid],
      );
      if (!operation || operation.status !== 'processing' || operation.step !== 'stock') return;
      const refund = operation.amount !== '0.00';
      await manager.query(
        `UPDATE order_operation SET step=$2,status=$3,lease_uuid=NULL,lease_until=NULL,next_attempt_at=now(),updated_at=now() WHERE uuid=$1`,
        [operation.uuid, refund ? 'refund' : 'done', refund ? 'processing' : 'completed'],
      );
      const [next]: OrderRow[] = queryRows<OrderRow>(
        await manager.query(
          `UPDATE orders SET item_state=$2,current_total=$3,status=$4,
        refund_pending_amount=refund_pending_amount+$5,management_busy=$6,
        payment_due_at=CASE WHEN $7 THEN now()+interval '24 hours' ELSE payment_due_at END,
        version=version+1,updated_at=now() WHERE uuid=$1 RETURNING *`,
          [
            order.uuid,
            JSON.stringify(operation.next_items),
            operation.next_total,
            operation.next_status,
            operation.amount,
            refund,
            operation.kind === 'adjust' && operation.next_status === 'ready',
          ],
        ),
      );
      await this.events.changed(manager, next);
    });
  }

  async retry(claim: OrderOperationRow, step = claim.step): Promise<void> {
    await this.source.query(
      `UPDATE order_operation SET step=$3,lease_uuid=NULL,lease_until=NULL,next_attempt_at=now()+interval '5 seconds'
      WHERE uuid=$1 AND lease_uuid=$2 AND status='processing'`,
      [claim.uuid, claim.lease_uuid, step],
    );
  }

  async stockRejected(claim: OrderOperationRow): Promise<void> {
    await this.source.transaction(async (manager) => {
      await manager.query('SELECT uuid FROM orders WHERE uuid=$1 FOR UPDATE', [claim.order_uuid]);
      const [operation]: OrderOperationRow[] = await manager.query(
        'SELECT * FROM order_operation WHERE uuid=$1 AND lease_uuid=$2 FOR UPDATE',
        [claim.uuid, claim.lease_uuid],
      );
      if (!operation || operation.step !== 'stock' || operation.status !== 'processing') return;
      await manager.query(
        `UPDATE order_operation SET status='failed',step='done',failure_code='stock_rejected',lease_uuid=NULL,lease_until=NULL,updated_at=now() WHERE uuid=$1`,
        [operation.uuid],
      );
      const [next]: OrderRow[] = queryRows<OrderRow>(
        await manager.query(
          'UPDATE orders SET management_busy=false,version=version+1,updated_at=now() WHERE uuid=$1 RETURNING *',
          [claim.order_uuid],
        ),
      );
      await this.events.changed(manager, next);
    });
  }

  async order(uuid: string): Promise<OrderRow> {
    const [row]: OrderRow[] = await this.source.query('SELECT * FROM orders WHERE uuid=$1', [uuid]);
    return row;
  }
}
