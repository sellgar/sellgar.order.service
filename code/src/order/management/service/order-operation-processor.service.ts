import { BadGatewayException, HttpException, Injectable } from '@nestjs/common';

import { CommerceGateway } from '../../../integration/commerce/commerce.gateway';
import { PaymentGateway } from '../../../integration/payment/payment.gateway';
import { RefundResultService } from '../../../integration/payment/refund-result.service';
import { OrderOperationRow } from '../entity/order-operation-row.entity';
import { OrderOperationWorkRepository } from '../repository/order-operation-work.repository';

@Injectable()
export class OrderOperationProcessorService {
  constructor(
    private readonly work: OrderOperationWorkRepository,
    private readonly commerce: CommerceGateway,
    private readonly payments: PaymentGateway,
    private readonly refunds: RefundResultService,
  ) {}

  async runOnce(): Promise<boolean> {
    const operation = await this.work.claim();
    if (!operation) return false;
    try {
      const order = await this.work.order(operation.order_uuid);
      if (operation.step === 'stock') {
        const scope = {
          commandId: operation.stock_command_uuid,
          orderUuid: order.uuid,
          shopUuid: order.shop_uuid,
          reservationUuid: order.reservation_uuid,
        };
        let result: unknown;
        if (
          operation.kind === 'cancel' ||
          (operation.kind === 'reduce' && operation.next_status === 'cancelled')
        )
          result = await this.commerce.release(scope);
        else if (operation.kind === 'adjust')
          result = await this.commerce.adjust({ ...scope, items: operation.items });
        else if (operation.kind === 'reduce')
          result = await this.commerce.releaseItems({ ...scope, items: operation.items });
        else if (operation.kind === 'fulfill')
          result = await this.commerce.settle({
            ...scope,
            items: order.snapshot.items.map((item) => {
              const next = operation.next_items.find((line) => line.recordUuid === item.recordUuid)!;
              return {
                recordUuid: item.recordUuid,
                acceptedQuantity: next.fulfilledQuantity,
                releasedQuantity: next.cancelledQuantity,
              };
            }),
          });
        else if (operation.kind === 'restock')
          result = await this.commerce.restock({ ...scope, items: operation.items });
        if (['adjust', 'cancel', 'reduce', 'fulfill', 'restock'].includes(operation.kind)) {
          const expectedStatus =
            operation.kind === 'cancel' ||
            (operation.next_status === 'cancelled' && ['adjust', 'reduce'].includes(operation.kind))
              ? 'released'
              : operation.kind === 'reduce' || operation.kind === 'adjust'
                ? 'active'
                : 'settled';
          this.assertStock(result, order.uuid, order.shop_uuid, order.reservation_uuid, expectedStatus);
        }
        await this.work.stockApplied(operation);
      } else {
        const scope = {
          refundUuid: operation.refund_uuid,
          paymentUuid: order.payment_uuid,
          orderUuid: order.uuid,
        };
        const result =
          operation.step === 'refund'
            ? await this.payments.refund({
                ...scope,
                commandId: operation.refund_uuid,
                amount: operation.amount,
                currencyCode: order.snapshot.currencyCode,
              })
            : await this.payments.getRefund(scope);
        await this.refunds.response(result);
        await this.work.retry(operation, 'refund_wait');
      }
    } catch (error) {
      if (
        operation.step === 'stock' &&
        error instanceof HttpException &&
        [400, 404, 409, 410].includes(error.getStatus())
      )
        await this.work.stockRejected(operation);
      else await this.work.retry(operation);
    }
    return true;
  }

  private assertStock(
    result: unknown,
    orderUuid: string,
    shopUuid: string,
    reservationUuid: string,
    status: string,
  ): void {
    if (
      !result ||
      typeof result !== 'object' ||
      !('uuid' in result) ||
      result.uuid !== reservationUuid ||
      !('orderUuid' in result) ||
      result.orderUuid !== orderUuid ||
      !('shopUuid' in result) ||
      result.shopUuid !== shopUuid ||
      !('status' in result) ||
      result.status !== status
    )
      throw new BadGatewayException('Reservation result has an invalid scope');
  }
}
