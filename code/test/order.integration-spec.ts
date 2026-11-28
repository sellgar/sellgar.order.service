import 'reflect-metadata';

import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { parseEnv } from 'node:util';

import { BadGatewayException, ConflictException } from '@nestjs/common';
import { OutboxWriter } from '@sellgar/outbox';
import { DataSource } from 'typeorm';

import { OrderDatabaseOptions } from '../src/database/order-database.options';
import { CommerceGateway } from '../src/integration/commerce/commerce.gateway';
import { OrderEventsRepository } from '../src/integration/outbox/order-events.repository';
import { ORDER_OUTBOX_OPTIONS } from '../src/integration/outbox/order-outbox.options';
import { PaymentGateway } from '../src/integration/payment/payment.gateway';
import { PaymentResultService } from '../src/integration/payment/payment-result.service';
import { OrderCommandRepository } from '../src/order/repository/order-command.repository';
import { OrderQueryRepository } from '../src/order/repository/order-query.repository';
import { OrderWorkRepository } from '../src/order/repository/order-work.repository';
import { OrderProcessorService } from '../src/order/service/order-processor.service';
import { OrderSnapshotFactory } from '../src/order/service/order-snapshot.factory';
import { OrderStateMachine } from '../src/order/service/order-state-machine';
import { OrderService } from '../src/order/service/order.service';
import { OrderEvent } from '../src/order/enum/order-event.enum';
import { OrderStep } from '../src/order/enum/order-step.enum';

describe('Order agreements and acceptance in PostgreSQL', () => {
  const schema = `order_test_${randomUUID().replace(/-/g, '')}`;
  let db: DataSource;
  let service: OrderService;
  let queries: OrderQueryRepository;
  let events: OrderEventsRepository;
  let work: OrderWorkRepository;
  let processor: OrderProcessorService;
  let paymentResults: PaymentResultService;
  const payments = { start: jest.fn() };
  let fixture: ReturnType<typeof data>;
  const commerce = {
    preview: jest.fn(),
    prepare: jest.fn(),
    cancel: jest.fn(),
    reserve: jest.fn(),
    release: jest.fn(),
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
    service.confirm({ ...scope(uuid), commandId: randomUUID(), email: 'buyer@example.org', phone: '+79991234567' });
  const retryNow = async () => {
    await db.query('UPDATE orders SET next_attempt_at=now()');
  };
  const tick = async (count = 1) => {
    for (let i = 0; i < count; i++) {
      await retryNow();
      await processor.runOnce();
    }
  };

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
    db = await new DataSource(OrderDatabaseOptions.create({ ...env, ORDER_DATABASE_SCHEMA: schema })).initialize();
    await db.runMigrations();
    await db.undoLastMigration();
    await db.runMigrations();
    events = new OrderEventsRepository(new OutboxWriter(ORDER_OUTBOX_OPTIONS));
    queries = new OrderQueryRepository(db);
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
    payments.start.mockReset().mockImplementation(async (input) => ({
      uuid: input.paymentUuid,
      orderUuid: input.orderUuid,
      amount: input.amount,
      currencyCode: input.currencyCode,
      provider: 'test',
      status: 'processing',
      version: '1',
    }));
    if (db?.isInitialized) await db.query('TRUNCATE orders,command_request,outbox_event');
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
    await expect(service.createDraft({ ...fixture.input, ownerUuid: randomUUID() })).rejects.toThrow('another request');
    await expect(queries.get({ ...scope(order.uuid), ownerUuid: randomUUID() })).rejects.toThrow('not found');
    await expect(queries.get({ ...scope(order.uuid), shopUuid: randomUUID() })).rejects.toThrow('not found');
  });

  it('keeps the agreement immutable at the database boundary', async () => {
    const order = await create();
    await expect(
      db.query("UPDATE orders SET snapshot=jsonb_set(snapshot,'{itemsTotal}','\"0.01\"') WHERE uuid=$1", [order.uuid]),
    ).rejects.toThrow('immutable');
    await confirm(order.uuid);
    await expect(db.query("UPDATE orders SET email='other@example.org' WHERE uuid=$1", [order.uuid])).rejects.toThrow(
      'immutable',
    );
    await expect(db.query("UPDATE orders SET phone='+79991234568' WHERE uuid=$1", [order.uuid])).rejects.toThrow(
      'immutable',
    );
    expect((await queries.get(scope(order.uuid))).snapshot.itemsTotal).toBe('251.00');
  });

  it('confirms once with email and a stable private link, without exposing its token in outbox', async () => {
    const order = await create();
    const input = { ...scope(order.uuid), commandId: randomUUID(), email: 'buyer@example.org', phone: '+79991234567' };
    const [a, b] = await Promise.all([service.confirm(input), service.confirm(input)]);
    expect(a).toEqual(b);
    expect(a.order.phone).toBe(input.phone);
    expect((await queries.get(scope(order.uuid))).phone).toBe(input.phone);
    expect(a.accessToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await queries.linked(a.accessToken)).uuid).toBe(order.uuid);
    await expect(queries.linked('x'.repeat(43))).rejects.toThrow('not found');
    await expect(service.confirm({ ...input, commandId: randomUUID() })).rejects.toThrow('already');
    const [row] = await db.query('SELECT access_token_hash FROM orders WHERE uuid=$1', [order.uuid]);
    expect(row.access_token_hash).not.toBe(a.accessToken);
    expect(JSON.stringify(await db.query('SELECT payload FROM outbox_event'))).not.toContain(a.accessToken);
    expect(JSON.stringify(await db.query('SELECT payload FROM outbox_event'))).not.toContain(input.phone);
    await expect(service.confirm({ ...input, phone: '+79991234568' })).rejects.toThrow('another request');
    await expect(db.undoLastMigration()).rejects.toThrow('Cannot remove existing order contacts');
  });

  it('preserves pre-migration agreements and cached responses without inventing a phone', async () => {
    const order = await create();
    await db.undoLastMigration();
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
    const [event] = await db.query("SELECT payload FROM outbox_event WHERE event_type='order.checkout.completed'");
    expect(event.payload).toEqual({
      cartUuid: fixture.input.cartUuid,
      ownerUuid: fixture.input.ownerUuid,
      shopUuid: fixture.input.shopUuid,
    });
    expect(await processor.runOnce()).toBe(false);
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
      (await db.query("SELECT count(*)::int n FROM outbox_event WHERE event_type='order.checkout.completed'"))[0].n,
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
    expect((await db.query('SELECT step FROM orders WHERE uuid=$1', [order.uuid]))[0].step).toBe('prepare_cart');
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
      (await db.query("SELECT count(*)::int n FROM outbox_event WHERE event_type='order.checkout.completed'"))[0].n,
    ).toBe(1);
  });
});
