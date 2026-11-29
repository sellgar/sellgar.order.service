import { randomUUID } from 'node:crypto';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { PayOrderDto } from './pay-order.dto';

describe('Pay order version contract', () => {
  const input = () => ({
    commandId: randomUUID(),
    orderUuid: randomUUID(),
    ownerUuid: randomUUID(),
    shopUuid: randomUUID(),
    expectedVersion: '1',
  });

  it('requires a positive decimal string version', async () => {
    expect(await validate(plainToInstance(PayOrderDto, input()))).toHaveLength(0);
    for (const expectedVersion of [undefined, null, 1, '0', '-1', '1.0', '01']) {
      const errors = await validate(plainToInstance(PayOrderDto, { ...input(), expectedVersion }));
      expect(errors.some((error) => error.property === 'expectedVersion')).toBe(true);
    }
  });
});
