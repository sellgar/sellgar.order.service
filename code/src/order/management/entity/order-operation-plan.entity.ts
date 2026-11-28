import { OrderStatus } from '../../enum/order-status.enum';
import { OrderItemStateEntity } from './order-item-state.entity';
import { OrderOperationItemEntity } from './order-operation-item.entity';

export interface OrderOperationPlan {
  items: OrderOperationItemEntity[];
  nextItems: OrderItemStateEntity[];
  total: string;
  amount: string;
  status: OrderStatus;
}
