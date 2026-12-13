import { join } from 'node:path';

import { DataSourceOptions } from 'typeorm';

import { CustomerAccountSnapshotModel } from '../integration/identity/model/customer-account-snapshot.model';
import { CustomerProfileSnapshotModel } from '../integration/identity/model/customer-profile-snapshot.model';
import { StaffAccountSnapshotModel } from '../integration/identity/model/staff-account-snapshot.model';
import { StaffProfileSnapshotModel } from '../integration/identity/model/staff-profile-snapshot.model';
import { OrderListModel } from '../order/management/entity/order-list.model';

export class OrderDatabaseOptions {
  static create(env: NodeJS.ProcessEnv): DataSourceOptions {
    const schema = env.ORDER_DATABASE_SCHEMA ?? 'public';
    if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error('Invalid ORDER_DATABASE_SCHEMA');
    for (const name of ['DATABASE_HOST', 'DATABASE_USERNAME', 'DATABASE_PASSWORD', 'DATABASE_DATABASE_NAME']) {
      if (!env[name]) throw new Error(`Missing configuration: ${name}`);
    }
    return {
      type: 'postgres',
      host: env.DATABASE_HOST,
      port: Number(env.DATABASE_PORT ?? 5432),
      username: env.DATABASE_USERNAME,
      password: env.DATABASE_PASSWORD,
      database: env.DATABASE_DATABASE_NAME,
      schema,
      extra: { options: `-c search_path=${schema},public` },
      entities: [
        OrderListModel,
        CustomerAccountSnapshotModel,
        CustomerProfileSnapshotModel,
        StaffAccountSnapshotModel,
        StaffProfileSnapshotModel,
      ],
      migrations: [join(__dirname, 'migrations', '*.{ts,js}')],
      installExtensions: false,
      synchronize: false,
      migrationsRun: false,
      dropSchema: false,
    };
  }
}
