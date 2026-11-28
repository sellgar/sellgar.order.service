import { OrderManagedItemEntity } from './order-managed-item.entity';

export interface OrderManagementEntity {
  items: OrderManagedItemEntity[];
  currentTotal: string;
  paidAmount: string;
  refundedAmount: string;
  refundPendingAmount: string;
  refundDueAmount: string;
  inProcess: boolean;
}
