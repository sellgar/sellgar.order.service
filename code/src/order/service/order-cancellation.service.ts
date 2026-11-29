import { ConflictException, Injectable } from '@nestjs/common';

import { CancelOrderDto } from '../controller/dto/cancel-order.dto';
import { OrderOperationRepository } from '../management/repository/order-operation.repository';
import { OrderOperationPlanner } from '../management/service/order-operation-planner';
import { OrderCommandRepository } from '../repository/order-command.repository';
import { OrderQueryRepository } from '../repository/order-query.repository';

@Injectable()
export class OrderCancellationService {
  constructor(
    private readonly commands: OrderCommandRepository,
    private readonly queries: OrderQueryRepository,
    private readonly planner: OrderOperationPlanner,
    private readonly operations: OrderOperationRepository,
  ) {}

  cancel(input: CancelOrderDto) {
    return this.commands.execute('order.cancel', input.commandId, input, async (manager) => {
      const row = await this.queries.scoped(manager, input, true);
      if (row.version !== input.expectedVersion)
        throw new ConflictException('Order version conflict; refresh the order');
      const plan = this.planner.plan(row, 'cancel', [], 'customer');
      const next = await this.operations.schedule(manager, row, plan, {
        commandId: input.commandId,
        kind: 'cancel',
        actorUuid: input.ownerUuid,
        actorType: 'customer',
        reason: 'Отменено покупателем',
      });
      return this.queries.view(next);
    });
  }
}
