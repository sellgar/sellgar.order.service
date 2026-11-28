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

import { RefundPayloadEntity } from './refund-payload.entity';

export class RefundEventEntity {
  @IsUUID() eventUuid: string;
  @Equals('payment_srv') producer: string;
  @IsIn(['payment.refund.succeeded', 'payment.refund.failed']) eventType: string;
  @Equals('refund') aggregateType: string;
  @IsUUID() aggregateUuid: string;
  @Transform(({ value }) => (Number.isSafeInteger(value) ? String(value) : value))
  @IsString()
  @Matches(/^[1-9]\d*$/)
  aggregateVersion: string;
  @Equals(1) schemaVersion: number;
  @IsISO8601() occurredAt: string;
  @IsDefined() @ValidateNested() @Type(() => RefundPayloadEntity) payload: RefundPayloadEntity;
}
