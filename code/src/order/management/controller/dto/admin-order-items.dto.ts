import { Type } from 'class-transformer';
import { ArrayNotEmpty, ArrayUnique, IsArray, ValidateNested } from 'class-validator';

import { AdminOrderDto } from './admin-order.dto';
import { AdminOrderItemDto } from './admin-order-item.dto';

export class AdminOrderItemsDto extends AdminOrderDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique((item: AdminOrderItemDto) => item.recordUuid)
  @ValidateNested({ each: true })
  @Type(() => AdminOrderItemDto)
  items: AdminOrderItemDto[];
}
