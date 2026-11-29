import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';

import { queryRows } from '../../../common/query-rows';
import { OrderEventsRepository } from '../../../integration/outbox/order-events.repository';
import { OrderRow } from '../../entity/order-row.entity';
import { OrderOperationPlan } from '../entity/order-operation-plan.entity';
import { OrderOperationRequest } from '../entity/order-operation-request.entity';

@Injectable()
export class OrderOperationRepository {
  constructor(private readonly events: OrderEventsRepository) {}

  async schedule(
    manager: EntityManager,
    row: OrderRow,
    plan: OrderOperationPlan,
    input: OrderOperationRequest,
  ): Promise<OrderRow> {
    await manager.query(
      `INSERT INTO order_operation(uuid,order_uuid,kind,actor_uuid,actor_type,reason,amount,items,next_items,next_total,next_status,step,stock_command_uuid,refund_uuid)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'stock',$12,$13)`,
      [
        input.commandId,
        row.uuid,
        input.kind,
        input.actorUuid,
        input.actorType,
        input.reason,
        plan.amount,
        JSON.stringify(plan.items),
        JSON.stringify(plan.nextItems),
        plan.total,
        plan.status,
        randomUUID(),
        randomUUID(),
      ],
    );
    const [next] = queryRows<OrderRow>(
      await manager.query(
        'UPDATE orders SET management_busy=true,version=version+1,updated_at=now() WHERE uuid=$1 RETURNING *',
        [row.uuid],
      ),
    );
    await this.events.changed(manager, next);
    return next;
  }
}
