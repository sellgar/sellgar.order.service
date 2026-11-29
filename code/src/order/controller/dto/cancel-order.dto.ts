import { IsString, IsUUID, Matches } from 'class-validator';

import { GetOrderDto } from './get-order.dto';

export class CancelOrderDto extends GetOrderDto {
  @IsUUID() commandId: string;
  @IsString() @Matches(/^[1-9]\d*$/) expectedVersion: string;
}
