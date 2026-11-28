import { Transform } from 'class-transformer';
import { IsString, Matches } from 'class-validator';

import { PaymentPayloadEntity } from './payment-payload.entity';

export class PaymentFactEntity extends PaymentPayloadEntity {
  @Transform(({ value }) => (Number.isSafeInteger(value) ? String(value) : value))
  @IsString()
  @Matches(/^[1-9]\d*$/)
  version: string;
}
