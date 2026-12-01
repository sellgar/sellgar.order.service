import { ConflictException, Injectable } from '@nestjs/common';

import { moneyMinor, moneyString } from '../../../common/money';
import { OrderRow } from '../../entity/order-row.entity';
import { OrderStatus } from '../../enum/order-status.enum';
import { OrderOperationItemEntity } from '../entity/order-operation-item.entity';
import { OrderOperationPlan } from '../entity/order-operation-plan.entity';
import { OrderOperationRow } from '../entity/order-operation-row.entity';
import { OrderManagementStateMachine } from './order-management-state-machine';
import { orderManagementView } from './order-management-view';

@Injectable()
export class OrderOperationPlanner {
  constructor(private readonly states: OrderManagementStateMachine) {}

  plan(
    row: OrderRow,
    kind: OrderOperationRow['kind'],
    input: OrderOperationItemEntity[] = [],
    actorType: OrderOperationRow['actor_type'] = 'staff',
  ): OrderOperationPlan {
    this.states.assert(row, kind, actorType);
    const next = structuredClone(row.item_state);
    if (new Set(input.map((item) => item.recordUuid)).size !== input.length)
      throw new ConflictException('Duplicate order item');
    for (const item of input) {
      if (
        !next.some((line) => line.recordUuid === item.recordUuid) ||
        !Number.isInteger(item.quantity) ||
        item.quantity < 0 ||
        item.quantity > 2147483647
      )
        throw new ConflictException('Invalid order item');
    }
    let items: OrderOperationItemEntity[] = [];
    let status = row.status;
    if (kind === 'adjust') {
      if (input.length !== next.length) throw new ConflictException('Adjustment must cover every order line');
      if (
        input.every(
          (item) => next.find((line) => line.recordUuid === item.recordUuid)!.quantity === item.quantity,
        )
      )
        throw new ConflictException('No order quantities were changed');
      for (const item of input) {
        const line = next.find((entry) => entry.recordUuid === item.recordUuid)!;
        line.cancelledQuantity += Math.max(0, line.quantity - item.quantity);
        line.quantity = item.quantity;
      }
      items = input;
      if (!next.some((item) => item.quantity > 0)) status = OrderStatus.CANCELLED;
    } else if (kind === 'cancel') {
      items = next
        .filter((item) => item.quantity > 0)
        .map((item) => ({ recordUuid: item.recordUuid, quantity: item.quantity }));
      for (const item of next) {
        item.cancelledQuantity += item.quantity;
        item.quantity = 0;
      }
      status = OrderStatus.CANCELLED;
    } else if (kind === 'reduce' || kind === 'fulfill') {
      const remaining = next.filter((item) => item.quantity > 0);
      if (
        kind === 'fulfill' &&
        (input.length !== remaining.length ||
          remaining.some((line) => !input.some((item) => item.recordUuid === line.recordUuid)))
      )
        throw new ConflictException('Fulfillment must cover every remaining line');
      for (const item of input) {
        const line = next.find((entry) => entry.recordUuid === item.recordUuid)!;
        if (item.quantity > line.quantity) throw new ConflictException('Order quantities can only decrease');
        const reduction = line.quantity - item.quantity;
        if (reduction > 0) items.push({ recordUuid: item.recordUuid, quantity: reduction });
        line.cancelledQuantity += reduction;
        line.quantity = item.quantity;
        if (kind === 'fulfill') line.fulfilledQuantity = item.quantity;
      }
      if (!next.some((item) => item.quantity > 0)) status = OrderStatus.CANCELLED;
      else if (kind === 'fulfill') status = OrderStatus.COMPLETED;
      if (kind === 'reduce' && items.length === 0)
        throw new ConflictException('No order quantities were reduced');
      if (kind === 'fulfill') items = input;
    } else if (kind === 'return' || kind === 'restock') {
      if (input.length === 0) throw new ConflictException('Return quantities are required');
      for (const item of input) {
        const line = next.find((entry) => entry.recordUuid === item.recordUuid)!;
        const available =
          kind === 'return'
            ? line.fulfilledQuantity - line.returnedQuantity
            : line.returnedQuantity - line.restockedQuantity;
        if (item.quantity < 1 || item.quantity > available)
          throw new ConflictException('Quantity exceeds the available return quantity');
        if (kind === 'return') line.returnedQuantity += item.quantity;
        else line.restockedQuantity += item.quantity;
      }
      items = input;
      if (kind === 'return') status = this.states.afterReturn(next);
    }
    if (next.some((item) => item.quantity + item.cancelledQuantity > 2147483647))
      throw new ConflictException('Cumulative reserved quantity exceeds the supported limit');
    const total = next.reduce(
      (sum, item) =>
        sum +
        moneyMinor(
          row.snapshot.items.find((entry) => entry.recordUuid === item.recordUuid)!.unitPrice.value,
        ) *
          BigInt(item.quantity - item.returnedQuantity),
      0n,
    );
    if (total > 99999999999999n) throw new ConflictException('Order total exceeds the supported amount');
    const amount =
      kind === 'refund'
        ? orderManagementView(row).refundDueAmount
        : moneyMinor(row.paid_amount) > 0n
          ? moneyString(moneyMinor(row.current_total) - total)
          : '0.00';
    if (kind === 'refund' && moneyMinor(amount) === 0n)
      throw new ConflictException('There is no outstanding refund');
    return { items, nextItems: next, total: moneyString(total), amount, status };
  }
}
