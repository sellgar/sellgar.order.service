import { OrderItemStateEntity } from '../management/entity/order-item-state.entity';
import { OrderStatus } from '../enum/order-status.enum';
import { OrderStep } from '../enum/order-step.enum';
import { OrderSelectionEntity } from './order-selection.entity';

export interface OrderRow {
  uuid: string;
  external_uuid: string;
  owner_uuid: string;
  shop_uuid: string;
  cart_uuid: string;
  checkout_uuid: string;
  reservation_uuid: string;
  item_state: OrderItemStateEntity[];
  current_total: string;
  paid_amount: string;
  refunded_amount: string;
  refund_pending_amount: string;
  payment_amount: string | null;
  management_busy: boolean;
  version: string;
  status: OrderStatus;
  step: OrderStep | null;
  command_ids: Record<OrderStep, string>;
  snapshot: OrderSelectionEntity;
  email: string | null;
  phone: string | null;
  payment_uuid: string | null;
  payment_provider: string | null;
  payment_source_version: string;
  payment_due_at: Date | null;
  failure_code: string | null;
  lease_uuid: string | null;
  created_at: Date;
  updated_at: Date;
}
