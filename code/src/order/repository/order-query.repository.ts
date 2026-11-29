import { orderManagementView } from '../management/service/order-management-view';
import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';

import { accessTokenHash } from '../../common/access-token-hash';
import { GetOrderDto } from '../controller/dto/get-order.dto';
import { GetExternalOrderDto } from '../controller/dto/get-external-order.dto';
import { OrderEntity } from '../entity/order.entity';
import { OrderRow } from '../entity/order-row.entity';

@Injectable()
export class OrderQueryRepository {
  constructor(@InjectDataSource() private readonly source: DataSource) {}

  async scoped(manager: EntityManager, scope: GetOrderDto, lock = false): Promise<OrderRow> {
    const [row]: OrderRow[] = await manager.query(
      `SELECT * FROM orders WHERE uuid=$1 AND owner_uuid=$2 AND shop_uuid=$3 ${lock ? 'FOR UPDATE' : ''}`,
      [scope.orderUuid, scope.ownerUuid, scope.shopUuid],
    );
    if (!row) throw new NotFoundException('Order not found');
    return row;
  }

  async get(scope: GetOrderDto): Promise<OrderEntity> {
    return this.view(await this.scoped(this.source.manager, scope));
  }

  async linked(accessToken: string): Promise<OrderEntity> {
    const [row]: OrderRow[] = await this.source.query(
      'SELECT * FROM orders WHERE access_token_hash=$1 AND payment_due_at IS NOT NULL',
      [accessTokenHash(accessToken)],
    );
    if (!row) throw new NotFoundException('Order not found');
    return this.view(row);
  }

  async getByExternalUuid(scope: GetExternalOrderDto): Promise<OrderEntity> {
    const [row]: OrderRow[] = await this.source.query(
      'SELECT * FROM orders WHERE external_uuid=$1 AND owner_uuid=$2 AND shop_uuid=$3',
      [scope.externalUuid, scope.ownerUuid, scope.shopUuid],
    );
    if (!row) throw new NotFoundException('Order not found');
    return this.view(row);
  }

  view(row: OrderRow): OrderEntity {
    return {
      management: orderManagementView(row),
      uuid: row.uuid,
      externalUuid: row.external_uuid,
      version: row.version,
      status: row.status,
      snapshotVersion: 1,
      snapshot: row.snapshot,
      email: row.email,
      phone: row.phone,
      paymentUuid: row.payment_uuid,
      paymentProvider: row.payment_provider,
      paymentDueAt: row.payment_due_at?.toISOString() ?? null,
      failureCode: row.failure_code,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }
}
