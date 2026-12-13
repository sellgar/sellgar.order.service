import { Column, Entity, JoinColumn, OneToOne, PrimaryColumn } from 'typeorm';

import { StaffAccountSnapshotModel } from './staff-account-snapshot.model';

@Entity('staff_profile_snapshot')
export class StaffProfileSnapshotModel {
  @PrimaryColumn('uuid')
  uuid: string;

  @Column({ name: 'account_uuid', type: 'uuid', unique: true })
  accountUuid: string;

  @JoinColumn({ name: 'account_uuid', foreignKeyConstraintName: 'staff_profile_snapshot_account_fk' })
  @OneToOne(() => StaffAccountSnapshotModel, { onDelete: 'RESTRICT' })
  account: StaffAccountSnapshotModel;

  @Column({ name: 'source_version', type: 'bigint' })
  sourceVersion: string;

  @Column({ type: 'varchar', length: 256, nullable: true })
  name: string | null;

  @Column({ type: 'varchar', length: 256, nullable: true })
  surname: string | null;

  @Column({ type: 'varchar', length: 256, nullable: true })
  patronymic: string | null;

  @Column({ name: 'synced_at', type: 'timestamptz', default: () => 'now()' })
  syncedAt: Date;
}
