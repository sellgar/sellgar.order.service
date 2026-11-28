import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('orders')
export class OrderListModel {
  @PrimaryColumn('uuid') uuid: string;
  @Column({ type: 'timestamptz', name: 'created_at' }) createdAt: Date;
}
