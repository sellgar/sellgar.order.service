import { BadGatewayException, HttpException, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom, timeout } from 'rxjs';

@Injectable()
export class CommerceGateway {
  constructor(
    @Inject('ORDER_CART_CLIENT') private readonly cart: ClientProxy,
    @Inject('ORDER_STORE_CLIENT') private readonly store: ClientProxy,
    private readonly config: ConfigService,
  ) {}

  preview(input: object): Promise<unknown> {
    return this.request(this.cart, 'cart.checkout.preview', input);
  }
  prepare(input: object): Promise<unknown> {
    return this.request(this.cart, 'cart.checkout.prepare', input);
  }
  cancel(input: object): Promise<unknown> {
    return this.request(this.cart, 'cart.checkout.cancel', input);
  }
  reserve(input: object): Promise<unknown> {
    return this.request(this.store, 'store.reservation.reserve', input);
  }
  release(input: object): Promise<unknown> {
    return this.request(this.store, 'store.reservation.release', input);
  }

  releaseItems(input: object): Promise<unknown> {
    return this.request(this.store, 'store.reservation.releaseItems', input);
  }

  adjust(input: object): Promise<unknown> {
    return this.request(this.store, 'store.reservation.adjust', input);
  }

  settle(input: object): Promise<unknown> {
    return this.request(this.store, 'store.reservation.settle', input);
  }

  restock(input: object): Promise<unknown> {
    return this.request(this.store, 'store.reservation.restock', input);
  }

  private async request(client: ClientProxy, cmd: string, input: object): Promise<unknown> {
    try {
      return await firstValueFrom(
        client.send({ cmd }, input).pipe(timeout(Number(this.config.get('ORDER_REQUEST_TIMEOUT_MS', 5000)))),
      );
    } catch (error) {
      const status =
        error && typeof error === 'object' && 'statusCode' in error ? Number(error.statusCode) : null;
      if (status && [400, 404, 409, 410].includes(status))
        throw new HttpException('Commerce service rejected the request', status);
      throw new BadGatewayException('Commerce service result is unknown');
    }
  }
}
