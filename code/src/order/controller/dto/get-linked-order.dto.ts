import { IsString, Matches } from 'class-validator';

export class GetLinkedOrderDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{43}$/) accessToken: string;
}
