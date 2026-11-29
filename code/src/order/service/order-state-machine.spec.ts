import { OrderRow } from '../entity/order-row.entity';
import { OrderEvent } from '../enum/order-event.enum';
import { OrderStatus } from '../enum/order-status.enum';
import { OrderStateMachine } from './order-state-machine';

describe('Order FSM', () => {
  const machine = new OrderStateMachine();

  it('starts payment only when ready, available and within its deadline', () => {
    const row = { status: OrderStatus.READY, step: null, management_busy: false } as OrderRow;
    expect(machine.beginPayment(row, false)).toBe(OrderStatus.PROCESSING);
    expect(() => machine.beginPayment(row, true)).toThrow('deadline');
    expect(() => machine.beginPayment({ ...row, management_busy: true }, false)).toThrow('processing');
    expect(() => machine.beginPayment({ ...row, status: OrderStatus.PAID }, false)).toThrow('not allowed');
  });

  it.each([
    [OrderStatus.DRAFT, OrderEvent.CONFIRM, OrderStatus.CONFIRMING],
    [OrderStatus.CONFIRMING, OrderEvent.RESERVED, OrderStatus.READY],
    [OrderStatus.READY, OrderEvent.PAY, OrderStatus.PROCESSING],
    [OrderStatus.PROCESSING, OrderEvent.PAYMENT_SUCCEEDED, OrderStatus.PAID],
    [OrderStatus.PROCESSING, OrderEvent.PAYMENT_FAILED, OrderStatus.READY],
    [OrderStatus.CONFIRMING, OrderEvent.REJECT, OrderStatus.REJECTING],
    [OrderStatus.REJECTING, OrderEvent.CANCELLED, OrderStatus.REJECTED],
    [OrderStatus.READY, OrderEvent.EXPIRE, OrderStatus.EXPIRING],
    [OrderStatus.EXPIRING, OrderEvent.RELEASED, OrderStatus.EXPIRED],
  ])('%s + %s → %s', (status, event, expected) => {
    expect(machine.transition(status as OrderStatus, event as OrderEvent, true)).toBe(expected);
  });

  it('does not expire a ready order before its deadline', () => {
    expect(() => machine.transition(OrderStatus.READY, OrderEvent.EXPIRE)).toThrow();
  });

  it.each([
    OrderStatus.DRAFT,
    OrderStatus.CONFIRMING,
    OrderStatus.PROCESSING,
    OrderStatus.PAID,
    OrderStatus.REJECTING,
    OrderStatus.REJECTED,
    OrderStatus.EXPIRED,
  ])('does not expire %s orders', (status) => {
    expect(() => machine.transition(status, OrderEvent.EXPIRE, true)).toThrow();
  });

  it('does not confirm or reject an accepted order again', () => {
    expect(() => machine.transition(OrderStatus.READY, OrderEvent.CONFIRM)).toThrow();
    expect(() => machine.transition(OrderStatus.READY, OrderEvent.REJECT)).toThrow();
  });
});
