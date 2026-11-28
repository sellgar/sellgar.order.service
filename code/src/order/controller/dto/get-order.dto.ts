import { Transform } from 'class-transformer';
import { IsUUID } from 'class-validator';

import { OrderScopeDto } from './order-scope.dto';

export class GetOrderDto extends OrderScopeDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.toLowerCase() : value))
  @IsUUID()
  orderUuid: string;
}
