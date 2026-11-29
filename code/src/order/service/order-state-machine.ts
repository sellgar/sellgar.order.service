import { ConflictException, Injectable } from '@nestjs/common';

import { OrderRow } from '../entity/order-row.entity';
import { OrderEvent } from '../enum/order-event.enum';
import { OrderStatus } from '../enum/order-status.enum';

@Injectable()
export class OrderStateMachine {
  beginPayment(row: OrderRow, paymentDue: boolean): OrderStatus {
    if (row.management_busy || row.step !== null)
      throw new ConflictException('Order management is processing');
    if (paymentDue) throw new ConflictException('Order payment deadline has passed');
    return this.transition(row.status, OrderEvent.PAY);
  }

  transition(status: OrderStatus, event: OrderEvent, paymentDue = false): OrderStatus {
    if (status === OrderStatus.DRAFT && event === OrderEvent.CONFIRM) return OrderStatus.CONFIRMING;
    if (status === OrderStatus.CONFIRMING && event === OrderEvent.RESERVED) return OrderStatus.READY;
    if (status === OrderStatus.READY && event === OrderEvent.PAY) return OrderStatus.PROCESSING;
    if (status === OrderStatus.PROCESSING && event === OrderEvent.PAYMENT_SUCCEEDED) return OrderStatus.PAID;
    if (status === OrderStatus.PROCESSING && event === OrderEvent.PAYMENT_FAILED) return OrderStatus.READY;
    if (status === OrderStatus.CONFIRMING && event === OrderEvent.REJECT) return OrderStatus.REJECTING;
    if (status === OrderStatus.REJECTING && event === OrderEvent.CANCELLED) return OrderStatus.REJECTED;
    if (status === OrderStatus.READY && event === OrderEvent.EXPIRE && paymentDue)
      return OrderStatus.EXPIRING;
    if (status === OrderStatus.EXPIRING && event === OrderEvent.RELEASED) return OrderStatus.EXPIRED;
    throw new ConflictException(`Order transition ${status} + ${event} is not allowed`);
  }
}
