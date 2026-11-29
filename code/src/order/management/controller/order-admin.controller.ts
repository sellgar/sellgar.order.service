import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';

import { OrderAdminQueryRepository } from '../repository/order-admin-query.repository';
import { OrderAdminService } from '../service/order-admin.service';
import { AdminGetOrderDto } from './dto/admin-get-order.dto';
import { AdminOrderDto } from './dto/admin-order.dto';
import { AdminOrderItemsDto } from './dto/admin-order-items.dto';
import { AdminOrderQueryDto } from './dto/admin-order-query.dto';

@Controller()
export class OrderAdminController {
  constructor(
    private readonly queries: OrderAdminQueryRepository,
    private readonly service: OrderAdminService,
  ) {}

  @MessagePattern({ cmd: 'order.admin.getAll' }) list(@Payload() input: AdminOrderQueryDto) {
    return this.queries.list(input);
  }
  @MessagePattern({ cmd: 'order.admin.getByUuid' }) get(@Payload() input: AdminGetOrderDto) {
    return this.queries.detail(input.orderUuid);
  }
  @MessagePattern({ cmd: 'order.admin.adjust' }) adjust(@Payload() input: AdminOrderItemsDto) {
    return this.service.execute('adjust', input, input.items);
  }
  @MessagePattern({ cmd: 'order.admin.reduce' }) reduce(@Payload() input: AdminOrderItemsDto) {
    return this.service.execute('reduce', input, input.items);
  }
  @MessagePattern({ cmd: 'order.admin.cancel' }) cancel(@Payload() input: AdminOrderDto) {
    return this.service.execute('cancel', input);
  }
  @MessagePattern({ cmd: 'order.admin.fulfill' }) fulfill(@Payload() input: AdminOrderItemsDto) {
    return this.service.execute('fulfill', input, input.items);
  }
  @MessagePattern({ cmd: 'order.admin.return' }) returnItems(@Payload() input: AdminOrderItemsDto) {
    return this.service.execute('return', input, input.items);
  }
  @MessagePattern({ cmd: 'order.admin.restock' }) restock(@Payload() input: AdminOrderItemsDto) {
    return this.service.execute('restock', input, input.items);
  }
  @MessagePattern({ cmd: 'order.admin.refund' }) refund(@Payload() input: AdminOrderDto) {
    return this.service.execute('refund', input);
  }
}
