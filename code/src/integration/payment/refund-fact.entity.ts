import { Transform } from 'class-transformer';
import { IsString, Matches } from 'class-validator';

import { RefundPayloadEntity } from './refund-payload.entity';

export class RefundFactEntity extends RefundPayloadEntity {
  @Transform(({ value }) => (Number.isSafeInteger(value) ? String(value) : value))
  @IsString()
  @Matches(/^[1-9]\d*$/)
  version: string;
}
