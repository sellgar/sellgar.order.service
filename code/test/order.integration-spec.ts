import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

import { BadGatewayException, ConflictException } from '@nestjs/common';
import { OutboxWriter } from '@sellgar/outbox';
import { CursorPagination } from '@sellgar/pagination';
import { DataSource } from 'typeorm';

import { IdentityProjectionRepository } from '../src/integration/identity/identity-projection.repository';

import { AddOrderPhone1795900000000 } from '../src/database/migrations/1795900000000-add-order-phone';
import { OrderManagement1796000000000 } from '../src/database/migrations/1796000000000-order-management';
import { OrderQuantityAdjustment1796400000000 } from '../src/database/migrations/1796400000000-order-quantity-adjustment';
import { AddOrderExternalUuid1796100000000 } from '../src/database/migrations/1796100000000-add-order-external-uuid';
import { OrderDatabaseOptions } from '../src/database/order-database.options';
import { CommerceGateway } from '../src/integration/commerce/commerce.gateway';
import { OrderEventsRepository } from '../src/integration/outbox/order-events.repository';
import { ORDER_OUTBOX_OPTIONS } from '../src/integration/outbox/order-outbox.options';
import { PaymentResultService } from '../src/integration/payment/payment-result.service';
import { PaymentGateway } from '../src/integration/payment/payment.gateway';
import { RefundResultService } from '../src/integration/payment/refund-result.service';
import { OrderRow } from '../src/order/entity/order-row.entity';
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
    adjust: jest.fn(),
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
          imageUuid: null as string | null,
          imagePath: null as string | null,
          imageSource: null as 's3' | 'external' | null,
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
  const payRequest = async (uuid: string) => ({
    ...scope(uuid),
    commandId: randomUUID(),
    expectedVersion: (await queries.get(scope(uuid))).version,
  });
  const pay = async (uuid: string) => service.pay(await payRequest(uuid));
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

  const customerUuids = new Set<string>();

  async function migrate() {
    // Old migration fixtures are loaded before the relational projection exists.
    // Bootstrap their known source accounts before enabling the mandatory FK.
    const legacyDatabase = await new DataSource({
      ...db.options,
      migrations: db.migrations
        .filter(
          (migration) =>
            !['RelationalIdentityProjections1797190000000', 'RemoveIdentityLoginData1797200000000'].includes(
              migration.name ?? '',
            ),
        )
        .map((migration) => migration.constructor),
    }).initialize();
    try {
      await legacyDatabase.runMigrations();
      const [legacy] = await db.query("SELECT to_regclass('identity_subject_snapshot') name");
      if (legacy.name)
        for (const uuid of customerUuids)
          await db.query(
            `INSERT INTO identity_subject_snapshot(realm,uuid,source_version,payload)
        VALUES('customer',$1::uuid,1,jsonb_build_object('uuid',($1::uuid)::text,'realm','customer','version','1','status','active')) ON CONFLICT DO NOTHING`,
            [uuid],
          );
    } finally {
      await legacyDatabase.destroy();
    }
    await db.runMigrations();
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
    const options = OrderDatabaseOptions.create({ ...env, ORDER_DATABASE_SCHEMA: schema });
    const metadata = await new DataSource(options).initialize();
    const historicalMigrations = metadata.migrations
      .filter((migration) => migration.constructor.name !== 'OrderImageLocations1798766404000')
      .map((migration) => migration.constructor);
    await metadata.destroy();
    // Irreversible image backfill is tested separately; this suite exercises historical up/down flows.
    db = await new DataSource({ ...options, migrations: historicalMigrations }).initialize();
    await migrate();
    await db.undoLastMigration();
    await migrate();
    events = new OrderEventsRepository(new OutboxWriter(ORDER_OUTBOX_OPTIONS));
    queries = new OrderQueryRepository(db);
    adminQueries = new OrderAdminQueryRepository(
      db,
      queries,
      new CursorPagination('test-order-pagination-secret-at-least-32-chars'),
      new IdentityProjectionRepository(db),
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
    customerUuids.add(fixture.input.ownerUuid);
    await db.query(
      `INSERT INTO customer_account_snapshot(uuid,source_version,status)
      VALUES($1,1,'active') ON CONFLICT(uuid) DO NOTHING`,
      [fixture.input.ownerUuid],
    );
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
    commerce.adjust.mockImplementation(async (input) => ({
      uuid: input.reservationUuid,
      orderUuid: input.orderUuid,
      shopUuid: input.shopUuid,
      status: input.items.some((item: { quantity: number }) => item.quantity > 0) ? 'active' : 'released',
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

  it('does not preview or create an order before its customer projection arrives', async () => {
    await expect(
      service.createDraft({ ...fixture.input, commandId: randomUUID(), ownerUuid: randomUUID() }),
    ).rejects.toThrow('Customer projection is not synchronized');
    expect(commerce.preview).not.toHaveBeenCalled();
    expect(await db.query('SELECT uuid FROM orders')).toHaveLength(0);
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
    await migrate();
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

  it('freezes the supplied image path in JSONB without consulting mutable projections on reads', async () => {
    const imageUuid = randomUUID();
    const path = `images/${imageUuid}.webp`;
    fixture.snapshot.items[0].imageUuid = imageUuid;
    fixture.snapshot.items[0].imagePath = path;
    fixture.snapshot.items[0].imageSource = 's3';
    const order = await create();
    const [{ snapshot }] = await db.query('SELECT snapshot FROM orders WHERE uuid=$1', [order.uuid]);
    expect(snapshot.items[0].imagePath).toBe(path);
    fixture.snapshot.items[0].imageUuid = randomUUID();
    fixture.snapshot.items[0].imagePath = `images/${fixture.snapshot.items[0].imageUuid}.webp`;
    commerce.preview.mockClear();
    expect((await queries.get(scope(order.uuid))).snapshot.items[0].imagePath).toBe(path);
    expect(commerce.preview).not.toHaveBeenCalled();
    await expect(
      db.query("UPDATE orders SET snapshot=jsonb_set(snapshot,'{items,0,imagePath}','null') WHERE uuid=$1", [
        order.uuid,
      ]),
    ).rejects.toThrow('immutable');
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
    await migrate();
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
    expect((await pay(order.uuid)).status).toBe('processing');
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
    const input = await payRequest(order.uuid);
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
    const payment = await pay(order.uuid);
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
    const retry = await pay(order.uuid);
    expect(retry.paymentUuid).not.toBe(payment.paymentUuid);
    await paymentResults.observe(failed);
    expect((await queries.get(scope(order.uuid))).version).toBe(retry.version);
  });

  it('does not pay an expired ready invoice or accept a mismatched monetary result', async () => {
    const order = await create();
    await confirm(order.uuid);
    await tick(2);
    const payment = await pay(order.uuid);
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
    await expect(pay(order.uuid)).rejects.toThrow('deadline');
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
      const paying = await pay(order.uuid);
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
    await rollbackThrough('OrderOperationActorType1796300000000');
    await migrate();
    expect((await adminQueries.detail(order.uuid)).operations[0].actorType).toBe('staff');
    expect(await admin.execute('cancel', input)).toEqual(result);
  });

  it('lets the customer cancel an unpaid order once and releases its reservation through the normal processor', async () => {
    const order = await accepted();
    const input = { ...scope(order.uuid), commandId: randomUUID(), expectedVersion: order.version };
    const [first, retry] = await Promise.all([cancellations.cancel(input), cancellations.cancel(input)]);
    expect(first).toEqual(retry);
    expect(first.management.inProcess).toBe(true);
    await expect(pay(order.uuid)).rejects.toThrow('management');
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
    const processing = await pay(order.uuid);
    await expect(cancellations.cancel({ ...input, expectedVersion: processing.version })).rejects.toThrow(
      'processing',
    );
    // Finish this order's queued payment start before preparing another order.
    await tick();
    fixture = data();
    customerUuids.add(fixture.input.ownerUuid);
    await db.query(
      `INSERT INTO customer_account_snapshot(uuid,source_version,status)
      VALUES($1,1,'active') ON CONFLICT(uuid) DO NOTHING`,
      [fixture.input.ownerUuid],
    );
    const paid = await accepted(true);
    await expect(
      cancellations.cancel({ ...scope(paid.uuid), commandId: randomUUID(), expectedVersion: paid.version }),
    ).rejects.toThrow('unpaid');
    expect((await db.query('SELECT count(*)::int AS count FROM order_operation'))[0].count).toBe(0);
  });

  it('serializes payment against customer cancellation so only one can start', async () => {
    const order = await accepted();
    const results = await Promise.allSettled([
      pay(order.uuid),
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
    await expect(pay(order.uuid)).rejects.toThrow('management');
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

  it('adjusts ready quantities and charges only current total without rewriting snapshot', async () => {
    const order = await accepted();
    await manage(order.uuid, 'adjust', [{ recordUuid: fixture.input.items[0].recordUuid, quantity: 1 }]);
    await managementTick();
    const reduced = await adminQueries.detail(order.uuid);
    expect(reduced.management.items[0]).toMatchObject({
      quantity: 1,
      cancelledQuantity: 1,
      subtotal: '125.50',
    });
    expect(reduced.management.currentTotal).toBe('125.50');
    const payment = await pay(order.uuid);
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
    await pay(order.uuid);
    await expect(manage(order.uuid, 'cancel')).rejects.toThrow('processing');
    await expect(
      manage(order.uuid, 'adjust', [{ recordUuid: fixture.input.items[0].recordUuid, quantity: 3 }]),
    ).rejects.toThrow('processing');
    await expect(
      manage(order.uuid, 'reduce', [{ recordUuid: fixture.input.items[0].recordUuid, quantity: 1 }]),
    ).rejects.toThrow('processing');
  });

  it('adjusts up and down, pays the agreed total, and settles cumulative stock with exact refunds', async () => {
    const order = await accepted(),
      recordUuid = fixture.input.items[0].recordUuid;
    for (const quantity of [5, 1, 4]) {
      await manage(order.uuid, 'adjust', [{ recordUuid, quantity }]);
      await managementTick();
    }
    const adjusted = await adminQueries.detail(order.uuid);
    expect(adjusted.snapshot).toEqual(order.snapshot);
    expect(adjusted.management).toMatchObject({
      currentTotal: '502.00',
      paidAmount: '0.00',
      items: [{ quantity: 4, cancelledQuantity: 4, subtotal: '502.00' }],
    });
    expect(commerce.adjust.mock.calls.map(([request]) => request.items)).toEqual([
      [{ recordUuid, quantity: 5 }],
      [{ recordUuid, quantity: 1 }],
      [{ recordUuid, quantity: 4 }],
    ]);
    const payment = await pay(order.uuid);
    await tick();
    expect(payments.start.mock.calls[0][0].amount).toBe('502.00');
    await paymentResults.observe({
      paymentUuid: payment.paymentUuid,
      orderUuid: order.uuid,
      amount: '502.00',
      currencyCode: 'RUB',
      provider: 'test',
      status: 'succeeded',
      version: '2',
    });
    await expect(manage(order.uuid, 'adjust', [{ recordUuid, quantity: 5 }])).rejects.toThrow(
      'not available',
    );
    await manage(order.uuid, 'fulfill', [{ recordUuid, quantity: 3 }]);
    await managementTick(3);
    expect(commerce.settle.mock.calls[0][0].items).toEqual([
      { recordUuid, acceptedQuantity: 3, releasedQuantity: 5 },
    ]);
    expect((await adminQueries.detail(order.uuid)).management).toMatchObject({
      currentTotal: '376.50',
      paidAmount: '502.00',
      refundedAmount: '125.50',
    });
    await manage(order.uuid, 'return', [{ recordUuid, quantity: 2 }]);
    await managementTick(3);
    expect(commerce.restock).not.toHaveBeenCalled();
    await manage(order.uuid, 'restock', [{ recordUuid, quantity: 2 }]);
    await managementTick();
    const returned = await adminQueries.detail(order.uuid);
    expect(returned.snapshot).toEqual(order.snapshot);
    expect(returned.status).toBe('partially_returned');
    expect(returned.management).toMatchObject({
      currentTotal: '125.50',
      refundedAmount: '376.50',
      refundDueAmount: '0.00',
      items: [{ quantity: 3, cancelledQuantity: 5, returnedQuantity: 2, restockedQuantity: 2 }],
    });
  });

  it('renews the deadline only after a successful adjustment and never on unknown results or command replay', async () => {
    const order = await accepted(),
      recordUuid = fixture.input.items[0].recordUuid;
    await db.query("UPDATE orders SET payment_due_at=now()+interval '1 hour' WHERE uuid=$1", [order.uuid]);
    const before = await adminQueries.detail(order.uuid);
    const command = {
      orderUuid: order.uuid,
      commandId: randomUUID(),
      expectedVersion: before.version,
      actorUuid: randomUUID(),
      reason: 'Увеличить неоплаченный заказ',
    };
    const targets = [{ recordUuid, quantity: 3 }];
    commerce.adjust.mockRejectedValueOnce(new BadGatewayException('Unknown Store result'));
    const scheduled = await admin.execute('adjust', command, targets);
    expect(scheduled.paymentDueAt).toBe(before.paymentDueAt);
    await managementTick();
    const unknown = await adminQueries.detail(order.uuid);
    expect(unknown.paymentDueAt).toBe(before.paymentDueAt);
    expect(unknown.management).toMatchObject({ currentTotal: '251.00', inProcess: true });
    await db.query("UPDATE orders SET payment_due_at=now()-interval '1 second' WHERE uuid=$1", [order.uuid]);
    await processor.runOnce();
    expect((await adminQueries.detail(order.uuid)).status).toBe('ready');
    const completedAt = Date.now();
    await managementTick();
    const adjusted = await adminQueries.detail(order.uuid);
    expect(Date.parse(adjusted.paymentDueAt!) - completedAt).toBeGreaterThanOrEqual(86400000 - 1000);
    expect(Date.parse(adjusted.paymentDueAt!) - completedAt).toBeLessThan(86400000 + 5000);
    expect(commerce.adjust.mock.calls[0][0]).toEqual(commerce.adjust.mock.calls[1][0]);
    expect(await admin.execute('adjust', command, targets)).toEqual(scheduled);
    await managementTick();
    expect((await adminQueries.detail(order.uuid)).paymentDueAt).toBe(adjusted.paymentDueAt);
    expect(commerce.adjust).toHaveBeenCalledTimes(2);
    expect((await db.query('SELECT count(*)::int n FROM order_operation'))[0].n).toBe(1);
  });

  it('keeps the previous quantities and deadline on shortage, and rejects no-op or incomplete adjustment', async () => {
    const order = await accepted(),
      recordUuid = fixture.input.items[0].recordUuid;
    await expect(manage(order.uuid, 'reduce', [{ recordUuid, quantity: 1 }])).rejects.toThrow(
      'not available',
    );
    await expect(manage(order.uuid, 'adjust', [{ recordUuid, quantity: 2 }])).rejects.toThrow('No order');
    await expect(manage(order.uuid, 'adjust', [])).rejects.toThrow('every order line');
    expect(await adminQueries.detail(order.uuid)).toEqual(order);
    expect(commerce.adjust).not.toHaveBeenCalled();
    commerce.adjust.mockRejectedValueOnce(new ConflictException('Insufficient stock'));
    await manage(order.uuid, 'adjust', [{ recordUuid, quantity: 5 }]);
    await managementTick();
    const failed = await adminQueries.detail(order.uuid);
    expect(failed.paymentDueAt).toBe(order.paymentDueAt);
    expect(failed.management).toEqual(order.management);
    expect(failed.operations[0]).toMatchObject({
      kind: 'adjust',
      status: 'failed',
      failureCode: 'stock_rejected',
    });
    expect(payments.start).not.toHaveBeenCalled();
  });

  it('rejects expired adjustments, cancels all-zero targets without renewal, and preserves adjustment history on rollback', async () => {
    const order = await accepted(),
      recordUuid = fixture.input.items[0].recordUuid;
    await db.query("UPDATE orders SET payment_due_at=now()-interval '1 second' WHERE uuid=$1", [order.uuid]);
    await expect(manage(order.uuid, 'adjust', [{ recordUuid, quantity: 3 }])).rejects.toThrow('deadline');
    await db.query("UPDATE orders SET payment_due_at=now()+interval '1 hour' WHERE uuid=$1", [order.uuid]);
    const before = await adminQueries.detail(order.uuid);
    await manage(order.uuid, 'adjust', [{ recordUuid, quantity: 0 }]);
    await managementTick();
    const cancelled = await adminQueries.detail(order.uuid);
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.paymentDueAt).toBe(before.paymentDueAt);
    expect(cancelled.management).toMatchObject({ currentTotal: '0.00', inProcess: false });
    expect(commerce.adjust.mock.calls[0][0].items).toEqual([{ recordUuid, quantity: 0 }]);
    expect(commerce.release).not.toHaveBeenCalled();
    const runner = db.createQueryRunner();
    try {
      await expect(new OrderQuantityAdjustment1796400000000().down(runner)).rejects.toThrow(
        'adjustment history',
      );
    } finally {
      await runner.release();
    }
  });

  it('checks the payment version under the order lock and binds it to payment command identity', async () => {
    const order = await accepted(),
      stale = await payRequest(order.uuid);
    const recordUuid = fixture.input.items[0].recordUuid;
    await manage(order.uuid, 'adjust', [{ recordUuid, quantity: 3 }]);
    await managementTick();
    await expect(service.pay(stale)).rejects.toThrow('version conflict');
    expect((await adminQueries.detail(order.uuid)).status).toBe('ready');
    const current = await payRequest(order.uuid);
    const processing = await service.pay(current);
    expect(await service.pay(current)).toEqual(processing);
    await expect(service.pay({ ...current, expectedVersion: stale.expectedVersion })).rejects.toThrow(
      'another request',
    );
    expect(
      (await db.query("SELECT count(*)::int n FROM command_request WHERE command_type='order.pay'"))[0].n,
    ).toBe(1);
  });

  it('replays and completes an already accepted legacy ready reduction without planning a new one', async () => {
    const order = await accepted(),
      recordUuid = fixture.input.items[0].recordUuid;
    const input = {
      orderUuid: order.uuid,
      commandId: randomUUID(),
      expectedVersion: order.version,
      actorUuid: randomUUID(),
      reason: 'Уменьшение, принятое предыдущей версией',
    };
    const items = [{ recordUuid, quantity: 1 }];
    const acceptedBeforeUpgrade = await new OrderCommandRepository(db).execute(
      'order.admin.reduce',
      input.commandId,
      { ...input, items },
      async (manager) => {
        const [row]: OrderRow[] = await manager.query('SELECT * FROM orders WHERE uuid=$1 FOR UPDATE', [
          order.uuid,
        ]);
        await new OrderOperationRepository(events).schedule(
          manager,
          row,
          {
            items,
            total: '125.50',
            amount: '0.00',
            status: OrderStatus.READY,
            nextItems: row.item_state.map((line) => ({ ...line, quantity: 1, cancelledQuantity: 1 })),
          },
          { ...input, kind: 'reduce', actorType: 'staff' },
        );
        return adminQueries.detail(order.uuid, manager);
      },
    );
    expect(await admin.execute('reduce', input, items)).toEqual(acceptedBeforeUpgrade);
    await managementTick();
    const reduced = await adminQueries.detail(order.uuid);
    expect(reduced.management).toMatchObject({ currentTotal: '125.50', inProcess: false });
    expect(reduced.paymentDueAt).toBe(order.paymentDueAt);
    expect(commerce.releaseItems).toHaveBeenCalledTimes(1);
    expect(await admin.execute('reduce', input, items)).toEqual(acceptedBeforeUpgrade);
    await expect(manage(order.uuid, 'reduce', items)).rejects.toThrow('not available');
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
    await managementTick();
    expect((await adminQueries.detail(order.uuid)).status).toBe('returned');
    expect((await adminQueries.detail(order.uuid)).management.refundPendingAmount).toBe('125.50');
    await managementTick(2);
    const returned = await adminQueries.detail(order.uuid);
    expect(returned.status).toBe('returned');
    expect(returned.management).toMatchObject({ currentTotal: '0.00', refundedAmount: '251.00' });
    expect(returned.management.items[0]).toMatchObject({
      returnedQuantity: 1,
      restockedQuantity: 0,
      subtotal: '0.00',
    });
    expect(commerce.restock).not.toHaveBeenCalled();
    await expect(manage(order.uuid, 'return', [{ recordUuid, quantity: 1 }])).rejects.toThrow(
      'not available',
    );
    await manage(order.uuid, 'restock', [{ recordUuid, quantity: 1 }]);
    await managementTick();
    expect(commerce.restock).toHaveBeenCalledTimes(1);
    await expect(manage(order.uuid, 'restock', [{ recordUuid, quantity: 1 }])).rejects.toThrow('exceeds');
    expect((await queries.get(scope(order.uuid))).snapshot).toEqual(order.snapshot);
  });

  it('persists partial and full return before refund, preserves the status after a failed refund and permits retry/restock', async () => {
    const order = await accepted(true);
    const recordUuid = fixture.input.items[0].recordUuid;
    await manage(order.uuid, 'fulfill', [{ recordUuid, quantity: 2 }]);
    await managementTick();
    const fulfilled = await adminQueries.detail(order.uuid);
    const input = {
      orderUuid: order.uuid,
      commandId: randomUUID(),
      expectedVersion: fulfilled.version,
      actorUuid: randomUUID(),
      reason: 'Возврат покупателя',
    };
    const items = [{ recordUuid, quantity: 1 }];
    await admin.execute('return', input, items);
    await admin.execute('return', input, items);
    await managementTick();
    const partial = await adminQueries.detail(order.uuid);
    expect(partial.status).toBe('partially_returned');
    expect(partial.management).toMatchObject({
      currentTotal: '125.50',
      refundPendingAmount: '125.50',
      refundedAmount: '0.00',
    });
    expect(partial.management.items[0].returnedQuantity).toBe(1);
    expect(
      (await adminQueries.list({ limit: 50, status: OrderStatus.PARTIALLY_RETURNED })).items.map(
        (item) => item.uuid,
      ),
    ).toEqual([order.uuid]);
    expect((await queries.get(scope(order.uuid))).status).toBe('partially_returned');
    const [event] = await db.query(
      "SELECT payload FROM outbox_event WHERE payload->>'orderUuid'=$1::text ORDER BY (payload->>'version')::bigint DESC LIMIT 1",
      [order.uuid],
    );
    expect(event.payload.status).toBe('partially_returned');
    await managementTick(2);
    await manage(order.uuid, 'return', [{ recordUuid, quantity: 1 }]);
    await managementTick(2);
    const full = await adminQueries.detail(order.uuid);
    expect(full.status).toBe('returned');
    const [operation] = await db.query(
      "SELECT * FROM order_operation WHERE order_uuid=$1 AND status='processing'",
      [order.uuid],
    );
    await refunds.observe({
      refundUuid: operation.refund_uuid,
      paymentUuid: order.paymentUuid,
      orderUuid: order.uuid,
      amount: '125.50',
      currencyCode: 'RUB',
      provider: 'test',
      status: 'failed',
      version: '2',
    });
    expect((await adminQueries.detail(order.uuid)).status).toBe('returned');
    await manage(order.uuid, 'refund');
    await managementTick(3);
    await manage(order.uuid, 'restock', [{ recordUuid, quantity: 2 }]);
    await managementTick();
    const restocked = await adminQueries.detail(order.uuid);
    expect(restocked.status).toBe('returned');
    expect(restocked.management).toMatchObject({ refundedAmount: '251.00', refundDueAmount: '0.00' });
    expect(restocked.management.items[0]).toMatchObject({ returnedQuantity: 2, restockedQuantity: 2 });
    expect(
      (await adminQueries.list({ limit: 50, status: OrderStatus.RETURNED })).items.map((item) => item.uuid),
    ).toEqual([order.uuid]);
    expect((await adminQueries.list({ limit: 50, status: OrderStatus.COMPLETED })).items).toHaveLength(0);
    expect(restocked.snapshot).toEqual(order.snapshot);
  });

  it.each([1, 2])(
    'migrates existing returns of %s units and pending plans without changing agreement or money',
    async (quantity) => {
      const order = await accepted(true);
      const recordUuid = fixture.input.items[0].recordUuid;
      await manage(order.uuid, 'fulfill', [{ recordUuid, quantity: 2 }]);
      await managementTick();
      await manage(order.uuid, 'return', [{ recordUuid, quantity }]);
      await managementTick();
      const before = await adminQueries.detail(order.uuid);
      await rollbackThrough('OrderReturnStatus1796500000000');
      expect((await queries.get(scope(order.uuid))).status).toBe('completed');
      expect(
        (await db.query("SELECT next_status FROM order_operation WHERE status='processing'"))[0].next_status,
      ).toBe('completed');
      await migrate();
      const after = await adminQueries.detail(order.uuid);
      expect(after.status).toBe(quantity === 2 ? 'returned' : 'partially_returned');
      expect(after.management).toEqual(before.management);
      expect(after.snapshot).toEqual(before.snapshot);
      expect(
        (await db.query("SELECT next_status FROM order_operation WHERE status='processing'"))[0].next_status,
      ).toBe(after.status);
      await managementTick(2);
      expect((await adminQueries.detail(order.uuid)).status).toBe(after.status);
    },
  );

  it('migrates a saved return plan before its stock step and keeps unrelated completed orders unchanged', async () => {
    const order = await accepted(true);
    const recordUuid = fixture.input.items[0].recordUuid;
    await manage(order.uuid, 'fulfill', [{ recordUuid, quantity: 2 }]);
    await managementTick();
    const before = await adminQueries.detail(order.uuid);
    await db.undoLastMigration();
    await migrate();
    expect(await adminQueries.detail(order.uuid)).toEqual(before);
    await manage(order.uuid, 'return', [{ recordUuid, quantity: 2 }]);
    await rollbackThrough('OrderReturnStatus1796500000000');
    await migrate();
    expect((await adminQueries.detail(order.uuid)).status).toBe('completed');
    expect(
      (await db.query("SELECT next_status FROM order_operation WHERE status='processing'"))[0].next_status,
    ).toBe('returned');
    await managementTick();
    expect((await adminQueries.detail(order.uuid)).status).toBe('returned');
    await managementTick(2);
    expect((await adminQueries.detail(order.uuid)).status).toBe('returned');
  });

  it('retries unknown Store effects using the same operation command and recovers expired claims', async () => {
    const order = await accepted();
    await manage(order.uuid, 'adjust', [{ recordUuid: fixture.input.items[0].recordUuid, quantity: 1 }]);
    commerce.adjust.mockRejectedValueOnce(new BadGatewayException('Unknown outcome'));
    await managementTick();
    expect((await adminQueries.detail(order.uuid)).management).toMatchObject({
      currentTotal: '251.00',
      inProcess: true,
    });
    await managementTick();
    expect(commerce.adjust.mock.calls[0][0]).toEqual(commerce.adjust.mock.calls[1][0]);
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
      customerUuids.add(row.ownerUuid);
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
    expect(
      await db.query("SELECT uuid FROM orders WHERE search_vector @@ to_tsquery('simple','41:*')"),
    ).toHaveLength(2);
    const before = await db.query("SELECT to_jsonb(o)-'search_vector' AS value FROM orders o ORDER BY uuid");
    await migrate();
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
    customerUuids.add(fixture.input.ownerUuid);
    await db.query(
      `INSERT INTO customer_account_snapshot(uuid,source_version,status)
      VALUES($1,1,'active') ON CONFLICT(uuid) DO NOTHING`,
      [fixture.input.ownerUuid],
    );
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
    await manage(order.uuid, 'adjust', [{ recordUuid: fixture.input.items[0].recordUuid, quantity: 1 }]);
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
    await manage(order.uuid, 'adjust', [{ recordUuid: fixture.input.items[0].recordUuid, quantity: 1 }]);
    commerce.adjust.mockResolvedValueOnce(undefined);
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
