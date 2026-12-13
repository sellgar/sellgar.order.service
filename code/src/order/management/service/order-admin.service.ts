import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';

import { OrderRow } from '../../entity/order-row.entity';
import { OrderCommandRepository } from '../../repository/order-command.repository';
import { AdminOrderDto } from '../controller/dto/admin-order.dto';
import { OrderOperationItemEntity } from '../entity/order-operation-item.entity';
import { OrderOperationRow } from '../entity/order-operation-row.entity';
import { OrderAdminQueryRepository } from '../repository/order-admin-query.repository';
import { OrderOperationRepository } from '../repository/order-operation.repository';
import { OrderOperationPlanner } from './order-operation-planner';

@Injectable()
export class OrderAdminService {
  constructor(
    private readonly commands: OrderCommandRepository,
    private readonly queries: OrderAdminQueryRepository,
    private readonly planner: OrderOperationPlanner,
    private readonly operations: OrderOperationRepository,
  ) {}

  async execute(kind: OrderOperationRow['kind'], input: AdminOrderDto, items: OrderOperationItemEntity[] = []) {
    const result = await this.commands.execute(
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
        await this.operations.schedule(manager, row, plan, {
          commandId: input.commandId,
          kind,
          actorUuid: input.actorUuid,
          actorType: 'staff',
          reason: input.reason,
        });
        return this.queries.operationResult(row.uuid, manager);
      },
    );
    return this.queries.withIdentity(result);
  }
}
