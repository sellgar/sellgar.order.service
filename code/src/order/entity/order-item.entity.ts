import { Type } from 'class-transformer';
import {
  IsArray,
  IsDefined,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

import { OrderPriceEntity } from './order-price.entity';

export class OrderItemEntity {
  @IsUUID() recordUuid: string;
  @IsUUID() offerUuid: string;
  @IsUUID() productUuid: string;
  @IsUUID() variantUuid: string;
  @IsString() productName: string;
  @IsString() variantName: string;
  @IsOptional() @IsString() article: string | null;
  @IsArray() @IsString({ each: true }) clarifications: string[];
  @IsOptional() @IsUUID() imageUuid: string | null;
  @IsOptional() @IsString() @Matches(/^\/images\/[0-9a-f-]{36}$/i) imagePath?: string | null;
  @IsInt() @Min(1) @Max(2147483647) quantity: number;
  @IsString() @Matches(/^[1-9]\d*$/) expectedItemVersion: string;
  @IsDefined() @ValidateNested() @Type(() => OrderPriceEntity) unitPrice: OrderPriceEntity;
  @IsString() @Matches(/^\d+\.\d{2}$/) subtotal: string;
}
