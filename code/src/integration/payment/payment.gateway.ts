import { BadGatewayException, Inject, Injectable } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom, timeout } from 'rxjs';

@Injectable()
export class PaymentGateway {
  constructor(@Inject('ORDER_PAYMENT_CLIENT') private readonly client: ClientProxy) {}

  refund(input: object): Promise<unknown> {
    return this.request('payment.refund', input);
  }

  getRefund(input: object): Promise<unknown> {
    return this.request('payment.refund.get', input);
  }

  start(input: object): Promise<unknown> {
    return this.request('payment.start', input);
  }

  private async request(cmd: string, input: object): Promise<unknown> {
    try {
      return await firstValueFrom(this.client.send({ cmd }, input).pipe(timeout(5000)));
    } catch {
      throw new BadGatewayException('Payment result is unknown');
    }
  }
}
