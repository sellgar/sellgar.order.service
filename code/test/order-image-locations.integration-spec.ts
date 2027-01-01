import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource } from 'typeorm';
import { OrderDatabaseOptions } from '../src/database/order-database.options';
import { CreateOrders1795850000000 } from '../src/database/migrations/1795850000000-create-orders';
import { OrderImageLocations1798766404000 } from '../src/database/migrations/1798766404000-order-image-locations';

describe('Frozen Order image location migration', () => {
  const schema = `order_image_test_${randomUUID().replaceAll('-', '')}`;
  const fileUuid = randomUUID();
  let db: DataSource;
  let directory: string;
  const previousManifest = process.env.FILE_LOCATION_MANIFEST;
  beforeAll(async () => {
    const options = OrderDatabaseOptions.create(process.env);
    const control = await new DataSource({ ...options, entities: [], migrations: [] }).initialize();
    await control.query(`CREATE SCHEMA "${schema}"`);
    await control.destroy();
    db = await new DataSource({
      ...OrderDatabaseOptions.create({ ...process.env, ORDER_DATABASE_SCHEMA: schema }),
      entities: [],
      migrations: [CreateOrders1795850000000],
    }).initialize();
    await db.runMigrations();
    const cartUuid = randomUUID(),
      ownerUuid = randomUUID(),
      shopUuid = randomUUID();
    const snapshot = {
      cartUuid,
      ownerUuid,
      shop: { uuid: shopUuid },
      items: [
        { imageUuid: fileUuid, imagePath: `/images/${fileUuid}`, price: '42.10' },
        { imageUuid: null, imagePath: null },
        { imageUuid: randomUUID(), imageSource: 'external', imagePath: 'https://example.test/video' },
      ],
    };
    await db.query(
      'INSERT INTO orders(uuid,owner_uuid,shop_uuid,cart_uuid,checkout_uuid,reservation_uuid,command_ids,snapshot) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [randomUUID(), ownerUuid, shopUuid, cartUuid, randomUUID(), randomUUID(), {}, snapshot],
    );
    directory = mkdtempSync(join(tmpdir(), 'order-image-manifest-'));
    const manifest = join(directory, 'files.json');
    writeFileSync(
      manifest,
      JSON.stringify({
        version: 1,
        files: [{ uuid: fileUuid, path: 'images/original-key.webp', name: 'original.webp' }],
      }),
      { mode: 0o600 },
    );
    process.env.FILE_LOCATION_MANIFEST = manifest;
  });
  afterAll(async () => {
    if (previousManifest === undefined) delete process.env.FILE_LOCATION_MANIFEST;
    else process.env.FILE_LOCATION_MANIFEST = previousManifest;
    if (db?.isInitialized) {
      await db.query(`DROP SCHEMA "${schema}" CASCADE`);
      await db.destroy();
    }
    if (directory) rmSync(directory, { recursive: true, force: true });
  });
  it('refuses missing mappings atomically, converts exact paths and restores the immutable guard', async () => {
    const [before] = await db.query('SELECT * FROM orders');
    const manifest = process.env.FILE_LOCATION_MANIFEST;
    delete process.env.FILE_LOCATION_MANIFEST;
    await expect(
      db.transaction((manager) => new OrderImageLocations1798766404000().up(manager.queryRunner!)),
    ).rejects.toThrow('manifest does not cover');
    expect(await db.query('SELECT * FROM orders')).toEqual([before]);
    process.env.FILE_LOCATION_MANIFEST = manifest;
    await db.transaction((manager) => new OrderImageLocations1798766404000().up(manager.queryRunner!));
    const [after] = await db.query('SELECT * FROM orders');
    expect(after).toEqual({
      ...before,
      snapshot: {
        ...before.snapshot,
        items: [
          { ...before.snapshot.items[0], imageSource: 's3', imagePath: 'images/original-key.webp' },
          { ...before.snapshot.items[1], imageSource: null },
          before.snapshot.items[2],
        ],
      },
    });
    expect(
      await db.query(
        "SELECT tgenabled FROM pg_trigger WHERE tgname='orders_agreement_immutable' AND tgrelid='orders'::regclass",
      ),
    ).toEqual([{ tgenabled: 'O' }]);
    await expect(
      db.query('UPDATE orders SET snapshot=snapshot||\'{"changed":true}\'::jsonb'),
    ).rejects.toThrow('immutable');
  });
});
