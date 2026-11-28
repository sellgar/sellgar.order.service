import { queryRows } from '../../../common/query-rows';
import { randomUUID } from 'node:crypto';

import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';

import { OrderEventsRepository } from '../../../integration/outbox/order-events.repository';
import { OrderRow } from '../../entity/order-row.entity';
import { OrderCommandRepository } from '../../repository/order-command.repository';
import { AdminOrderDto } from '../controller/dto/admin-order.dto';
import { OrderOperationItemEntity } from '../entity/order-operation-item.entity';
import { OrderOperationRow } from '../entity/order-operation-row.entity';
import { OrderAdminQueryRepository } from '../repository/order-admin-query.repository';
import { OrderOperationPlanner } from './order-operation-planner';

@Injectable()
export class OrderAdminService {
  constructor(
    private readonly commands: OrderCommandRepository,
    private readonly queries: OrderAdminQueryRepository,
    private readonly planner: OrderOperationPlanner,
    private readonly events: OrderEventsRepository,
  ) {}

  execute(kind: OrderOperationRow['kind'], input: AdminOrderDto, items: OrderOperationItemEntity[] = []) {
    return this.commands.execute(
      'order.admin.' + kind,
      input.commandId,
      { ...input, items },
      async (manager) => {
        const [row]: OrderRow[] = await manager.query('SELECT * FROM orders WHERE uuid=$1 FOR UPDATE', [
          input.orderUuid,
        ]);
        if (!row) throw new NotFoundException('Order not found');
        if (row.version !== input.expectedVersion)
          throw new ConflictException('Order version conflict; refresh the order');
        const plan = this.planner.plan(row, kind, items);
        await manager.query(
          `INSERT INTO order_operation(uuid,order_uuid,kind,actor_uuid,reason,amount,items,next_items,next_total,next_status,step,stock_command_uuid,refund_uuid)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'stock',$11,$12)`,
          [
            input.commandId,
            row.uuid,
            kind,
            input.actorUuid,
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
        const [next]: OrderRow[] = queryRows<OrderRow>(
          await manager.query(
            'UPDATE orders SET management_busy=true,version=version+1,updated_at=now() WHERE uuid=$1 RETURNING *',
            [row.uuid],
          ),
        );
        await this.events.changed(manager, next);
        return this.queries.detail(row.uuid, manager);
      },
    );
  }
}
