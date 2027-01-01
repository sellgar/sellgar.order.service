import { randomUUID } from 'node:crypto';

import { OrderSnapshotFactory } from './order-snapshot.factory';

describe('Order agreement snapshot', () => {
  const factory = new OrderSnapshotFactory();
  function fixture() {
    const input = {
      ownerUuid: randomUUID(),
      shopUuid: randomUUID(),
      cartUuid: randomUUID(),
      commandId: randomUUID(),
      items: [{ recordUuid: randomUUID(), quantity: 3, expectedItemVersion: '1234567890123456789' }],
    };
    const result = {
      cartUuid: input.cartUuid,
      ownerUuid: input.ownerUuid,
      shop: { uuid: input.shopUuid, name: 'Магазин' },
      currencyCode: 'RUB',
      itemsTotal: '0.30',
      items: [
        {
          ...input.items[0],
          offerUuid: randomUUID(),
          productUuid: randomUUID(),
          variantUuid: randomUUID(),
          productName: 'Товар',
          variantName: 'Белый',
          article: null,
          clarifications: ['250 мм'],
          imageUuid: null as string | null,
          imagePath: null as string | null | undefined,
          imageSource: null as 's3' | 'external' | null,
          unitPrice: { uuid: randomUUID(), value: '0.10', currencyCode: 'RUB' },
          subtotal: '0.30',
        },
      ],
    };
    return { input, result };
  }

  it('keeps exact money, names and selected versions without copying mutable input', async () => {
    const { input, result } = fixture();
    const snapshot = await factory.create(input, result);
    result.items[0].unitPrice.value = '200.00';
    result.items[0].clarifications[0] = 'Другое';
    expect(snapshot.itemsTotal).toBe('0.30');
    expect(snapshot.items[0].unitPrice.value).toBe('0.10');
    expect(snapshot.items[0].expectedItemVersion).toBe('1234567890123456789');
    expect(snapshot.items[0].clarifications).toEqual(['250 мм']);
  });

  it('freezes the supplied public image path independently of mutable source metadata', async () => {
    const { input, result } = fixture();
    result.items[0].imageUuid = randomUUID();
    const path = `images/${randomUUID()}.webp`;
    result.items[0].imageSource = 's3';
    result.items[0].imagePath = path;
    const snapshot = await factory.create(input, result);
    result.items[0].imagePath = `/images/${randomUUID()}`;
    expect(snapshot.items[0].imagePath).toBe(path);
  });

  it('accepts an explicit external image URL independently of File', async () => {
    const { input, result } = fixture();
    result.items[0].imageSource = 'external';
    result.items[0].imagePath = 'https://images.example.test/picture.jpg';
    expect((await factory.create(input, result)).items[0].imagePath).toBe(result.items[0].imagePath);
  });

  it('does not invent an image path when Cart did not supply one', async () => {
    const { input, result } = fixture();
    result.items[0].imageUuid = randomUUID();
    expect((await factory.create(input, result)).items[0].imagePath).toBeNull();
    delete result.items[0].imagePath;
    expect((await factory.create(input, result)).items[0].imagePath).toBeNull();
    result.items[0].imageUuid = null;
    expect((await factory.create(input, result)).items[0].imagePath).toBeNull();
  });

  it.each(['https://other.test/images/a', '//other.test/a', '/images/../secret', '/images/a?token=x'])(
    'rejects a non-CDN key %s',
    async (path) => {
      const { input, result } = fixture();
      result.items[0].imagePath = path;
      result.items[0].imageSource = 's3';
      await expect(factory.create(input, result)).rejects.toThrow('image');
    },
  );

  it('preserves precision for maximum account price and quantity', async () => {
    const { input, result } = fixture();
    input.items[0].quantity = result.items[0].quantity = 2147483647;
    result.items[0].unitPrice.value = '9999999999.99';
    result.items[0].subtotal = result.itemsTotal = '21474836469978525163.53';
    expect((await factory.create(input, result)).itemsTotal).toBe(result.itemsTotal);
  });

  it.each(['ownerUuid', 'cartUuid'] as const)('rejects another %s', async (key) => {
    const { input, result } = fixture();
    result[key] = randomUUID();
    await expect(factory.create(input, result)).rejects.toThrow('scope');
  });

  it('rejects another shop and changed selection', async () => {
    const { input, result } = fixture();
    result.shop.uuid = randomUUID();
    await expect(factory.create(input, result)).rejects.toThrow('scope');
    result.shop.uuid = input.shopUuid;
    result.items[0].quantity = 1;
    await expect(factory.create(input, result)).rejects.toThrow('selection');
  });

  it('rejects invalid money, incorrect totals, duplicate lines and mixed currencies', async () => {
    for (const change of [
      (r: ReturnType<typeof fixture>['result']) => {
        r.itemsTotal = '0.31';
      },
      (r: ReturnType<typeof fixture>['result']) => {
        r.items[0].subtotal = '0.31';
      },
      (r: ReturnType<typeof fixture>['result']) => {
        r.items[0].unitPrice.value = '-1.00';
      },
      (r: ReturnType<typeof fixture>['result']) => {
        r.items[0].unitPrice.currencyCode = 'USD';
      },
      (r: ReturnType<typeof fixture>['result']) => {
        r.items.push({ ...r.items[0] });
      },
    ]) {
      const { input, result } = fixture();
      change(result);
      await expect(factory.create(input, result)).rejects.toThrow();
    }
  });
});
