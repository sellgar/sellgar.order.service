import { Injectable } from '@nestjs/common';
import { OutboxWriter } from '@sellgar/outbox';
import { EntityManager } from 'typeorm';

import { OrderRow } from '../../order/entity/order-row.entity';

@Injectable()
export class OrderEventsRepository {
  constructor(private readonly writer: OutboxWriter) {}

  async changed(manager: EntityManager, order: OrderRow): Promise<void> {
    await this.writer.add(manager, {
      eventType: `order.${order.status}`,
      aggregateType: 'order',
      aggregateId: order.uuid,
      aggregateVersion: order.version,
      payload: {
        orderUuid: order.uuid,
        ownerUuid: order.owner_uuid,
        shopUuid: order.shop_uuid,
        status: order.status,
        version: order.version,
      },
    });
  }

  async checkoutCompleted(manager: EntityManager, order: OrderRow): Promise<void> {
    await this.writer.add(manager, {
      eventType: 'order.checkout.completed',
      aggregateType: 'checkout',
      aggregateId: order.checkout_uuid,
      aggregateVersion: 1,
      payload: { cartUuid: order.cart_uuid, ownerUuid: order.owner_uuid, shopUuid: order.shop_uuid },
    });
  }
}
