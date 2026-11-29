import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

import { BadGatewayException, ConflictException } from '@nestjs/common';
import { OutboxWriter } from '@sellgar/outbox';
import { CursorPagination } from '@sellgar/pagination';
import { DataSource } from 'typeorm';

import { AddOrderPhone1795900000000 } from '../src/database/migrations/1795900000000-add-order-phone';
import { OrderManagement1796000000000 } from '../src/database/migrations/1796000000000-order-management';
import { AddOrderExternalUuid1796100000000 } from '../src/database/migrations/1796100000000-add-order-external-uuid';
import { OrderDatabaseOptions } from '../src/database/order-database.options';
import { CommerceGateway } from '../src/integration/commerce/commerce.gateway';
import { OrderEventsRepository } from '../src/integration/outbox/order-events.repository';
import { ORDER_OUTBOX_OPTIONS } from '../src/integration/outbox/order-outbox.options';
import { PaymentResultService } from '../src/integration/payment/payment-result.service';
import { PaymentGateway } from '../src/integration/payment/payment.gateway';
import { RefundResultService } from '../src/integration/payment/refund-result.service';
import { OrderEvent } from '../src/order/enum/order-event.enum';
import { OrderStatus } from '../src/order/enum/order-status.enum';
import { OrderStep } from '../src/order/enum/order-step.enum';
import { OrderOperationRow } from '../src/order/management/entity/order-operation-row.entity';
import { OrderAdminQueryRepository } from '../src/order/management/repository/order-admin-query.repository';
import { OrderOperationWorkRepository } from '../src/order/management/repository/order-operation-work.repository';
import { OrderOperationRepository } from '../src/order/management/repository/order-operation.repository';
import { OrderAdminService } from '../src/order/management/service/order-admin.service';
import { OrderManagementStateMachine } from '../src/order/management/service/order-management-state-machine';
import { OrderOperationPlanner } from '../src/order/management/service/order-operation-planner';
import { OrderOperationProcessorService } from '../src/order/management/service/order-operation-processor.service';
import { OrderCommandRepository } from '../src/order/repository/order-command.repository';
import { OrderQueryRepository } from '../src/order/repository/order-query.repository';
import { OrderWorkRepository } from '../src/order/repository/order-work.repository';
import { OrderCancellationService } from '../src/order/service/order-cancellation.service';
import { OrderConfirmationService } from '../src/order/service/order-confirmation.service';
import { OrderProcessorService } from '../src/order/service/order-processor.service';
import { OrderSnapshotFactory } from '../src/order/service/order-snapshot.factory';
import { OrderStateMachine } from '../src/order/service/order-state-machine';
import { OrderService } from '../src/order/service/order.service';

