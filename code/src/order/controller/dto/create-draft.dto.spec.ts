import { randomUUID } from 'node:crypto';

import { ValidationPipe } from '@nestjs/common';

import { ConfirmOrderDto } from './confirm-order.dto';
import { CreateDraftDto } from './create-draft.dto';

describe('Order input contracts', () => {
  const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
  const check = (input: object) => pipe.transform(input, { type: 'body', metatype: CreateDraftDto });
  const draft = () => ({
    commandId: randomUUID(),
    ownerUuid: randomUUID(),
    shopUuid: randomUUID(),
    cartUuid: randomUUID(),
    items: [{ recordUuid: randomUUID(), quantity: 1, expectedItemVersion: '1' }],
  });

  it('does not accept client monetary values', async () => {
    const input = draft();
    await expect(check({ ...input, itemsTotal: '0.01' })).rejects.toThrow();
    await expect(check({ ...input, items: [{ ...input.items[0], unitPrice: '0.01' }] })).rejects.toThrow();
  });

  it('rejects empty and duplicate selections including different UUID case', async () => {
    const input = draft();
    await expect(check({ ...input, items: [] })).rejects.toThrow();
    await expect(
      check({
        ...input,
        items: [input.items[0], { ...input.items[0], recordUuid: input.items[0].recordUuid.toUpperCase() }],
      }),
    ).rejects.toThrow();
  });

  it.each([0, -1, 1.5, 2147483648, '1'])('rejects invalid quantity %s', async (quantity) => {
    const input = draft();
    await expect(check({ ...input, items: [{ ...input.items[0], quantity }] })).rejects.toThrow();
  });

  it('requires email and phone at confirmation and normalizes phone formatting', async () => {
    const input = {
      commandId: randomUUID(),
      orderUuid: randomUUID(),
      ownerUuid: randomUUID(),
      shopUuid: randomUUID(),
    };
    await expect(pipe.transform(input, { type: 'body', metatype: ConfirmOrderDto })).rejects.toThrow();
    await expect(
      pipe.transform({ ...input, email: 'wrong', phone: '+79991234567' }, { type: 'body', metatype: ConfirmOrderDto }),
    ).rejects.toThrow();
    for (const phone of [undefined, '', 'not a phone', '12345'])
      await expect(
        pipe.transform({ ...input, email: 'buyer@example.org', phone }, { type: 'body', metatype: ConfirmOrderDto }),
      ).rejects.toThrow();
    await expect(
      pipe.transform(
        { ...input, email: 'buyer@example.org', phone: ' +7 (999) 123-45-67 ' },
        { type: 'body', metatype: ConfirmOrderDto },
      ),
    ).resolves.toMatchObject({ email: 'buyer@example.org', phone: '+79991234567' });
  });
});
