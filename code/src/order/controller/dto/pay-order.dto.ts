import { IsUUID } from 'class-validator';

import { GetOrderDto } from './get-order.dto';

export class PayOrderDto extends GetOrderDto {
  @IsUUID() commandId: string;
}
