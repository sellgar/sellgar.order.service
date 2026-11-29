import { randomUUID } from 'node:crypto';

import { OrderRow } from '../../entity/order-row.entity';
import { OrderStatus } from '../../enum/order-status.enum';
import { OrderManagementStateMachine } from './order-management-state-machine';
import { OrderOperationPlanner } from './order-operation-planner';

const planner = new OrderOperationPlanner(new OrderManagementStateMachine());
function fixture(status = OrderStatus.READY): OrderRow {
  const recordUuid = randomUUID();
  return {
    status,
    step: null,
    management_busy: false,
    current_total: '30.30',
    paid_amount: status === OrderStatus.PAID ? '30.30' : '0.00',
    refunded_amount: '0.00',
    refund_pending_amount: '0.00',
    snapshot: { itemsTotal: '30.30', items: [{ recordUuid, quantity: 3, unitPrice: { value: '10.10' } }] },
    item_state: [
      {
        recordUuid,
        quantity: 3,
        cancelledQuantity: 0,
        fulfilledQuantity: 0,
        returnedQuantity: 0,
        restockedQuantity: 0,
      },
    ],
  } as OrderRow;
}

describe('Order management business rules', () => {
  it('preserves the original agreement and computes exact reduced amounts', () => {
    const order = fixture(OrderStatus.PAID),
      before = structuredClone(order);
    const result = planner.plan(order, 'reduce', [
      { recordUuid: order.item_state[0].recordUuid, quantity: 2 },
    ]);
    expect(result).toMatchObject({
      total: '20.20',
      amount: '10.10',
      nextItems: [{ quantity: 2, cancelledQuantity: 1 }],
    });
    expect(order).toEqual(before);
  });
  it('never allows replacement/addition or increased quantities', () => {
    const order = fixture();
    expect(() => planner.plan(order, 'reduce', [{ recordUuid: randomUUID(), quantity: 1 }])).toThrow(
      'Invalid',
    );
    expect(() =>
      planner.plan(order, 'reduce', [{ recordUuid: order.item_state[0].recordUuid, quantity: 4 }]),
    ).toThrow('only decrease');
  });
  it('requires the complete final acceptance and does not consume units merely on payment', () => {
    const order = fixture(OrderStatus.PAID);
    expect(() => planner.plan(order, 'fulfill', [])).toThrow('every remaining');
    const result = planner.plan(order, 'fulfill', [
      { recordUuid: order.item_state[0].recordUuid, quantity: 2 },
    ]);
    expect(result.status).toBe(OrderStatus.COMPLETED);
    expect(result.nextItems[0]).toMatchObject({ fulfilledQuantity: 2, cancelledQuantity: 1 });
  });
  it('refuses management during processing and overlapping operations', () => {
    expect(() => planner.plan(fixture(OrderStatus.PROCESSING), 'cancel')).toThrow('processing');
    const order = fixture();
    order.management_busy = true;
    expect(() => planner.plan(order, 'cancel')).toThrow('processing');
  });
  it('allows the customer to cancel only an unpaid ready order while staff may cancel a paid order', () => {
    expect(planner.plan(fixture(), 'cancel', [], 'customer').status).toBe(OrderStatus.CANCELLED);
    const paid = fixture(OrderStatus.PAID);
    expect(() => planner.plan(paid, 'cancel', [], 'customer')).toThrow('unpaid ready');
    expect(planner.plan(paid, 'cancel').amount).toBe('30.30');
    const readyWithPayment = fixture();
    readyWithPayment.paid_amount = '10.10';
    expect(() => planner.plan(readyWithPayment, 'cancel', [], 'customer')).toThrow('unpaid ready');
    expect(() => planner.plan(fixture(), 'reduce', [], 'customer')).toThrow('unpaid ready');
  });
  it('requires approved returned units before physical receipt and prevents excess', () => {
    const order = fixture(OrderStatus.COMPLETED);
    order.item_state[0].fulfilledQuantity = 3;
    expect(() =>
      planner.plan(order, 'restock', [{ recordUuid: order.item_state[0].recordUuid, quantity: 1 }]),
    ).toThrow('exceeds');
    const result = planner.plan(order, 'return', [
      { recordUuid: order.item_state[0].recordUuid, quantity: 1 },
    ]);
    expect(result.nextItems[0]).toMatchObject({ returnedQuantity: 1, restockedQuantity: 0 });
  });
});
