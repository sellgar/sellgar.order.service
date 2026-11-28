import { Transform, Type } from 'class-transformer';
import {
  Equals,
  IsDefined,
  IsIn,
  IsISO8601,
  IsString,
  IsUUID,
  Matches,
  ValidateNested,
} from 'class-validator';

import { PaymentPayloadEntity } from './payment-payload.entity';

export class PaymentEventEntity {
  @IsUUID() eventUuid: string;
  @Equals('payment_srv') producer: string;
  @IsIn(['payment.succeeded', 'payment.failed']) eventType: string;
  @Equals('payment') aggregateType: string;
  @IsUUID() aggregateUuid: string;
  @Transform(({ value }) => (Number.isSafeInteger(value) ? String(value) : value))
  @IsString()
  @Matches(/^[1-9]\d*$/)
  aggregateVersion: string;
  @Equals(1) schemaVersion: number;
  @IsISO8601() occurredAt: string;
  @IsDefined() @ValidateNested() @Type(() => PaymentPayloadEntity) payload: PaymentPayloadEntity;
}
