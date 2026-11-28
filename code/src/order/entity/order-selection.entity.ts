import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsDefined,
  IsString,
  IsUUID,
  Matches,
  ValidateNested,
} from 'class-validator';

import { OrderItemEntity } from './order-item.entity';
import { OrderShopEntity } from './order-shop.entity';

export class OrderSelectionEntity {
  @IsUUID() cartUuid: string;
  @IsUUID() ownerUuid: string;
  @IsDefined() @ValidateNested() @Type(() => OrderShopEntity) shop: OrderShopEntity;
  @IsString() @Matches(/^[A-Z]{3}$/) currencyCode: string;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique((item: OrderItemEntity) => item.recordUuid)
  @ValidateNested({ each: true })
  @Type(() => OrderItemEntity)
  items: OrderItemEntity[];
  @IsString() @Matches(/^\d+\.\d{2}$/) itemsTotal: string;
}
