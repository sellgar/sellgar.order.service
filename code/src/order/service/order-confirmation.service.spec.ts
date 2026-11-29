import { randomUUID } from 'node:crypto';

import { ConflictException, ServiceUnavailableException } from '@nestjs/common';

import { ConfirmOrderDto } from '../controller/dto/confirm-order.dto';
import { OrderController } from '../controller/order.controller';
import { OrderEntity } from '../entity/order.entity';
import { OrderStatus } from '../enum/order-status.enum';
import { OrderQueryRepository } from '../repository/order-query.repository';
import { OrderCancellationService } from './order-cancellation.service';
import { OrderConfirmationService } from './order-confirmation.service';
import { OrderProcessorService } from './order-processor.service';
import { OrderService } from './order.service';

describe('Public order confirmation', () => {
  const input: ConfirmOrderDto = {
    commandId: randomUUID(),
    orderUuid: randomUUID(),
    ownerUuid: randomUUID(),
    shopUuid: randomUUID(),
    email: 'buyer@example.org',
    phone: '+79991234567',
  };
  const accessToken = 'a'.repeat(43);
  const pending = {
    uuid: input.orderUuid,
    status: OrderStatus.CONFIRMING,
    paymentDueAt: null,
  } as OrderEntity;
  const accepted = {
    ...pending,
    status: OrderStatus.READY,
    paymentDueAt: '2026-12-01T12:00:00.000Z',
  };
  let current: OrderEntity;
  const orders = { beginConfirmation: jest.fn() };
  const queries = { get: jest.fn() };
  const processor = { runConfirmation: jest.fn() };
  let controller: OrderController;

  beforeEach(() => {
    jest.resetAllMocks();
    current = pending;
    orders.beginConfirmation.mockResolvedValue({ order: pending, accessToken });
    queries.get.mockImplementation(async () => current);
    processor.runConfirmation.mockResolvedValue(false);
    const service = orders as unknown as OrderService;
    const repository = queries as unknown as OrderQueryRepository;
    controller = new OrderController(
      service,
      repository,
      new OrderConfirmationService(service, repository, processor as unknown as OrderProcessorService),
      { cancel: jest.fn() } as unknown as OrderCancellationService,
    );
  });

  it('does not hand the buyer a link until reservation has been acknowledged', async () => {
    let release!: () => void;
    let entered!: () => void;
    const reservation = new Promise<void>((resolve) => (release = resolve));
    const started = new Promise<void>((resolve) => (entered = resolve));
    processor.runConfirmation.mockImplementationOnce(async () => {
      entered();
      await reservation;
      current = accepted;
      return true;
    });
    let delivered = false;
    const response = controller.confirm(input).then((result) => {
      delivered = true;
      return result;
    });

    await started;
    expect(delivered).toBe(false);
    release();

    expect(await response).toEqual({ order: accepted, accessToken });
    expect(processor.runConfirmation).toHaveBeenCalledWith(input.orderUuid);
  });

  it.each([OrderStatus.REJECTING, OrderStatus.REJECTED])(
    'does not return a payment link for %s confirmation',
    async (status) => {
      current = { ...pending, status };
      await expect(controller.confirm(input)).rejects.toBeInstanceOf(ConflictException);
    },
  );

  it('keeps an unfinished or leased confirmation on checkout instead of issuing a link', async () => {
    await expect(controller.confirm(input)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('reads the accepted result on retry rather than returning the cached intermediate response', async () => {
    await expect(controller.confirm(input)).rejects.toBeInstanceOf(ServiceUnavailableException);
    current = accepted;

    expect(await controller.confirm(input)).toEqual({ order: accepted, accessToken });
    expect(orders.beginConfirmation.mock.calls).toEqual([[input], [input]]);
  });
});
