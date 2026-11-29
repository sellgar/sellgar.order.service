import { OrderOperationRow } from './order-operation-row.entity';

export interface OrderOperationRequest {
  commandId: string;
  kind: OrderOperationRow['kind'];
  actorUuid: string;
  actorType: 'staff' | 'customer';
  reason: string;
}
