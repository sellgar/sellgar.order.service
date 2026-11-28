import { Transform } from 'class-transformer';
import { IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';

export class AdminOrderDto {
  @IsUUID() orderUuid: string;
  @IsUUID() commandId: string;
  @IsUUID() actorUuid: string;
  @IsString() @Matches(/^[1-9]\d*$/) expectedVersion: string;
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(512)
  reason: string;
}
