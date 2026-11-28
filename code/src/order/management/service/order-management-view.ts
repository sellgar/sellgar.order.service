import { moneyMinor, moneyString } from '../../../common/money';
import { OrderRow } from '../../entity/order-row.entity';
import { OrderManagementEntity } from '../entity/order-management.entity';

export function orderManagementView(row: OrderRow): OrderManagementEntity {
  const items =
    row.item_state ??
    row.snapshot.items.map((item) => ({
      recordUuid: item.recordUuid,
      quantity: item.quantity,
      cancelledQuantity: 0,
      fulfilledQuantity: 0,
      returnedQuantity: 0,
      restockedQuantity: 0,
      subtotal: item.subtotal,
    }));
  const current = row.current_total ?? row.snapshot.itemsTotal;
  const paid = row.paid_amount ?? (row.status === 'paid' ? row.snapshot.itemsTotal : '0.00');
  const refunded = row.refunded_amount ?? '0.00';
  const pending = row.refund_pending_amount ?? '0.00';
  const due = moneyMinor(paid) - moneyMinor(current) - moneyMinor(refunded) - moneyMinor(pending);
  return {
    items: items.map((item) => ({
      ...item,
      subtotal: moneyString(
        moneyMinor(
          row.snapshot.items.find((original) => original.recordUuid === item.recordUuid)!.unitPrice.value,
        ) * BigInt(item.quantity - item.returnedQuantity),
      ),
    })),
    currentTotal: current,
    paidAmount: paid,
    refundedAmount: refunded,
    refundPendingAmount: pending,
    refundDueAmount: moneyString(due > 0n ? due : 0n),
    inProcess: row.management_busy ?? false,
  };
}
