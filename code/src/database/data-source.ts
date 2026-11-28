import { existsSync } from 'node:fs';

import { DataSource } from 'typeorm';

import { OrderDatabaseOptions } from './order-database.options';

if (existsSync('.env')) process.loadEnvFile('.env');
export default new DataSource(OrderDatabaseOptions.create(process.env));
