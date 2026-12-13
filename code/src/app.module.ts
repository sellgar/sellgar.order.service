import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { TypeOrmModule } from '@nestjs/typeorm';
import { OutboxModule } from '@sellgar/outbox';
import { PaginationModule } from '@sellgar/pagination';

import { IdentityProjectionRepository } from './integration/identity/identity-projection.repository';
import { IdentityProjectionController } from './integration/identity/identity-projection.controller';
import {
  IdentityProjectionRecoveryService,
  IDENTITY_PROJECTION_SOURCE,
} from './integration/identity/identity-projection-recovery.service';

import { OrderDatabaseOptions } from './database/order-database.options';
import { HealthController } from './health/health.controller';
import { CommerceGateway } from './integration/commerce/commerce.gateway';
import { OrderEventsRepository } from './integration/outbox/order-events.repository';
import { ORDER_OUTBOX_OPTIONS } from './integration/outbox/order-outbox.options';
import { PaymentEventsController } from './integration/payment/payment-events.controller';
import { PaymentResultService } from './integration/payment/payment-result.service';
import { PaymentGateway } from './integration/payment/payment.gateway';
import { RefundEventsController } from './integration/payment/refund-events.controller';
import { RefundResultService } from './integration/payment/refund-result.service';
import { OrderController } from './order/controller/order.controller';
import { OrderAdminController } from './order/management/controller/order-admin.controller';
import { OrderAdminQueryRepository } from './order/management/repository/order-admin-query.repository';
import { OrderOperationWorkRepository } from './order/management/repository/order-operation-work.repository';
import { OrderOperationRepository } from './order/management/repository/order-operation.repository';
import { OrderAdminService } from './order/management/service/order-admin.service';
import { OrderManagementStateMachine } from './order/management/service/order-management-state-machine';
import { OrderOperationPlanner } from './order/management/service/order-operation-planner';
import { OrderOperationProcessorService } from './order/management/service/order-operation-processor.service';
import { OrderCommandRepository } from './order/repository/order-command.repository';
import { OrderQueryRepository } from './order/repository/order-query.repository';
import { OrderWorkRepository } from './order/repository/order-work.repository';
import { OrderCancellationService } from './order/service/order-cancellation.service';
import { OrderConfirmationService } from './order/service/order-confirmation.service';
import { OrderProcessorService } from './order/service/order-processor.service';
import { OrderSnapshotFactory } from './order/service/order-snapshot.factory';
import { OrderStateMachine } from './order/service/order-state-machine';
import { OrderWorkerService } from './order/service/order-worker.service';
import { OrderService } from './order/service/order.service';

const clients = [
  { name: IDENTITY_PROJECTION_SOURCE, queue: 'AMQP_IDENTITY_SRV_COMMAND_QUEUE' },
  { name: 'ORDER_CART_CLIENT', queue: 'AMQP_CART_SRV_COMMAND_QUEUE' },
  { name: 'ORDER_STORE_CLIENT', queue: 'AMQP_STORE_SRV_COMMAND_QUEUE' },
  { name: 'ORDER_PAYMENT_CLIENT', queue: 'AMQP_PAYMENT_SRV_COMMAND_QUEUE' },
  { name: ORDER_OUTBOX_OPTIONS.eventClientToken, queue: null },
];

@Module({
  imports: [
    PaginationModule,
    ConfigModule.forRoot({ isGlobal: true, envFilePath: '.env' }),
    TypeOrmModule.forRootAsync({ useFactory: () => OrderDatabaseOptions.create(process.env) }),
    ClientsModule.registerAsync({
      isGlobal: true,
      clients: clients.map((client) => ({
        name: client.name,
        inject: [ConfigService],
        useFactory: (config: ConfigService) => ({
          transport: Transport.RMQ,
          options: {
            urls: [
              {
                hostname: config.getOrThrow('AMQP_HOSTNAME'),
                port: Number(config.get('AMQP_PORT', 5672)),
                username: config.getOrThrow('AMQP_USERNAME'),
                password: config.getOrThrow('AMQP_PASSWORD'),
              },
            ],
            queue: client.queue ? config.getOrThrow<string>(client.queue) : '',
            queueOptions: client.queue ? { durable: true } : { durable: false, autoDelete: true },
            persistent: true,
            ...(client.queue
              ? {}
              : {
                  exchange: config.getOrThrow('AMQP_EVENTS_EXCHANGE'),
                  exchangeType: 'topic',
                  wildcards: true,
                }),
          },
        }),
      })),
    }),
    OutboxModule.forRoot(ORDER_OUTBOX_OPTIONS),
  ],
  controllers: [
    IdentityProjectionController,
    OrderController,
    HealthController,
    PaymentEventsController,
    RefundEventsController,
    OrderAdminController,
  ],
  providers: [
    IdentityProjectionRepository,
    IdentityProjectionRecoveryService,
    RefundResultService,
    OrderAdminQueryRepository,
    OrderOperationWorkRepository,
    OrderAdminService,
    OrderOperationRepository,
    OrderCancellationService,
    OrderManagementStateMachine,
    OrderOperationPlanner,
    OrderOperationProcessorService,
    CommerceGateway,
    OrderEventsRepository,
    OrderCommandRepository,
    OrderQueryRepository,
    OrderWorkRepository,
    OrderProcessorService,
    OrderSnapshotFactory,
    OrderStateMachine,
    OrderWorkerService,
    OrderService,
    OrderConfirmationService,
    PaymentGateway,
    PaymentResultService,
  ],
})
export class AppModule {}
