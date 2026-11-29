import { OrderManagementEntity } from '../management/entity/order-management.entity';
import { OrderStatus } from '../enum/order-status.enum';
import { OrderSelectionEntity } from './order-selection.entity';

export interface OrderEntity {
  management: OrderManagementEntity;
  uuid: string;
  externalUuid: string;
  version: string;
  status: OrderStatus;
  snapshotVersion: 1;
  snapshot: OrderSelectionEntity;
  email: string | null;
  phone: string | null;
  paymentUuid: string | null;
  paymentProvider: string | null;
  paymentDueAt: string | null;
  failureCode: string | null;
  createdAt: string;
  updatedAt: string;
}
