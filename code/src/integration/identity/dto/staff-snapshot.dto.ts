import { Equals } from 'class-validator';

import { AccountSnapshotDto } from './account-snapshot.dto';

export class StaffSnapshotDto extends AccountSnapshotDto {
  @Equals('staff')
  realm: 'staff';
}
