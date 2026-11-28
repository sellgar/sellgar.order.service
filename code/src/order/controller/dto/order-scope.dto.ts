import { Transform } from 'class-transformer';
import { IsUUID } from 'class-validator';

export class OrderScopeDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.toLowerCase() : value))
  @IsUUID()
  ownerUuid: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.toLowerCase() : value))
  @IsUUID()
  shopUuid: string;
}
