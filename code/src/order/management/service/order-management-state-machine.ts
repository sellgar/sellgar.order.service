import { ConflictException, Injectable } from '@nestjs/common';

import { moneyMinor } from '../../../common/money';
import { OrderRow } from '../../entity/order-row.entity';
import { OrderStatus } from '../../enum/order-status.enum';
import { OrderOperationRow } from '../entity/order-operation-row.entity';

@Injectable()
export class OrderManagementStateMachine {
  assert(
    row: OrderRow,
    kind: OrderOperationRow['kind'],
    actorType: OrderOperationRow['actor_type'] = 'staff',
  ): void {
    if (row.management_busy || row.step !== null || row.status === OrderStatus.PROCESSING)
      throw new ConflictException('An order operation is processing');
    if (
      actorType === 'customer' &&
      (kind !== 'cancel' || row.status !== OrderStatus.READY || moneyMinor(row.paid_amount) !== 0n)
    )
      throw new ConflictException('Only an unpaid ready order can be cancelled by its customer');
    const allowed =
      kind === 'reduce' || kind === 'cancel'
        ? [OrderStatus.READY, OrderStatus.PAID]
        : kind === 'fulfill'
          ? [OrderStatus.PAID]
          : kind === 'return' || kind === 'restock'
            ? [OrderStatus.COMPLETED]
            : [OrderStatus.PAID, OrderStatus.CANCELLED, OrderStatus.COMPLETED];
    if (!allowed.includes(row.status))
      throw new ConflictException('This action is not available for the order state');
    if (row.status === OrderStatus.READY && row.payment_due_at && row.payment_due_at.getTime() <= Date.now())
      throw new ConflictException('The payment deadline has passed');
  }
}
