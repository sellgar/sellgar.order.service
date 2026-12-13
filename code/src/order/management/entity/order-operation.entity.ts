import { IdentityOwner } from '../../../integration/identity/identity-owner.entity';
import { OrderOperationItemEntity } from './order-operation-item.entity';
import { OrderOperationRow } from './order-operation-row.entity';

export interface OrderOperationEntity {
  uuid: string;
  kind: OrderOperationRow['kind'];
  status: OrderOperationRow['status'];
  actorUuid: string;
  actor: IdentityOwner;
  actorType: OrderOperationRow['actor_type'];
  reason: string;
  amount: string;
  items: OrderOperationItemEntity[];
  createdAt: string;
  updatedAt: string;
  failureCode: string | null;
}
