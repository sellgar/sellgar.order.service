import { ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';

import { ConfirmOrderDto } from '../controller/dto/confirm-order.dto';
import { OrderStatus } from '../enum/order-status.enum';
import { OrderQueryRepository } from '../repository/order-query.repository';
import { OrderProcessorService } from './order-processor.service';
import { OrderService } from './order.service';

@Injectable()
export class OrderConfirmationService {
  constructor(
    private readonly orders: OrderService,
    private readonly queries: OrderQueryRepository,
    private readonly processor: OrderProcessorService,
  ) {}

  async confirm(input: ConfirmOrderDto) {
    const confirmation = await this.orders.beginConfirmation(input);

    // Prepare, reserve, or compensate a rejected confirmation. Each step is durable
    // and uses the same lease and command IDs as background recovery.
    for (let step = 0; step < 4; step++) {
      if (!(await this.processor.runConfirmation(input.orderUuid))) break;
    }

    const order = await this.queries.get(input);
    if (order.status === OrderStatus.REJECTED || order.status === OrderStatus.REJECTING)
      throw new ConflictException('Order could not be accepted; the selected items remain in the cart');
    if (order.paymentDueAt === null)
      throw new ServiceUnavailableException('Order confirmation is not finished; retry the same command');

    return { order, accessToken: confirmation.accessToken };
  }
}
