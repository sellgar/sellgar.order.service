import { OrderStatus } from '../../enum/order-status.enum';
import { OrderItemStateEntity } from './order-item-state.entity';
import { OrderOperationItemEntity } from './order-operation-item.entity';

export interface OrderOperationRow {
  uuid: string;
  order_uuid: string;
  kind: 'adjust' | 'reduce' | 'cancel' | 'fulfill' | 'return' | 'restock' | 'refund';
  status: 'processing' | 'completed' | 'failed';
  actor_uuid: string;
  actor_type: 'staff' | 'customer';
  reason: string;
  amount: string;
  items: OrderOperationItemEntity[];
  next_items: OrderItemStateEntity[];
  next_total: string;
  next_status: OrderStatus;
  step: 'stock' | 'refund' | 'refund_wait' | 'done';
  stock_command_uuid: string;
  refund_uuid: string;
  refund_source_version: string;
  lease_uuid: string | null;
  failure_code: string | null;
  created_at: Date;
  updated_at: Date;
}
