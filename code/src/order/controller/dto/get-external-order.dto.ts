import { Transform } from 'class-transformer';
import { IsString, Matches } from 'class-validator';

import { normalizeOrderExternalUuid } from '../../../common/normalize-order-external-uuid';
import { OrderScopeDto } from './order-scope.dto';

export class GetExternalOrderDto extends OrderScopeDto {
  @Transform(({ value }) => (typeof value === 'string' ? normalizeOrderExternalUuid(value) : value))
  @IsString()
  @Matches(/^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}$/)
  externalUuid: string;
}
