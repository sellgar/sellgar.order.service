import { randomBytes, randomUUID } from 'node:crypto';

import { ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';

import { accessTokenHash } from '../../common/access-token-hash';
import { queryRows } from '../../common/query-rows';
import { CommerceGateway } from '../../integration/commerce/commerce.gateway';
import { OrderEventsRepository } from '../../integration/outbox/order-events.repository';
import { ConfirmOrderDto } from '../controller/dto/confirm-order.dto';
import { CreateDraftDto } from '../controller/dto/create-draft.dto';
import { PayOrderDto } from '../controller/dto/pay-order.dto';
import { OrderRow } from '../entity/order-row.entity';
import { OrderEvent } from '../enum/order-event.enum';
import { OrderStep } from '../enum/order-step.enum';
import { OrderCommandRepository } from '../repository/order-command.repository';
import { OrderQueryRepository } from '../repository/order-query.repository';
import { OrderSnapshotFactory } from './order-snapshot.factory';
import { OrderStateMachine } from './order-state-machine';

@Injectable()
export class OrderService {
  constructor(
    private readonly commands: OrderCommandRepository,
    private readonly queries: OrderQueryRepository,
    private readonly commerce: CommerceGateway,
    private readonly snapshots: OrderSnapshotFactory,
    private readonly states: OrderStateMachine,
    private readonly events: OrderEventsRepository,
  ) {}

  createDraft(input: CreateDraftDto) {
    const selection = {
      ownerUuid: input.ownerUuid,
      shopUuid: input.shopUuid,
      cartUuid: input.cartUuid,
      items: [...input.items]
        .sort((a, b) => a.recordUuid.localeCompare(b.recordUuid))
        .map((item) => ({
          recordUuid: item.recordUuid,
          quantity: item.quantity,
          expectedItemVersion: item.expectedItemVersion,
        })),
    };
    return this.commands.execute('order.draft.create', input.commandId, selection, async (manager) => {
      const [customer] = await manager.query('SELECT uuid FROM customer_account_snapshot WHERE uuid=$1', [
        input.ownerUuid,
      ]);
      if (!customer) throw new ServiceUnavailableException('Customer projection is not synchronized');
      const snapshot = await this.snapshots.create(input, await this.commerce.preview(selection));
      for (let attempt = 0; attempt < 8; attempt++) {
        const [row]: OrderRow[] = await manager.query(
          `INSERT INTO orders(uuid,owner_uuid,shop_uuid,cart_uuid,checkout_uuid,reservation_uuid,snapshot,command_ids)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (external_uuid) DO NOTHING RETURNING *`,
          [
            randomUUID(),
            input.ownerUuid,
            input.shopUuid,
            input.cartUuid,
            randomUUID(),
            randomUUID(),
            JSON.stringify(snapshot),
            JSON.stringify(Object.fromEntries(Object.values(OrderStep).map((step) => [step, randomUUID()]))),
          ],
        );
        if (!row) continue;
        await this.events.changed(manager, row);
        return this.queries.view(row);
      }
      throw new ServiceUnavailableException('Could not allocate an order reference; retry the same command');
    });
  }

  beginConfirmation(input: ConfirmOrderDto) {
    const intent = {
      ownerUuid: input.ownerUuid,
      shopUuid: input.shopUuid,
      orderUuid: input.orderUuid,
      email: input.email,
      phone: input.phone,
    };
    return this.commands.execute('order.confirm', input.commandId, intent, async (manager) => {
      const current = await this.queries.scoped(manager, input, true);
      if (current.email !== null)
        throw new ConflictException('Order has already been confirmed; read its current state');
      const status = this.states.transition(current.status, OrderEvent.CONFIRM);
      const accessToken = randomBytes(32).toString('base64url');
      const [row] = queryRows<OrderRow>(
        await manager.query(
          `UPDATE orders SET status=$2,step=$3,email=$4,access_token_hash=$5,phone=$6,version=version+1,updated_at=now()
        WHERE uuid=$1 RETURNING *`,
          [current.uuid, status, OrderStep.PREPARE_CART, input.email, accessTokenHash(accessToken), input.phone],
        ),
      );
      await this.events.changed(manager, row);
      return { order: this.queries.view(row), accessToken };
    });
  }

  pay(input: PayOrderDto) {
    const intent = {
      orderUuid: input.orderUuid,
      ownerUuid: input.ownerUuid,
      shopUuid: input.shopUuid,
      expectedVersion: input.expectedVersion,
    };
    return this.commands.execute('order.pay', input.commandId, intent, async (manager) => {
      const current = await this.queries.scoped(manager, input, true);
      if (current.version !== input.expectedVersion)
        throw new ConflictException('Order version conflict; refresh the order');
      const [deadline] = await manager.query('SELECT $1::timestamptz <= now() AS due', [current.payment_due_at]);
      const status = this.states.beginPayment(current, deadline.due !== false);
      const [row] = queryRows<OrderRow>(
        await manager.query(
          `UPDATE orders SET status=$2,step=$3,payment_uuid=$4,
        payment_source_version=0,payment_provider=NULL,payment_amount=current_total,version=version+1,updated_at=now(),next_attempt_at=now()
        WHERE uuid=$1 RETURNING *`,
          [current.uuid, status, OrderStep.START_PAYMENT, randomUUID()],
        ),
      );
      await this.events.changed(manager, row);
      return this.queries.view(row);
    });
  }
}
