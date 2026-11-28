import { IsIn, IsString, IsUUID, Matches, MinLength } from 'class-validator';

export class RefundPayloadEntity {
  @IsUUID() refundUuid: string;
  @IsUUID() paymentUuid: string;
  @IsUUID() orderUuid: string;
  @IsString() @Matches(/^(0|[1-9]\d*)\.\d{2}$/) amount: string;
  @IsString() @Matches(/^[A-Z]{3}$/) currencyCode: string;
  @IsIn(['processing', 'succeeded', 'failed']) status: 'processing' | 'succeeded' | 'failed';
  @IsString() @MinLength(1) provider: string;
}
