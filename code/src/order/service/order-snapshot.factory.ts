import { BadGatewayException, Injectable } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { CreateDraftDto } from '../controller/dto/create-draft.dto';
import { OrderSelectionEntity } from '../entity/order-selection.entity';

@Injectable()
export class OrderSnapshotFactory {
  async create(input: CreateDraftDto, response: unknown): Promise<OrderSelectionEntity> {
    const snapshot = plainToInstance(OrderSelectionEntity, response);
    if (!snapshot || (await validate(snapshot, { whitelist: true, forbidUnknownValues: true })).length)
      throw new BadGatewayException('Cart calculation has an invalid contract');
    if (
      snapshot.cartUuid !== input.cartUuid ||
      snapshot.ownerUuid !== input.ownerUuid ||
      snapshot.shop.uuid !== input.shopUuid
    )
      throw new BadGatewayException('Cart calculation has another scope');
    if (snapshot.items.length !== input.items.length)
      throw new BadGatewayException('Cart calculation has another selection');

    const selected = new Map(input.items.map((item) => [item.recordUuid, item]));
    let total = 0n;
    for (const item of snapshot.items) {
      const expected = selected.get(item.recordUuid);
      if (
        !expected ||
        expected.quantity !== item.quantity ||
        expected.expectedItemVersion !== item.expectedItemVersion
      )
        throw new BadGatewayException('Cart calculation has another selection');
      if (item.unitPrice.currencyCode !== snapshot.currencyCode)
        throw new BadGatewayException('Cart calculation has mixed currencies');
      const subtotal = BigInt(item.unitPrice.value.replace('.', '')) * BigInt(item.quantity);
      if (subtotal !== BigInt(item.subtotal.replace('.', '')))
        throw new BadGatewayException('Cart calculation subtotal is inconsistent');
      total += subtotal;
      item.article ??= null;
      item.imageUuid ??= null;
      item.imagePath ??= null;
    }
    if (total !== BigInt(snapshot.itemsTotal.replace('.', '')))
      throw new BadGatewayException('Cart calculation total is inconsistent');

    snapshot.items.sort((a, b) => a.recordUuid.localeCompare(b.recordUuid));
    return snapshot;
  }
}
