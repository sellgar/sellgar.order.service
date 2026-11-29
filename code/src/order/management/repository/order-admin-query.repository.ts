import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { CursorPagination } from '@sellgar/pagination';
import { DataSource, EntityManager } from 'typeorm';

import { OrderRow } from '../../entity/order-row.entity';
import { OrderQueryRepository } from '../../repository/order-query.repository';
import { AdminOrderQueryDto } from '../controller/dto/admin-order-query.dto';
import { OrderListModel } from '../entity/order-list.model';
import { OrderOperationRow } from '../entity/order-operation-row.entity';

@Injectable()
export class OrderAdminQueryRepository {
  constructor(
    @InjectDataSource() private readonly source: DataSource,
    private readonly queries: OrderQueryRepository,
    private readonly pagination: CursorPagination,
  ) {}

  async list(query: AdminOrderQueryDto) {
    const builder = this.source.getRepository(OrderListModel).createQueryBuilder('orders');
    if (query.shopUuid !== undefined)
      builder.andWhere('orders.shop_uuid=:shopUuid', { shopUuid: query.shopUuid });
    if (query.status !== undefined) builder.andWhere('orders.status=:status', { status: query.status });
    const search = query.search?.trim();
    if (search)
      builder.andWhere(
        "orders.search_vector @@ to_tsquery('simple', (SELECT string_agg(quote_literal(word)||':*',' & ') FROM unnest(tsvector_to_array(to_tsvector('simple',:search))) word))",
        { search },
      );
    const { items, meta } = await this.pagination.read(builder, query, {
      scope: 'order.admin.list',
      filters: { shopUuid: query.shopUuid, status: query.status, search },
      order: [
        { expression: 'orders.createdAt', direction: 'DESC', type: 'timestamptz' },
        { expression: 'orders.uuid', direction: 'ASC', type: 'uuid' },
      ],
    });
    if (items.length === 0) return { items: [], meta: { nextToken: meta.nextToken } };
    const rows: OrderRow[] = await this.source.query('SELECT * FROM orders WHERE uuid=ANY($1::uuid[])', [
      items.map((item) => item.uuid),
    ]);
    const byId = new Map(rows.map((row) => [row.uuid, row]));
    return {
      items: items.map((item) => this.queries.view(byId.get(item.uuid)!)),
      meta: { nextToken: meta.nextToken },
    };
  }

  async detail(uuid: string, manager: EntityManager = this.source.manager) {
    const [row]: OrderRow[] = await manager.query('SELECT * FROM orders WHERE uuid=$1', [uuid]);
    if (!row) throw new NotFoundException('Order not found');
    const operations: OrderOperationRow[] = await manager.query(
      'SELECT * FROM order_operation WHERE order_uuid=$1 ORDER BY created_at,uuid',
      [uuid],
    );
    return {
      ...this.queries.view(row),
      operations: operations.map((operation) => ({
        uuid: operation.uuid,
        kind: operation.kind,
        status: operation.status,
        actorUuid: operation.actor_uuid,
        actorType: operation.actor_type,
        reason: operation.reason,
        amount: operation.amount,
        items: operation.items,
        createdAt: operation.created_at.toISOString(),
        updatedAt: operation.updated_at.toISOString(),
        failureCode: operation.failure_code,
      })),
    };
  }
}
