import { IsUUID } from 'class-validator';

export class AdminGetOrderDto {
  @IsUUID() orderUuid: string;
}
