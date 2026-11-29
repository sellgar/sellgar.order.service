import { BadGatewayException, HttpException, Injectable } from '@nestjs/common';

import { CommerceGateway } from '../../integration/commerce/commerce.gateway';
import { PaymentGateway } from '../../integration/payment/payment.gateway';
import { PaymentResultService } from '../../integration/payment/payment-result.service';
import { OrderRow } from '../entity/order-row.entity';
import { OrderEvent } from '../enum/order-event.enum';
import { OrderStatus } from '../enum/order-status.enum';
import { OrderStep } from '../enum/order-step.enum';
import { OrderWorkRepository } from '../repository/order-work.repository';

@Injectable()
export class OrderProcessorService {
  constructor(
    private readonly work: OrderWorkRepository,
    private readonly commerce: CommerceGateway,
    private readonly payments: PaymentGateway,
    private readonly paymentResults: PaymentResultService,
  ) {}

  async runOnce(): Promise<boolean> {
    await this.work.expireDue();
    return this.process(await this.work.claim());
  }

  async runConfirmation(orderUuid: string): Promise<boolean> {
    return this.process(await this.work.claimConfirmation(orderUuid));
  }

  private async process(order: OrderRow | null): Promise<boolean> {
    if (!order) return false;
    try {
      await this.step(order);
    } catch (error) {
      const rejected = error instanceof HttpException && [400, 404, 409, 410].includes(error.getStatus());
      if (rejected && order.status === OrderStatus.CONFIRMING) {
        await this.work.apply(
          order,
          OrderEvent.REJECT,
          OrderStep.RELEASE_STOCK,
          order.step === OrderStep.PREPARE_CART ? 'cart_unavailable' : 'stock_unavailable',
        );
      } else {
        await this.work.retry(order);
      }
    }
    return true;
  }

  private async step(order: OrderRow): Promise<void> {
    const cart = {
      ownerUuid: order.owner_uuid,
      shopUuid: order.shop_uuid,
      cartUuid: order.cart_uuid,
      checkoutUuid: order.checkout_uuid,
    };
    const stock = {
      orderUuid: order.uuid,
      shopUuid: order.shop_uuid,
      reservationUuid: order.reservation_uuid,
    };
    switch (order.step) {
      case OrderStep.START_PAYMENT: {
        const result = await this.payments.start({
          commandId: order.payment_uuid,
          paymentUuid: order.payment_uuid,
          orderUuid: order.uuid,
          amount: order.payment_amount ?? order.snapshot.itemsTotal,
          currencyCode: order.snapshot.currencyCode,
          email: order.email,
        });
        await this.paymentResults.response(result);
        return;
      }
      case OrderStep.PREPARE_CART: {
        const result = await this.commerce.prepare({
          ...cart,
          idempotencyKey: order.command_ids[OrderStep.PREPARE_CART],
          items: order.snapshot.items.map((item) => ({
            recordUuid: item.recordUuid,
            quantity: item.quantity,
            expectedItemVersion: item.expectedItemVersion,
          })),
        });
        this.assertCart(result, order, 'prepared');
        await this.work.apply(order, null, OrderStep.RESERVE_STOCK);
        return;
      }
      case OrderStep.RESERVE_STOCK: {
        const result = await this.commerce.reserve({
          ...stock,
          commandId: order.command_ids[OrderStep.RESERVE_STOCK],
          items: order.snapshot.items.map((item) => ({
            recordUuid: item.recordUuid,
            quantity: item.quantity,
          })),
        });
        this.assertReservation(result, order, 'active');
        await this.work.apply(order, OrderEvent.RESERVED, null);
        return;
      }
      case OrderStep.RELEASE_STOCK: {
        this.assertReservation(
          await this.commerce.release({ ...stock, commandId: order.command_ids[OrderStep.RELEASE_STOCK] }),
          order,
          'released',
        );
        if (order.status === OrderStatus.EXPIRING) await this.work.apply(order, OrderEvent.RELEASED, null);
        else await this.work.apply(order, null, OrderStep.CANCEL_CART);
        return;
      }
      case OrderStep.CANCEL_CART: {
        this.assertCart(
          await this.commerce.cancel({ ...cart, idempotencyKey: order.command_ids[OrderStep.CANCEL_CART] }),
          order,
          'cancelled',
        );
        await this.work.apply(order, OrderEvent.CANCELLED, null);
        return;
      }
      default:
        throw new BadGatewayException('Unknown order step');
    }
  }

  private assertCart(result: unknown, order: OrderRow, status: string): void {
    if (
      !result ||
      typeof result !== 'object' ||
      !('checkoutUuid' in result) ||
      result.checkoutUuid !== order.checkout_uuid ||
      !('cartUuid' in result) ||
      result.cartUuid !== order.cart_uuid ||
      !('status' in result) ||
      result.status !== status
    )
      throw new BadGatewayException('Cart result has an invalid scope or status');
  }

  private assertReservation(result: unknown, order: OrderRow, status: string): void {
    if (
      !result ||
      typeof result !== 'object' ||
      !('uuid' in result) ||
      result.uuid !== order.reservation_uuid ||
      !('orderUuid' in result) ||
      result.orderUuid !== order.uuid ||
      !('shopUuid' in result) ||
      result.shopUuid !== order.shop_uuid ||
      !('status' in result) ||
      result.status !== status
    )
      throw new BadGatewayException('Store result has an invalid scope or status');
  }
}
