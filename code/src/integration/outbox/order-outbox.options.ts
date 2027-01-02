import { MessagingOptions } from '@sellgar/outbox';

export const ORDER_OUTBOX_OPTIONS: MessagingOptions = {
  producer: 'order_srv',
  eventClientToken: 'ORDER_EVENT_CLIENT',
};
