import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';

import { OrderQueryRepository } from '../repository/order-query.repository';
import { OrderService } from '../service/order.service';
import { OrderConfirmationService } from '../service/order-confirmation.service';
import { ConfirmOrderDto } from './dto/confirm-order.dto';
import { CreateDraftDto } from './dto/create-draft.dto';
import { GetLinkedOrderDto } from './dto/get-linked-order.dto';
import { GetOrderDto } from './dto/get-order.dto';
import { GetExternalOrderDto } from './dto/get-external-order.dto';
import { PayOrderDto } from './dto/pay-order.dto';

@Controller()
export class OrderController {
  constructor(
    private readonly orders: OrderService,
    private readonly queries: OrderQueryRepository,
    private readonly confirmations: OrderConfirmationService,
  ) {}

  @MessagePattern({ cmd: 'order.draft.create' })
  draft(@Payload() dto: CreateDraftDto) {
    return this.orders.createDraft(dto);
  }

  @MessagePattern({ cmd: 'order.confirm' })
  confirm(@Payload() dto: ConfirmOrderDto) {
    return this.confirmations.confirm(dto);
  }

  @MessagePattern({ cmd: 'order.get' })
  get(@Payload() dto: GetOrderDto) {
    return this.queries.get(dto);
  }

  @MessagePattern({ cmd: 'order.getByAccessToken' })
  linked(@Payload() dto: GetLinkedOrderDto) {
    return this.queries.linked(dto.accessToken);
  }

  @MessagePattern({ cmd: 'order.getByExternalUuid' })
  external(@Payload() dto: GetExternalOrderDto) {
    return this.queries.getByExternalUuid(dto);
  }

  @MessagePattern({ cmd: 'order.pay' })
  pay(@Payload() dto: PayOrderDto) {
    return this.orders.pay(dto);
  }
}
