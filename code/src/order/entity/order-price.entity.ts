import { IsString, IsUUID, Matches } from 'class-validator';

export class OrderPriceEntity {
  @IsUUID() uuid: string;
  @IsString() @Matches(/^\d+\.\d{2}$/) value: string;
  @IsString() @Matches(/^[A-Z]{3}$/) currencyCode: string;
}
