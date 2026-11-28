import { BadGatewayException, Inject, Injectable } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom, timeout } from 'rxjs';

@Injectable()
export class PaymentGateway {
  constructor(@Inject('ORDER_PAYMENT_CLIENT') private readonly client: ClientProxy) {}

  async start(input: object): Promise<unknown> {
    try {
      return await firstValueFrom(this.client.send({ cmd: 'payment.start' }, input).pipe(timeout(5000)));
    } catch {
      throw new BadGatewayException('Payment result is unknown');
    }
  }
}
