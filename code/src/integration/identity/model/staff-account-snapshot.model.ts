import { Column, Entity, OneToOne, PrimaryColumn } from 'typeorm';

import { IdentityAccountStatus } from '../identity-account-status';
import { StaffProfileSnapshotModel } from './staff-profile-snapshot.model';

@Entity('staff_account_snapshot')
export class StaffAccountSnapshotModel {
  @PrimaryColumn('uuid')
  uuid: string;

  @Column({ name: 'source_version', type: 'bigint' })
  sourceVersion: string;

  @Column({ type: 'varchar', length: 32 })
  status: IdentityAccountStatus;

  @Column({ name: 'synced_at', type: 'timestamptz', default: () => 'now()' })
  syncedAt: Date;

  @OneToOne(() => StaffProfileSnapshotModel, (profile) => profile.account)
  profile: StaffProfileSnapshotModel | null;
}
