export enum OrderEvent {
  CONFIRM = 'confirm',
  RESERVED = 'reserved',
  PAY = 'pay',
  PAYMENT_SUCCEEDED = 'payment_succeeded',
  PAYMENT_FAILED = 'payment_failed',
  REJECT = 'reject',
  CANCELLED = 'cancelled',
  EXPIRE = 'expire',
  RELEASED = 'released',
}
