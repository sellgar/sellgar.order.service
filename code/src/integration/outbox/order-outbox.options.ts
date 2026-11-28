import { OutboxModuleOptions } from '@sellgar/outbox';

export const ORDER_OUTBOX_OPTIONS: OutboxModuleOptions = {
  producer: 'order_srv',
  eventClientToken: 'ORDER_EVENT_CLIENT',
  aggregateIdField: 'aggregateUuid',
  storage: { aggregateIdColumn: 'aggregate_uuid', hasProducerColumn: false, exhaustedStatus: 'dead' },
};
