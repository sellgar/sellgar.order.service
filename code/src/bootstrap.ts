import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { InboxHandlerRegistry, InboxReceiver, InboxRmqServer } from '@sellgar/outbox';

import { IdentityProjectionRecoveryService } from './integration/identity/identity-projection-recovery.service';

import { AppModule } from './app.module';
import { RpcHttpExceptionFilter } from './common/rpc-http-exception.filter';
import { HealthController } from './health/health.controller';

export async function createOrderApplication() {
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new RpcHttpExceptionFilter());
  const config = app.get(ConfigService);
  const urls = [
    {
      hostname: config.getOrThrow<string>('AMQP_HOSTNAME'),
      port: Number(config.get('AMQP_PORT', 5672)),
      username: config.getOrThrow<string>('AMQP_USERNAME'),
      password: config.getOrThrow<string>('AMQP_PASSWORD'),
    },
  ];
  const eventQueue = config.getOrThrow<string>('AMQP_ORDER_SRV_EVENT_QUEUE');
  const consumer = app.connectMicroservice<MicroserviceOptions>(
    {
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
        queue: config.getOrThrow('AMQP_ORDER_SRV_COMMAND_QUEUE'),
        queueOptions: { durable: true },
        persistent: true,
      },
    },
    { inheritAppConfig: true },
  );
  consumer.status.subscribe((status) =>
    app
      .get(HealthController)
      .setConsumerConnected('commands', status === 'connected' || status === 'unblocked'),
  );
  const events = app.connectMicroservice({
    strategy: new InboxRmqServer(
      { urls, queue: eventQueue, persistent: true, exchange: config.getOrThrow('AMQP_EVENTS_EXCHANGE') },
      app.get(InboxReceiver),
      app.get(InboxHandlerRegistry),
    ),
  });
  events.status.subscribe((status) =>
    app
      .get(HealthController)
      .setConsumerConnected('events', status === 'connected' || status === 'unblocked'),
  );
  await app.init();
  await app.startAllMicroservices();
  app.get(IdentityProjectionRecoveryService).start();
  return app;
}
