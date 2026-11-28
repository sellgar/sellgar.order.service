import { Transform } from 'class-transformer';
import { IsEmail, IsPhoneNumber, IsUUID, MaxLength } from 'class-validator';

import { GetOrderDto } from './get-order.dto';

export class ConfirmOrderDto extends GetOrderDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.toLowerCase() : value))
  @IsUUID()
  commandId: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsEmail()
  @MaxLength(254)
  email: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.replace(/[\s()-]/g, '') : value))
  @IsPhoneNumber()
  @MaxLength(16)
  phone: string;
}
