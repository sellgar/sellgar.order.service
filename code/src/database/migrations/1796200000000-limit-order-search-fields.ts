import { MigrationInterface, QueryRunner } from 'typeorm';

export class LimitOrderSearchFields1796200000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query('ALTER TABLE orders DROP COLUMN search_vector');
    await runner.query(`ALTER TABLE orders ADD COLUMN search_vector tsvector GENERATED ALWAYS AS
      (to_tsvector('simple',coalesce(email,'')||' '||coalesce(phone,'')||' '||replace(coalesce(phone,''),'+','')
        ||' '||external_uuid||' '||replace(external_uuid,'-',''))) STORED`);
    await runner.query('CREATE INDEX orders_admin_search_idx ON orders USING gin(search_vector)');
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('ALTER TABLE orders DROP COLUMN search_vector');
    await runner.query(`ALTER TABLE orders ADD COLUMN search_vector tsvector GENERATED ALWAYS AS
      (to_tsvector('simple',coalesce(email,'')||' '||coalesce(phone,'')||' '||uuid::text||' '||snapshot::text
        ||' '||external_uuid||' '||replace(external_uuid,'-',''))) STORED`);
    await runner.query('CREATE INDEX orders_admin_search_idx ON orders USING gin(search_vector)');
  }
}
