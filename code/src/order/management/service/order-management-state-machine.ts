import { ConflictException, Injectable } from '@nestjs/common';

import { moneyMinor } from '../../../common/money';
import { OrderRow } from '../../entity/order-row.entity';
import { OrderStatus } from '../../enum/order-status.enum';
import { OrderItemStateEntity } from '../entity/order-item-state.entity';
import { OrderOperationRow } from '../entity/order-operation-row.entity';

const ALLOWED_STATES: Record<OrderOperationRow['kind'], readonly OrderStatus[]> = {
  adjust: [OrderStatus.READY],
  reduce: [OrderStatus.PAID],
  cancel: [OrderStatus.READY, OrderStatus.PAID],
  fulfill: [OrderStatus.PAID],
  return: [OrderStatus.COMPLETED, OrderStatus.PARTIALLY_RETURNED],
  restock: [OrderStatus.COMPLETED, OrderStatus.PARTIALLY_RETURNED, OrderStatus.RETURNED],
  refund: [
    OrderStatus.PAID,
    OrderStatus.CANCELLED,
    OrderStatus.COMPLETED,
    OrderStatus.PARTIALLY_RETURNED,
    OrderStatus.RETURNED,
  ],
};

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
    if (!ALLOWED_STATES[kind].includes(row.status))
      throw new ConflictException('This action is not available for the order state');
    if (kind === 'adjust' && moneyMinor(row.paid_amount) !== 0n)
      throw new ConflictException('Only an unpaid order can be adjusted');
    if (kind === 'adjust' && row.payment_due_at === null)
      throw new ConflictException('The order payment deadline is missing');
    if (row.status === OrderStatus.READY && row.payment_due_at && row.payment_due_at.getTime() <= Date.now())
      throw new ConflictException('The payment deadline has passed');
  }

  afterReturn(items: readonly OrderItemStateEntity[]): OrderStatus {
    return items.every((item) => item.returnedQuantity === item.fulfilledQuantity)
      ? OrderStatus.RETURNED
      : OrderStatus.PARTIALLY_RETURNED;
  }
}
