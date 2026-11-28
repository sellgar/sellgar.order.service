import { IsString, IsUUID } from 'class-validator';

export class OrderShopEntity {
  @IsUUID() uuid: string;
  @IsString() name: string;
}
