import { Column, Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';

import { CustomerAccountSnapshotModel } from '../../../integration/identity/model/customer-account-snapshot.model';

@Entity('orders')
export class OrderListModel {
  @PrimaryColumn('uuid')
  uuid: string;

  @Column({ name: 'owner_uuid', type: 'uuid' })
  ownerUuid: string;

  @Column({ type: 'timestamptz', name: 'created_at' })
  createdAt: Date;

  @JoinColumn({ name: 'owner_uuid', foreignKeyConstraintName: 'orders_customer_account_fk' })
  @ManyToOne(() => CustomerAccountSnapshotModel, { onDelete: 'RESTRICT' })
  customer: CustomerAccountSnapshotModel;
}
