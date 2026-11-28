import { CursorQueryDto } from '@sellgar/pagination';
import { IsEnum, IsString, IsUUID, MaxLength, ValidateIf } from 'class-validator';

import { OrderStatus } from '../../../enum/order-status.enum';

export class AdminOrderQueryDto extends CursorQueryDto {
  @ValidateIf((_o, v) => v !== undefined) @IsUUID() shopUuid?: string;
  @ValidateIf((_o, v) => v !== undefined) @IsEnum(OrderStatus) status?: OrderStatus;
  @ValidateIf((_o, v) => v !== undefined) @IsString() @MaxLength(200) search?: string;
}
