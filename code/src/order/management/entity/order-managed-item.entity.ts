import { OrderItemStateEntity } from './order-item-state.entity';

export interface OrderManagedItemEntity extends OrderItemStateEntity {
  subtotal: string;
}
