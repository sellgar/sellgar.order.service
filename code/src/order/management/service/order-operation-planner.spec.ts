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
    payment_due_at: new Date(Date.now() + 86400000),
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
  it('never allows replacement/addition or increased paid quantities', () => {
    const order = fixture(OrderStatus.PAID);
    expect(() => planner.plan(order, 'reduce', [{ recordUuid: randomUUID(), quantity: 1 }])).toThrow(
      'Invalid',
    );
    expect(() =>
      planner.plan(order, 'reduce', [{ recordUuid: order.item_state[0].recordUuid, quantity: 4 }]),
    ).toThrow('only decrease');
  });
  it('adjusts unpaid quantities in both directions without reducing cumulative cancellations', () => {
    const order = fixture(),
      original = structuredClone(order.snapshot),
      recordUuid = order.item_state[0].recordUuid;
    const reduced = planner.plan(order, 'adjust', [{ recordUuid, quantity: 1 }]);
    expect(reduced).toMatchObject({ total: '10.10', amount: '0.00' });
    order.item_state = reduced.nextItems;
    order.current_total = reduced.total;
    const increased = planner.plan(order, 'adjust', [{ recordUuid, quantity: 4 }]);
    expect(increased).toMatchObject({ total: '40.40', amount: '0.00', status: OrderStatus.READY });
    expect(increased.nextItems[0]).toMatchObject({ quantity: 4, cancelledQuantity: 2 });
    expect(order.snapshot).toEqual(original);
  });
  it('requires full targets and a real change, and cancels when all targets are zero', () => {
    const order = fixture(),
      recordUuid = order.item_state[0].recordUuid;
    expect(() => planner.plan(order, 'adjust', [])).toThrow('every order line');
    expect(() => planner.plan(order, 'adjust', [{ recordUuid, quantity: 3 }])).toThrow('No order');
    expect(() => planner.plan(order, 'adjust', [{ recordUuid: randomUUID(), quantity: 4 }])).toThrow(
      'Invalid',
    );
    expect(planner.plan(order, 'adjust', [{ recordUuid, quantity: 0 }])).toMatchObject({
      status: OrderStatus.CANCELLED,
      total: '0.00',
      amount: '0.00',
    });
  });
  it('rejects adjustment after payment or expiry and retains reduce only for paid orders', () => {
    expect(() => planner.plan(fixture(OrderStatus.PAID), 'adjust', [])).toThrow('not available');
    expect(() => planner.plan(fixture(), 'reduce', [])).toThrow('not available');
    const order = fixture();
    order.payment_due_at = new Date(Date.now() - 1);
    expect(() => planner.plan(order, 'adjust', [])).toThrow('deadline');
    order.payment_due_at = null;
    expect(() => planner.plan(order, 'adjust', [])).toThrow('deadline');
    order.payment_due_at = new Date(Date.now() + 10000);
    order.paid_amount = '1.00';
    expect(() => planner.plan(order, 'adjust', [])).toThrow('unpaid');
  });
  it('rejects cumulative integer and database money overflows before scheduling a stock effect', () => {
    const order = fixture(),
      recordUuid = order.item_state[0].recordUuid;
    order.item_state[0].cancelledQuantity = 2147483644;
    expect(() => planner.plan(order, 'adjust', [{ recordUuid, quantity: 4 }])).toThrow('Cumulative');
    order.item_state[0].cancelledQuantity = 0;
    order.snapshot.items[0].unitPrice.value = '999999999999.99';
    expect(() => planner.plan(order, 'adjust', [{ recordUuid, quantity: 2 }])).toThrow('total exceeds');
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
    expect(() => planner.plan(fixture(OrderStatus.PROCESSING), 'adjust')).toThrow('processing');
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
  it('moves from completed through partial to full return using fulfilled quantities', () => {
    const order = fixture(OrderStatus.COMPLETED);
    order.paid_amount = '30.30';
    order.item_state[0].fulfilledQuantity = 3;
    const recordUuid = order.item_state[0].recordUuid;
    const partial = planner.plan(order, 'return', [{ recordUuid, quantity: 1 }]);
    expect(partial.status).toBe('partially_returned');
    expect(partial.total).toBe('20.20');
    expect(partial.nextItems[0].restockedQuantity).toBe(0);
    order.status = partial.status;
    order.item_state = partial.nextItems;
    order.current_total = partial.total;
    order.refunded_amount = '10.10';
    const full = planner.plan(order, 'return', [{ recordUuid, quantity: 2 }]);
    expect(full.status).toBe('returned');
    expect(full.total).toBe('0.00');
    expect(full.amount).toBe('20.20');
  });

  it('does not use the money total or originally cancelled units to classify returns', () => {
    const order = fixture(OrderStatus.COMPLETED);
    order.current_total = '0.00';
    order.snapshot.items[0].unitPrice.value = '0.00';
    order.item_state[0].fulfilledQuantity = 2;
    order.item_state[0].quantity = 2;
    order.item_state[0].cancelledQuantity = 1;
    const recordUuid = order.item_state[0].recordUuid;
    expect(planner.plan(order, 'return', [{ recordUuid, quantity: 1 }]).status).toBe('partially_returned');
    expect(planner.plan(order, 'return', [{ recordUuid, quantity: 2 }]).status).toBe('returned');
  });

  it.each(['partially_returned', 'returned'])('allows restock and refund without changing %s', (status) => {
    const order = fixture(status as OrderStatus);
    order.paid_amount = '30.30';
    order.item_state[0].fulfilledQuantity = 3;
    order.item_state[0].returnedQuantity = status === 'returned' ? 3 : 1;
    order.current_total = status === 'returned' ? '0.00' : '20.20';
    const recordUuid = order.item_state[0].recordUuid;
    expect(planner.plan(order, 'restock', [{ recordUuid, quantity: 1 }]).status).toBe(status);
    expect(planner.plan(order, 'refund').status).toBe(status);
    for (const kind of ['adjust', 'reduce', 'cancel', 'fulfill'] as const) {
      expect(() => planner.plan(order, kind)).toThrow('not available');
    }
    if (status === 'returned')
      expect(() => planner.plan(order, 'return', [{ recordUuid, quantity: 1 }])).toThrow();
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
    expect(() => planner.plan(order, 'return', [])).toThrow('required');
    expect(() => planner.plan(order, 'restock', [])).toThrow('required');
  });
});