describe('Order agreements and acceptance in PostgreSQL', () => {
  const schema = `order_test_${randomUUID().replace(/-/g, '')}`;
  let db: DataSource;
  let service: OrderService;
  let queries: OrderQueryRepository;
  let events: OrderEventsRepository;
  let work: OrderWorkRepository;
  let processor: OrderProcessorService;
  let paymentResults: PaymentResultService;
  const payments = { start: jest.fn(), refund: jest.fn(), getRefund: jest.fn() };
  let admin: OrderAdminService;
  let cancellations: OrderCancellationService;
  let adminQueries: OrderAdminQueryRepository;
  let managementWork: OrderOperationWorkRepository;
  let managementProcessor: OrderOperationProcessorService;
  let refunds: RefundResultService;
  let fixture: ReturnType<typeof data>;
  const commerce = {
    preview: jest.fn(),
    prepare: jest.fn(),
    cancel: jest.fn(),
    reserve: jest.fn(),
    release: jest.fn(),
    releaseItems: jest.fn(),
    settle: jest.fn(),
    restock: jest.fn(),
  };

  function data() {
    const input = {
      commandId: randomUUID(),
      ownerUuid: randomUUID(),
      shopUuid: randomUUID(),
      cartUuid: randomUUID(),
      items: [{ recordUuid: randomUUID(), quantity: 2, expectedItemVersion: '7' }],
    };
    const snapshot = {
      cartUuid: input.cartUuid,
      ownerUuid: input.ownerUuid,
      shop: { uuid: input.shopUuid, name: 'Тестовый магазин' },
      currencyCode: 'RUB',
      itemsTotal: '251.00',
      items: [
        {
          ...input.items[0],
          productUuid: randomUUID(),
          variantUuid: randomUUID(),
          offerUuid: randomUUID(),
          productName: 'Тарелка',
          variantName: 'Белая',
          article: 'PLATE',
          imageUuid: null,
          clarifications: ['250 мм'],
          unitPrice: { uuid: randomUUID(), value: '125.50', currencyCode: 'RUB' },
          subtotal: '251.00',
        },
      ],
    };
    return { input, snapshot };
  }
  const create = () => service.createDraft(fixture.input);
  const scope = (uuid: string) => ({
    orderUuid: uuid,
    ownerUuid: fixture.input.ownerUuid,
    shopUuid: fixture.input.shopUuid,
  });
  const confirm = (uuid: string) =>
    service.beginConfirmation({
      ...scope(uuid),
      commandId: randomUUID(),
      email: 'buyer@example.org',
      phone: '+79991234567',
    });
  const retryNow = async () => {
    await db.query('UPDATE orders SET next_attempt_at=now()');
  };
  const tick = async (count = 1) => {
    for (let i = 0; i < count; i++) {
      await retryNow();
      await processor.runOnce();
    }
  };

  async function rollbackThrough(name: string) {
    while (true) {
      const [latest] = await db.query('SELECT name FROM migrations ORDER BY timestamp DESC LIMIT 1');
      if (!latest) throw new Error('Migration not found: ' + name);
      await db.undoLastMigration();
      if (latest.name === name) return;
    }
  }

  beforeAll(async () => {
    const envFile = process.env.ORDER_TEST_ENV_FILE;
    const env = { ...(envFile ? parseEnv(readFileSync(envFile, 'utf8')) : {}), ...process.env };
    const control = await new DataSource({
      ...OrderDatabaseOptions.create(env),
      migrations: [],
      entities: [],
    }).initialize();
    try {
      await control.query(`CREATE SCHEMA "${schema}"`);
    } finally {
      await control.destroy();
    }
    db = await new DataSource(
      OrderDatabaseOptions.create({ ...env, ORDER_DATABASE_SCHEMA: schema }),
    ).initialize();
    await db.runMigrations();
    await db.undoLastMigration();
    await db.runMigrations();
    events = new OrderEventsRepository(new OutboxWriter(ORDER_OUTBOX_OPTIONS));
    queries = new OrderQueryRepository(db);
    adminQueries = new OrderAdminQueryRepository(
      db,
      queries,
      new CursorPagination('test-order-pagination-secret-at-least-32-chars'),
    );
    admin = new OrderAdminService(
      new OrderCommandRepository(db),
      adminQueries,
      new OrderOperationPlanner(new OrderManagementStateMachine()),
      new OrderOperationRepository(events),
    );
    cancellations = new OrderCancellationService(
      new OrderCommandRepository(db),
      queries,
      new OrderOperationPlanner(new OrderManagementStateMachine()),
      new OrderOperationRepository(events),
    );
    managementWork = new OrderOperationWorkRepository(db, events);
    refunds = new RefundResultService(db, events);
    managementProcessor = new OrderOperationProcessorService(
      managementWork,
      commerce as unknown as CommerceGateway,
      payments as unknown as PaymentGateway,
      refunds,
    );
    const states = new OrderStateMachine();
    work = new OrderWorkRepository(db, states, events);
    paymentResults = new PaymentResultService(db, states, events);
    processor = new OrderProcessorService(
      work,
      commerce as unknown as CommerceGateway,
      payments as unknown as PaymentGateway,
      paymentResults,
    );
    service = new OrderService(
      new OrderCommandRepository(db),
      queries,
      commerce as unknown as CommerceGateway,
      new OrderSnapshotFactory(),
      states,
      events,
    );
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    for (const mock of Object.values(commerce)) mock.mockReset();
    payments.refund.mockReset().mockImplementation(async (input) => ({
      ...input,
      uuid: input.refundUuid,
      provider: 'test',
      status: 'processing',
      version: '1',
    }));
    payments.getRefund.mockReset().mockImplementation(async (input) => {
      const [operation] = await db.query('SELECT * FROM order_operation WHERE refund_uuid=$1', [
        input.refundUuid,
      ]);
      return {
        ...input,
        uuid: input.refundUuid,
        amount: operation.amount,
        currencyCode: 'RUB',
        provider: 'test',
        status: 'succeeded',
        version: '2',
      };
    });
    payments.start.mockReset().mockImplementation(async (input) => ({
      uuid: input.paymentUuid,
      orderUuid: input.orderUuid,
      amount: input.amount,
      currencyCode: input.currencyCode,
      provider: 'test',
      status: 'processing',
      version: '1',
    }));
    if (db?.isInitialized) await db.query('TRUNCATE order_operation,orders,command_request,outbox_event');
    fixture = data();
    commerce.preview.mockImplementation(async () => fixture.snapshot);
    commerce.prepare.mockImplementation(async (input) => ({
      checkoutUuid: input.checkoutUuid,
      cartUuid: input.cartUuid,
      status: 'prepared',
    }));
    commerce.cancel.mockImplementation(async (input) => ({
      checkoutUuid: input.checkoutUuid,
      cartUuid: input.cartUuid,
      status: 'cancelled',
    }));
    commerce.reserve.mockImplementation(async (input) => ({
      uuid: input.reservationUuid,
      orderUuid: input.orderUuid,
      shopUuid: input.shopUuid,
      status: 'active',
    }));
    for (const method of [commerce.releaseItems, commerce.settle, commerce.restock])
      method.mockImplementation(async (input) => ({
        uuid: input.reservationUuid,
        orderUuid: input.orderUuid,
        shopUuid: input.shopUuid,
        status: method === commerce.releaseItems ? 'active' : 'settled',
      }));
    commerce.release.mockImplementation(async (input) => ({
      uuid: input.reservationUuid,
      orderUuid: input.orderUuid,
      shopUuid: input.shopUuid,
      status: 'released',
    }));
  });

  afterAll(async () => {
    if (db?.isInitialized) {
      await db.query(`DROP SCHEMA "${schema}" CASCADE`);
      await db.destroy();
    }
  });

  it('assigns stable public codes and scopes lookup to the owner and shop', async () => {
    const order = await create();
    expect(order.externalUuid).toMatch(
      /^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}$/,
    );
    expect((await create()).externalUuid).toBe(order.externalUuid);
    const input = {
      externalUuid: order.externalUuid,
      ownerUuid: fixture.input.ownerUuid,
      shopUuid: fixture.input.shopUuid,
    };
    expect((await queries.getByExternalUuid(input)).uuid).toBe(order.uuid);
    for (const invalid of [
      { ownerUuid: randomUUID() },
      { shopUuid: randomUUID() },
      { externalUuid: '0000-0000' },
    ]) {
      await expect(queries.getByExternalUuid({ ...input, ...invalid })).rejects.toThrow('not found');
    }
    await expect(
      db.query("UPDATE orders SET external_uuid='0000-0000' WHERE uuid=$1", [order.uuid]),
    ).rejects.toThrow('immutable');
  });

  it('retries a generated code collision without creating an extra order', async () => {
    const existing = await create();
    const [{ definition }] = await db.query(
      "SELECT pg_get_functiondef('generate_order_external_uuid()'::regprocedure) AS definition",
    );
    try {
      await db.query('CREATE SEQUENCE code_collision_attempt');
      await db.query(`CREATE OR REPLACE FUNCTION generate_order_external_uuid() RETURNS text LANGUAGE plpgsql VOLATILE AS $$
        BEGIN
          IF nextval('code_collision_attempt')=1 THEN RETURN '${existing.externalUuid}'; END IF;
          RETURN 'ABCD-2345';
        END $$`);
      const next = await service.createDraft({ ...fixture.input, commandId: randomUUID() });
      expect(next.externalUuid).toBe('ABCD-2345');
      expect(next.uuid).not.toBe(existing.uuid);
      expect((await db.query('SELECT count(*)::int AS count FROM orders'))[0].count).toBe(2);
      expect((await db.query('SELECT last_value FROM code_collision_attempt'))[0].last_value).toBe('2');
    } finally {
      await db.query(definition);
      await db.query('DROP SEQUENCE code_collision_attempt');
    }
  });

  it('backfills existing drafts and accepted orders, including cached replies, without changing agreements', async () => {
    const draft = await create();
    const secondInput = { ...fixture.input, commandId: randomUUID() };
    const second = await service.createDraft(secondInput);
    await rollbackThrough('AddOrderExternalUuid1796100000000');
    const confirmationInput = {
      ...scope(second.uuid),
      commandId: randomUUID(),
      email: 'buyer@example.org',
      phone: '+79991234567',
    };
    const confirmation = await service.beginConfirmation(confirmationInput);
    await tick(2);
    const [before] = await db.query('SELECT * FROM orders WHERE uuid=$1', [second.uuid]);
    await db.runMigrations();
    const [after] = await db.query('SELECT * FROM orders WHERE uuid=$1', [second.uuid]);
    const { external_uuid, search_vector, ...unchanged } = after;
    const { search_vector: previousSearch, ...previous } = before;
    expect(unchanged).toEqual(previous);
    expect(external_uuid).toMatch(
      /^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}$/,
    );
    expect((await queries.linked(confirmation.accessToken)).externalUuid).toBe(external_uuid);
    expect((await service.beginConfirmation(confirmationInput)).order.externalUuid).toBe(external_uuid);
    const first = await create();
    expect(first.uuid).toBe(draft.uuid);
    expect(first.externalUuid).not.toBe(external_uuid);
    expect(first.externalUuid).toBe((await queries.get(scope(draft.uuid))).externalUuid);
    for (const search of [external_uuid, external_uuid.replace('-', '').toLowerCase()]) {
      expect((await adminQueries.list({ search, limit: 10 })).items.map((item) => item.uuid)).toContain(
        second.uuid,
      );
    }
  });

  it('saves one draft on concurrent retry and does not recalculate its price', async () => {
    const [a, b] = await Promise.all([create(), create()]);
    expect(a).toEqual(b);
    expect(commerce.preview).toHaveBeenCalledTimes(1);
    fixture.snapshot.items[0].unitPrice.value = '999.00';
    expect((await create()).snapshot.itemsTotal).toBe('251.00');
    expect((await queries.get(scope(a.uuid))).snapshot.items[0].unitPrice.value).toBe('125.50');
    expect(commerce.prepare).not.toHaveBeenCalled();
    expect(commerce.reserve).not.toHaveBeenCalled();
  });

  it('rejects a changed command and isolates orders by owner and shop', async () => {
    const order = await create();
    await expect(service.createDraft({ ...fixture.input, ownerUuid: randomUUID() })).rejects.toThrow(
      'another request',
    );
    await expect(queries.get({ ...scope(order.uuid), ownerUuid: randomUUID() })).rejects.toThrow('not found');
    await expect(queries.get({ ...scope(order.uuid), shopUuid: randomUUID() })).rejects.toThrow('not found');
  });

  it('keeps the agreement immutable at the database boundary', async () => {
    const order = await create();
    await expect(
      db.query("UPDATE orders SET snapshot=jsonb_set(snapshot,'{itemsTotal}','\"0.01\"') WHERE uuid=$1", [
        order.uuid,
      ]),
    ).rejects.toThrow('immutable');
    await confirm(order.uuid);
    await expect(
      db.query("UPDATE orders SET email='other@example.org' WHERE uuid=$1", [order.uuid]),
    ).rejects.toThrow('immutable');
    await expect(
      db.query("UPDATE orders SET phone='+79991234568' WHERE uuid=$1", [order.uuid]),
    ).rejects.toThrow('immutable');
    expect((await queries.get(scope(order.uuid))).snapshot.itemsTotal).toBe('251.00');
  });

  it('persists one confirmation intent with a stable internal key, without exposing it in outbox', async () => {
    const order = await create();
    const input = {
      ...scope(order.uuid),
      commandId: randomUUID(),
      email: 'buyer@example.org',
      phone: '+79991234567',
    };
    const [a, b] = await Promise.all([service.beginConfirmation(input), service.beginConfirmation(input)]);
    expect(a).toEqual(b);
    expect(a.order.phone).toBe(input.phone);
    expect((await queries.get(scope(order.uuid))).phone).toBe(input.phone);
    expect(a.accessToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await expect(queries.linked(a.accessToken)).rejects.toThrow('not found');
    await expect(queries.linked('x'.repeat(43))).rejects.toThrow('not found');
    await expect(service.beginConfirmation({ ...input, commandId: randomUUID() })).rejects.toThrow('already');
    const [row] = await db.query('SELECT access_token_hash FROM orders WHERE uuid=$1', [order.uuid]);
    expect(row.access_token_hash).not.toBe(a.accessToken);
    expect(JSON.stringify(await db.query('SELECT payload FROM outbox_event'))).not.toContain(a.accessToken);
    expect(JSON.stringify(await db.query('SELECT payload FROM outbox_event'))).not.toContain(input.phone);
    await expect(service.beginConfirmation({ ...input, phone: '+79991234568' })).rejects.toThrow(
      'another request',
    );
    const runner = db.createQueryRunner();
    try {
      await expect(new AddOrderPhone1795900000000().down(runner)).rejects.toThrow(
        'Cannot remove existing order contacts',
      );
    } finally {
      await runner.release();
    }
  });

  it('preserves pre-migration agreements and cached responses without inventing a phone', async () => {
    const order = await create();
    await rollbackThrough('AddOrderPhone1795900000000');
    await db.query(
      `UPDATE orders SET status='confirming',step='prepare_cart',email='legacy@example.org',
      access_token_hash=$2 WHERE uuid=$1`,
      [order.uuid, randomUUID()],
    );
    await db.runMigrations();
    expect((await queries.get(scope(order.uuid))).phone).toBeNull();
    expect((await create()).phone).toBeNull();
    await tick(2);
    expect((await queries.get(scope(order.uuid))).status).toBe('ready');
    expect((await queries.get(scope(order.uuid))).phone).toBeNull();
  });

  it('requires a phone when a new draft becomes confirmed at the database boundary', async () => {
    const order = await create();
    await expect(
      db.query(
        `UPDATE orders SET status='confirming',step='prepare_cart',email='buyer@example.org',
      access_token_hash=$2 WHERE uuid=$1`,
        [order.uuid, randomUUID()],
      ),
    ).rejects.toThrow('phone is required');
    expect((await queries.get(scope(order.uuid))).status).toBe('draft');
  });

  it('prepares the selection then reserves and accepts with the saved price', async () => {
    const order = await create();
    await confirm(order.uuid);
    fixture.snapshot.items[0].unitPrice.value = '999.00';
    await tick(2);
    const result = await queries.get(scope(order.uuid));
    expect(result.status).toBe('ready');
    expect(result.snapshot.itemsTotal).toBe('251.00');
    expect(commerce.prepare.mock.calls[0][0].items).toEqual(fixture.input.items);
    expect(commerce.reserve.mock.calls[0][0].items).toEqual([
      { recordUuid: fixture.input.items[0].recordUuid, quantity: 2 },
    ]);
    expect(JSON.stringify(commerce.reserve.mock.calls)).not.toContain('price');
    expect(Date.parse(result.paymentDueAt!) - Date.now()).toBeGreaterThan(86300000);
    const [event] = await db.query(
      "SELECT payload FROM outbox_event WHERE event_type='order.checkout.completed'",
    );
    expect(event.payload).toEqual({
      cartUuid: fixture.input.cartUuid,
      ownerUuid: fixture.input.ownerUuid,
      shopUuid: fixture.input.shopUuid,
    });
    expect(await processor.runOnce()).toBe(false);
  });

  it('issues the payment link only after the full reservation; read, replay and pay do not reserve again', async () => {
    const order = await create();
    const confirmations = new OrderConfirmationService(service, queries, processor);
    const input = {
      ...scope(order.uuid),
      commandId: randomUUID(),
      email: 'buyer@example.org',
      phone: '+79991234567',
    };
    const result = await confirmations.confirm(input);

    expect(result.order.status).toBe('ready');
    expect(result.order.paymentDueAt).not.toBeNull();
    expect(commerce.prepare).toHaveBeenCalledTimes(1);
    expect(commerce.reserve).toHaveBeenCalledTimes(1);
    commerce.prepare.mockRejectedValue(new ConflictException('Cart changed after acceptance'));
    commerce.reserve.mockRejectedValue(new ConflictException('No unreserved stock remains'));

    expect(await confirmations.confirm(input)).toEqual(result);
    expect((await queries.linked(result.accessToken)).status).toBe('ready');
    expect((await service.pay({ ...scope(order.uuid), commandId: randomUUID() })).status).toBe('processing');
    // The HTTP retry must not pick up a payment step through confirmation processing.
    expect((await confirmations.confirm(input)).order.status).toBe('processing');
    expect(payments.start).not.toHaveBeenCalled();
    await processor.runOnce();
    expect(payments.start).toHaveBeenCalledTimes(1);
    expect(commerce.prepare).toHaveBeenCalledTimes(1);
    expect(commerce.reserve).toHaveBeenCalledTimes(1);
    expect(commerce.release).not.toHaveBeenCalled();
  });

  it('rejects unavailable stock on checkout without returning a link or completing the cart', async () => {
    const order = await create();
    commerce.reserve.mockRejectedValue(new ConflictException('Stock unavailable'));
    const confirmations = new OrderConfirmationService(service, queries, processor);

    await expect(
      confirmations.confirm({
        ...scope(order.uuid),
        commandId: randomUUID(),
        email: 'buyer@example.org',
        phone: '+79991234567',
      }),
    ).rejects.toThrow('could not be accepted');
    expect((await queries.get(scope(order.uuid))).status).toBe('rejected');
    expect(commerce.cancel).toHaveBeenCalledTimes(1);
    expect(
      (
        await db.query("SELECT count(*)::int n FROM outbox_event WHERE event_type='order.checkout.completed'")
      )[0].n,
    ).toBe(0);
  });

  it('does not issue a link for an unknown reserve result and resumes the same confirmation on retry', async () => {
    const order = await create();
    const confirmations = new OrderConfirmationService(service, queries, processor);
    const input = {
      ...scope(order.uuid),
      commandId: randomUUID(),
      email: 'buyer@example.org',
      phone: '+79991234567',
    };
    commerce.reserve.mockRejectedValueOnce(new BadGatewayException('Result unknown'));

    await expect(confirmations.confirm(input)).rejects.toThrow('confirmation is not finished');
    expect((await queries.get(scope(order.uuid))).status).toBe('confirming');
    const internal = await service.beginConfirmation(input);
    await expect(queries.linked(internal.accessToken)).rejects.toThrow('not found');
    await retryNow();
    const accepted = await confirmations.confirm(input);

    expect(accepted.order.status).toBe('ready');
    expect(await confirmations.confirm(input)).toEqual(accepted);
    expect(commerce.prepare).toHaveBeenCalledTimes(1);
    expect(commerce.reserve).toHaveBeenCalledTimes(2);
    expect(commerce.reserve.mock.calls[0][0]).toEqual(commerce.reserve.mock.calls[1][0]);
    expect((await db.query('SELECT uuid FROM orders')).length).toBe(1);
  });

  it('releases a rejected reservation and cancels only its checkout', async () => {
    const order = await create();
    await confirm(order.uuid);
    commerce.reserve.mockRejectedValue(new ConflictException('Stock unavailable'));
    await tick(4);
    expect((await queries.get(scope(order.uuid))).status).toBe('rejected');
    expect(commerce.release).toHaveBeenCalledTimes(1);
    expect(commerce.cancel).toHaveBeenCalledTimes(1);
    expect(
      (
        await db.query("SELECT count(*)::int n FROM outbox_event WHERE event_type='order.checkout.completed'")
      )[0].n,
    ).toBe(0);
  });

  it('persists processing before Payment and never expires an in-flight payment', async () => {
    const order = await create();
    await confirm(order.uuid);
    await tick(2);
    const input = { ...scope(order.uuid), commandId: randomUUID() };
    const processing = await service.pay(input);
    expect(processing.status).toBe('processing');
    expect(await service.pay(input)).toEqual(processing);
    payments.start.mockImplementationOnce(async (request) => {
      expect((await queries.get(scope(order.uuid))).status).toBe('processing');
      return {
        uuid: request.paymentUuid,
        orderUuid: order.uuid,
        amount: '251.00',
        currencyCode: 'RUB',
        provider: 'test',
        status: 'processing',
        version: '1',
      };
    });
    await tick();
    expect(payments.start).toHaveBeenCalledTimes(1);
    await db.query("UPDATE orders SET payment_due_at=now()-interval '1 day' WHERE uuid=$1", [order.uuid]);
    await tick();
    expect((await queries.get(scope(order.uuid))).status).toBe('processing');
    expect(commerce.release).not.toHaveBeenCalled();
    await paymentResults.observe({
      paymentUuid: processing.paymentUuid,
      orderUuid: order.uuid,
      amount: '251.00',
      currencyCode: 'RUB',
      provider: 'test',
      status: 'succeeded',
      version: '2',
    });
    expect((await queries.get(scope(order.uuid))).status).toBe('paid');
    await tick();
    expect(commerce.release).not.toHaveBeenCalled();
  });

  it('deduplicates payment results and preserves the original deadline after failure', async () => {
    const order = await create();
    await confirm(order.uuid);
    await tick(2);
    const before = await queries.get(scope(order.uuid));
    const payment = await service.pay({ ...scope(order.uuid), commandId: randomUUID() });
    await tick();
    const failed = {
      paymentUuid: payment.paymentUuid,
      orderUuid: order.uuid,
      amount: '251.00',
      currencyCode: 'RUB',
      provider: 'test',
      status: 'failed',
      version: '2',
    };
    await paymentResults.observe(failed);
    const ready = await queries.get(scope(order.uuid));
    expect(ready.status).toBe('ready');
    expect(ready.paymentDueAt).toBe(before.paymentDueAt);
    await paymentResults.observe(failed);
    expect((await queries.get(scope(order.uuid))).version).toBe(ready.version);
    const retry = await service.pay({ ...scope(order.uuid), commandId: randomUUID() });
    expect(retry.paymentUuid).not.toBe(payment.paymentUuid);
    await paymentResults.observe(failed);
    expect((await queries.get(scope(order.uuid))).version).toBe(retry.version);
  });

  it('does not pay an expired ready invoice or accept a mismatched monetary result', async () => {
    const order = await create();
    await confirm(order.uuid);
    await tick(2);
    const payment = await service.pay({ ...scope(order.uuid), commandId: randomUUID() });
    await expect(
      paymentResults.observe({
        paymentUuid: payment.paymentUuid,
        orderUuid: order.uuid,
        amount: '1.00',
        currencyCode: 'RUB',
        provider: 'test',
        status: 'succeeded',
        version: '2',
      }),
    ).rejects.toThrow('agreement');
    expect((await queries.get(scope(order.uuid))).status).toBe('processing');
    await paymentResults.observe({
      paymentUuid: payment.paymentUuid,
      orderUuid: order.uuid,
      amount: '251.00',
      currencyCode: 'RUB',
      provider: 'test',
      status: 'failed',
      version: '2',
    });
    await db.query("UPDATE orders SET payment_due_at=now()-interval '1 second' WHERE uuid=$1", [order.uuid]);
    await expect(service.pay({ ...scope(order.uuid), commandId: randomUUID() })).rejects.toThrow('deadline');
    expect(payments.start).not.toHaveBeenCalled();
  });

  it('leaves the cart intact when preparation is rejected', async () => {
    const order = await create();
    await confirm(order.uuid);
    commerce.prepare.mockRejectedValue(new ConflictException('Cart changed'));
    await tick(3);
    expect((await queries.get(scope(order.uuid))).failureCode).toBe('cart_unavailable');
    expect((await queries.get(scope(order.uuid))).status).toBe('rejected');
    expect(commerce.reserve).not.toHaveBeenCalled();
    expect(commerce.cancel.mock.calls[0][0].cartUuid).toBe(fixture.input.cartUuid);
  });

  it('retries an unknown reservation result with the original command rather than cancelling', async () => {
    const order = await create();
    await confirm(order.uuid);
    commerce.reserve.mockRejectedValueOnce(new BadGatewayException('Result unknown'));
    await tick(2);
    expect((await queries.get(scope(order.uuid))).status).toBe('confirming');
    expect(commerce.release).not.toHaveBeenCalled();
    expect(commerce.cancel).not.toHaveBeenCalled();
    await tick();
    expect((await queries.get(scope(order.uuid))).status).toBe('ready');
    expect(commerce.reserve.mock.calls[0][0]).toEqual(commerce.reserve.mock.calls[1][0]);
  });

  it('recovers an interrupted worker and ignores the superseded claim', async () => {
    const order = await create();
    await confirm(order.uuid);
    const old = (await work.claim())!;
    await db.query("UPDATE orders SET lease_until=now()-interval '1 second' WHERE uuid=$1", [order.uuid]);
    const current = (await work.claim())!;
    await work.apply(old, null, OrderStep.RESERVE_STOCK);
    expect((await db.query('SELECT step FROM orders WHERE uuid=$1', [order.uuid]))[0].step).toBe(
      'prepare_cart',
    );
    await work.retry(current);
    await retryNow();
    const restarted = new OrderProcessorService(
      work,
      commerce as unknown as CommerceGateway,
      payments as unknown as PaymentGateway,
      paymentResults,
    );
    await restarted.runOnce();
    await restarted.runOnce();
    expect((await queries.get(scope(order.uuid))).status).toBe('ready');
  });

  it('expires only a due ready invoice and releases without consuming inventory', async () => {
    const order = await create();
    await confirm(order.uuid);
    await tick(2);
    await tick();
    expect((await queries.get(scope(order.uuid))).status).toBe('ready');
    await db.query("UPDATE orders SET payment_due_at=now()-interval '1 second' WHERE uuid=$1", [order.uuid]);
    await tick();
    expect((await queries.get(scope(order.uuid))).status).toBe('expired');
    expect(commerce.release).toHaveBeenCalledTimes(1);
    expect(commerce.cancel).not.toHaveBeenCalled();
  });

  it('does not expire a draft regardless of its age', async () => {
    const order = await create();
    await db.query("UPDATE orders SET created_at=now()-interval '100 days' WHERE uuid=$1", [order.uuid]);
    await tick();
    expect((await queries.get(scope(order.uuid))).status).toBe('draft');
    expect(commerce.release).not.toHaveBeenCalled();
  });

  it('rolls back creation if the atomic outbox write fails', async () => {
    jest.spyOn(events, 'changed').mockRejectedValueOnce(new Error('Injected outbox failure'));
    await expect(create()).rejects.toThrow('Injected');
    expect((await db.query('SELECT count(*)::int n FROM orders'))[0].n).toBe(0);
    expect((await db.query('SELECT count(*)::int n FROM command_request'))[0].n).toBe(0);
  });

  it('retries acceptance after a failed Cart completion outbox write with no duplicate reservation', async () => {
    const order = await create();
    await confirm(order.uuid);
    await tick();
    jest.spyOn(events, 'checkoutCompleted').mockRejectedValueOnce(new Error('Injected outbox failure'));
    await tick();
    expect((await queries.get(scope(order.uuid))).status).toBe('confirming');
    await tick();
    expect((await queries.get(scope(order.uuid))).status).toBe('ready');
    expect(commerce.reserve.mock.calls[0][0]).toEqual(commerce.reserve.mock.calls[1][0]);
    expect(
      (
        await db.query("SELECT count(*)::int n FROM outbox_event WHERE event_type='order.checkout.completed'")
      )[0].n,
    ).toBe(1);
  });
  async function accepted(paid = false) {
    const order = await create();
    await confirm(order.uuid);
    await tick(2);
    if (paid) {
      const paying = await service.pay({ ...scope(order.uuid), commandId: randomUUID() });
      await tick();
      await paymentResults.observe({
        paymentUuid: paying.paymentUuid,
        orderUuid: order.uuid,
        amount: paying.management.currentTotal,
        currencyCode: 'RUB',
        provider: 'test',
        status: 'succeeded',
        version: '2',
      });
    }
    return adminQueries.detail(order.uuid);
  }

  async function manage(
    uuid: string,
    kind: OrderOperationRow['kind'],
    items: { recordUuid: string; quantity: number }[] = [],
  ) {
    const order = await adminQueries.detail(uuid);
    return admin.execute(
      kind,
      {
        orderUuid: uuid,
        commandId: randomUUID(),
        expectedVersion: order.version,
        actorUuid: randomUUID(),
        reason: 'По просьбе покупателя',
      },
      items,
    );
  }

  async function managementTick(count = 1) {
    for (let i = 0; i < count; i++) {
      await db.query('UPDATE order_operation SET next_attempt_at=now()');
      await managementProcessor.runOnce();
    }
  }

  it('backfills staff actors in existing operation history and cached command responses', async () => {
    const order = await accepted();
    const commandId = randomUUID();
    const input = {
      orderUuid: order.uuid,
      commandId,
      expectedVersion: order.version,
      actorUuid: randomUUID(),
      reason: 'По просьбе покупателя',
    };
    const result = await admin.execute('cancel', input);
    await db.undoLastMigration();
    await db.runMigrations();
    expect((await adminQueries.detail(order.uuid)).operations[0].actorType).toBe('staff');
    expect(await admin.execute('cancel', input)).toEqual(result);
  });

  it('lets the customer cancel an unpaid order once and releases its reservation through the normal processor', async () => {
    const order = await accepted();
    const input = { ...scope(order.uuid), commandId: randomUUID(), expectedVersion: order.version };
    const [first, retry] = await Promise.all([cancellations.cancel(input), cancellations.cancel(input)]);
    expect(first).toEqual(retry);
    expect(first.management.inProcess).toBe(true);
    await expect(service.pay({ ...scope(order.uuid), commandId: randomUUID() })).rejects.toThrow(
      'management',
    );
    await managementTick();
    const result = await adminQueries.detail(order.uuid);
    expect(result.status).toBe('cancelled');
    expect(result.snapshot).toEqual(order.snapshot);
    expect(result.externalUuid).toBe(order.externalUuid);
    expect(result.management).toMatchObject({ currentTotal: '0.00', inProcess: false });
    expect(result.operations).toHaveLength(1);
    expect(result.operations[0]).toMatchObject({
      kind: 'cancel',
      actorType: 'customer',
      actorUuid: fixture.input.ownerUuid,
      reason: 'Отменено покупателем',
    });
    expect(commerce.release).toHaveBeenCalledTimes(1);
    expect(payments.refund).not.toHaveBeenCalled();
    await cancellations.cancel(input);
    await managementTick();
    expect(commerce.release).toHaveBeenCalledTimes(1);
  });

  it('rejects customer cancellation for another owner/shop, stale version, paid or processing order', async () => {
    const order = await accepted();
    const input = { ...scope(order.uuid), commandId: randomUUID(), expectedVersion: order.version };
    for (const mismatch of [{ ownerUuid: randomUUID() }, { shopUuid: randomUUID() }]) {
      await expect(cancellations.cancel({ ...input, ...mismatch })).rejects.toThrow('not found');
    }
    await expect(cancellations.cancel({ ...input, expectedVersion: '1' })).rejects.toThrow('version');
    const processing = await service.pay({ ...scope(order.uuid), commandId: randomUUID() });
    await expect(cancellations.cancel({ ...input, expectedVersion: processing.version })).rejects.toThrow(
      'processing',
    );
    fixture = data();
    const paid = await accepted(true);
    await expect(
      cancellations.cancel({ ...scope(paid.uuid), commandId: randomUUID(), expectedVersion: paid.version }),
    ).rejects.toThrow('unpaid');
    expect((await db.query('SELECT count(*)::int AS count FROM order_operation'))[0].count).toBe(0);
  });

  it('serializes payment against customer cancellation so only one can start', async () => {
    const order = await accepted();
    const results = await Promise.allSettled([
      service.pay({ ...scope(order.uuid), commandId: randomUUID() }),
      cancellations.cancel({ ...scope(order.uuid), commandId: randomUUID(), expectedVersion: order.version }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
  });

  it('cancels ready order once, preserves agreement and rejects stale/concurrent management', async () => {
    const order = await accepted();
    const request = {
      orderUuid: order.uuid,
      commandId: randomUUID(),
      expectedVersion: order.version,
      actorUuid: randomUUID(),
      reason: 'Отмена покупателем',
    };
    const [a, b] = await Promise.all([admin.execute('cancel', request), admin.execute('cancel', request)]);
    expect(a).toEqual(b);
    await expect(admin.execute('cancel', { ...request, commandId: randomUUID() })).rejects.toThrow('version');
    await expect(service.pay({ ...scope(order.uuid), commandId: randomUUID() })).rejects.toThrow(
      'management',
    );
    await managementTick();
    const result = await adminQueries.detail(order.uuid);
    expect(result.status).toBe('cancelled');
    expect(result.management).toMatchObject({ currentTotal: '0.00', paidAmount: '0.00', inProcess: false });
    expect(result.snapshot).toEqual(order.snapshot);
    expect(result.operations).toHaveLength(1);
    expect(commerce.release).toHaveBeenCalledTimes(1);
    const runner = db.createQueryRunner();
    try {
      await expect(new AddOrderExternalUuid1796100000000().down(runner)).rejects.toThrow(
        'public identifiers',
      );
      await expect(new OrderManagement1796000000000().down(runner)).rejects.toThrow('management history');
    } finally {
      await runner.release();
    }
  });

  it('reduces ready quantities and charges only current total without rewriting snapshot', async () => {
    const order = await accepted();
    await manage(order.uuid, 'reduce', [{ recordUuid: fixture.input.items[0].recordUuid, quantity: 1 }]);
    await managementTick();
    const reduced = await adminQueries.detail(order.uuid);
    expect(reduced.management.items[0]).toMatchObject({
      quantity: 1,
      cancelledQuantity: 1,
      subtotal: '125.50',
    });
    expect(reduced.management.currentTotal).toBe('125.50');
    const payment = await service.pay({ ...scope(order.uuid), commandId: randomUUID() });
    await tick();
    expect(payments.start.mock.calls[0][0].amount).toBe('125.50');
    await paymentResults.observe({
      paymentUuid: payment.paymentUuid,
      orderUuid: order.uuid,
      amount: '125.50',
      currencyCode: 'RUB',
      provider: 'test',
      status: 'succeeded',
      version: '2',
    });
    expect((await adminQueries.detail(order.uuid)).management.paidAmount).toBe('125.50');
    expect(reduced.snapshot.itemsTotal).toBe('251.00');
  });

  it('blocks manager corrections while the initial payment outcome is processing', async () => {
    const order = await accepted();
    await service.pay({ ...scope(order.uuid), commandId: randomUUID() });
    await expect(manage(order.uuid, 'cancel')).rejects.toThrow('processing');
    await expect(
      manage(order.uuid, 'reduce', [{ recordUuid: fixture.input.items[0].recordUuid, quantity: 1 }]),
    ).rejects.toThrow('processing');
  });

  it('refunds a paid reduction, records failure as due, and safely retries a new refund', async () => {
    const order = await accepted(true);
    await manage(order.uuid, 'reduce', [{ recordUuid: fixture.input.items[0].recordUuid, quantity: 1 }]);
    await managementTick(2);
    const [operation] = await db.query('SELECT * FROM order_operation WHERE order_uuid=$1', [order.uuid]);
    expect((await adminQueries.detail(order.uuid)).management).toMatchObject({
      currentTotal: '125.50',
      refundPendingAmount: '125.50',
      refundedAmount: '0.00',
    });
    const failed = {
      refundUuid: operation.refund_uuid,
      paymentUuid: order.paymentUuid,
      orderUuid: order.uuid,
      amount: '125.50',
      currencyCode: 'RUB',
      provider: 'test',
      status: 'failed',
      version: '2',
    };
    await refunds.observe(failed);
    await refunds.observe(failed);
    expect((await adminQueries.detail(order.uuid)).management).toMatchObject({
      refundDueAmount: '125.50',
      refundPendingAmount: '0.00',
      inProcess: false,
    });
    await manage(order.uuid, 'refund');
    await managementTick(3);
    expect((await adminQueries.detail(order.uuid)).management).toMatchObject({
      refundedAmount: '125.50',
      refundDueAmount: '0.00',
      inProcess: false,
    });
    await expect(manage(order.uuid, 'refund')).rejects.toThrow('no outstanding');
    expect(payments.refund).toHaveBeenCalledTimes(2);
    expect(payments.refund.mock.calls[0][0].refundUuid).not.toBe(payments.refund.mock.calls[1][0].refundUuid);
  });

  it('settles accepted/refused units at fulfillment, then separates return refund from physical restock', async () => {
    const order = await accepted(true),
      recordUuid = fixture.input.items[0].recordUuid;
    await manage(order.uuid, 'fulfill', [{ recordUuid, quantity: 1 }]);
    await managementTick(3);
    expect(commerce.settle.mock.calls[0][0].items).toEqual([
      { recordUuid, acceptedQuantity: 1, releasedQuantity: 1 },
    ]);
    const completed = await adminQueries.detail(order.uuid);
    expect(completed.status).toBe('completed');
    expect(completed.management).toMatchObject({ currentTotal: '125.50', refundedAmount: '125.50' });
    await manage(order.uuid, 'return', [{ recordUuid, quantity: 1 }]);
    await managementTick(3);
    const returned = await adminQueries.detail(order.uuid);
    expect(returned.management).toMatchObject({ currentTotal: '0.00', refundedAmount: '251.00' });
    expect(returned.management.items[0]).toMatchObject({
      returnedQuantity: 1,
      restockedQuantity: 0,
      subtotal: '0.00',
    });
    expect(commerce.restock).not.toHaveBeenCalled();
    await expect(manage(order.uuid, 'return', [{ recordUuid, quantity: 1 }])).rejects.toThrow('exceeds');
    await manage(order.uuid, 'restock', [{ recordUuid, quantity: 1 }]);
    await managementTick();
    expect(commerce.restock).toHaveBeenCalledTimes(1);
    await expect(manage(order.uuid, 'restock', [{ recordUuid, quantity: 1 }])).rejects.toThrow('exceeds');
    expect((await queries.get(scope(order.uuid))).snapshot).toEqual(order.snapshot);
  });

  it('retries unknown Store effects using the same operation command and recovers expired claims', async () => {
    const order = await accepted();
    await manage(order.uuid, 'reduce', [{ recordUuid: fixture.input.items[0].recordUuid, quantity: 1 }]);
    commerce.releaseItems.mockRejectedValueOnce(new BadGatewayException('Unknown outcome'));
    await managementTick();
    expect((await adminQueries.detail(order.uuid)).management).toMatchObject({
      currentTotal: '251.00',
      inProcess: true,
    });
    await managementTick();
    expect(commerce.releaseItems.mock.calls[0][0]).toEqual(commerce.releaseItems.mock.calls[1][0]);
    expect((await adminQueries.detail(order.uuid)).management).toMatchObject({
      currentTotal: '125.50',
      inProcess: false,
    });
  });

  it('reindexes existing orders without matching technical IDs or product snapshots', async () => {
    await rollbackThrough('LimitOrderSearchFields1796200000000');
    const rows = [
      { uuid: randomUUID(), externalUuid: '41JY-7W9A', ownerUuid: randomUUID(), cartUuid: randomUUID() },
      {
        uuid: '41000000-0000-4000-8000-000000000001',
        externalUuid: 'Y3CT-M91H',
        ownerUuid: '41000000-0000-4000-8000-000000000002',
        cartUuid: '41000000-0000-4000-8000-000000000003',
      },
    ];
    for (const row of rows) {
      const snapshot = {
        ...fixture.snapshot,
        ownerUuid: row.ownerUuid,
        cartUuid: row.cartUuid,
        items: fixture.snapshot.items.map((item) => ({
          ...item,
          productName: 'Товар 41',
          article: '41-SKU',
        })),
      };
      await db.query(
        `INSERT INTO orders(uuid,external_uuid,owner_uuid,shop_uuid,cart_uuid,checkout_uuid,reservation_uuid,snapshot,command_ids)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'{}')`,
        [
          row.uuid,
          row.externalUuid,
          row.ownerUuid,
          fixture.input.shopUuid,
          row.cartUuid,
          randomUUID(),
          randomUUID(),
          JSON.stringify(snapshot),
        ],
      );
    }
    expect((await adminQueries.list({ limit: 50, search: '41' })).items).toHaveLength(2);
    const before = await db.query("SELECT to_jsonb(o)-'search_vector' AS value FROM orders o ORDER BY uuid");
    await db.runMigrations();
    expect(await db.query("SELECT to_jsonb(o)-'search_vector' AS value FROM orders o ORDER BY uuid")).toEqual(
      before,
    );
    for (const search of ['41', '41jy-7w9a', '41jy7w9a']) {
      const page = await adminQueries.list({ limit: 50, search });
      expect(page.items.map((item) => item.externalUuid)).toEqual(['41JY-7W9A']);
    }
    expect((await adminQueries.list({ limit: 50, search: 'Товар' })).items).toHaveLength(0);
  });

  it('keeps email and phone searchable', async () => {
    const order = await accepted();
    for (const search of ['buyer', 'buyer@example.org', '+79991234567', '79991234567']) {
      expect((await adminQueries.list({ limit: 50, search })).items.map((item) => item.uuid)).toEqual([
        order.uuid,
      ]);
    }
  });

  it('paginates admin orders using signed cursor with filter binding and supports indexed text search', async () => {
    const first = await accepted();
    fixture = data();
    const second = await accepted();
    const page = await adminQueries.list({ limit: 1 });
    expect(page.items).toHaveLength(1);
    expect(page.meta.nextToken).not.toBeNull();
    const next = await adminQueries.list({ limit: 1, nextToken: page.meta.nextToken! });
    expect(next.items).toHaveLength(1);
    expect(next.items[0].uuid).not.toBe(page.items[0].uuid);
    await expect(
      adminQueries.list({ limit: 1, nextToken: page.meta.nextToken!, status: OrderStatus.PAID }),
    ).rejects.toThrow();
    const search = await adminQueries.list({ limit: 50, search: 'buyer' });
    expect(search.items).toHaveLength(2);
    const scoped = await adminQueries.list({ limit: 50, shopUuid: first.snapshot.shop.uuid });
    expect(scoped.items.map((item) => item.uuid)).toEqual([first.uuid]);
    expect(new Set([first.uuid, second.uuid]).size).toBe(2);
  });
  it('reclaims an abandoned manager lease and ignores its superseded acknowledgement', async () => {
    const order = await accepted();
    await manage(order.uuid, 'reduce', [{ recordUuid: fixture.input.items[0].recordUuid, quantity: 1 }]);
    const old = (await managementWork.claim())!;
    await db.query("UPDATE order_operation SET lease_until=now()-interval '1 second' WHERE uuid=$1", [
      old.uuid,
    ]);
    const current = (await managementWork.claim())!;
    await managementWork.stockApplied(old);
    expect((await adminQueries.detail(order.uuid)).management.currentTotal).toBe('251.00');
    await managementWork.retry(current);
    await managementTick();
    expect((await adminQueries.detail(order.uuid)).management).toMatchObject({
      currentTotal: '125.50',
      inProcess: false,
    });
  });
  it('does not apply a stock correction until Store returns a validated successful result', async () => {
    const order = await accepted();
    await manage(order.uuid, 'reduce', [{ recordUuid: fixture.input.items[0].recordUuid, quantity: 1 }]);
    commerce.releaseItems.mockResolvedValueOnce(undefined);
    await managementTick();
    expect((await adminQueries.detail(order.uuid)).management).toMatchObject({
      currentTotal: '251.00',
      inProcess: true,
    });
    await managementTick();
    expect((await adminQueries.detail(order.uuid)).management).toMatchObject({
      currentTotal: '125.50',
      inProcess: false,
    });
  });
});
