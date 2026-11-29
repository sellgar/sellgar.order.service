import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddOrderExternalUuid1796100000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`CREATE FUNCTION generate_order_external_uuid() RETURNS text
      LANGUAGE plpgsql VOLATILE AS $$
      DECLARE
        alphabet constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
        bits bigint := ('x'||encode(substring(uuid_send(gen_random_uuid()) from 1 for 5),'hex'))::bit(40)::bigint;
        code text := '';
      BEGIN
        FOR position IN 1..8 LOOP
          code := substring(alphabet from ((bits & 31)+1)::int for 1)||code;
          bits := bits >> 5;
        END LOOP;
        RETURN substring(code from 1 for 4)||'-'||substring(code from 5 for 4);
      END $$`);
    await runner.query('ALTER TABLE orders ADD COLUMN external_uuid varchar(9)');
    await runner.query('CREATE UNIQUE INDEX orders_external_uuid_uq ON orders(external_uuid)');
    await runner.query(`DO $$ DECLARE target record; BEGIN
      FOR target IN SELECT uuid FROM orders WHERE external_uuid IS NULL LOOP
        LOOP
          BEGIN
            UPDATE orders SET external_uuid=generate_order_external_uuid() WHERE uuid=target.uuid;
            EXIT;
          EXCEPTION WHEN unique_violation THEN
          END;
        END LOOP;
      END LOOP;
    END $$`);
    await runner.query(`ALTER TABLE orders
      ALTER COLUMN external_uuid SET DEFAULT generate_order_external_uuid(),
      ALTER COLUMN external_uuid SET NOT NULL,
      ADD CONSTRAINT orders_external_uuid_format CHECK
        (external_uuid ~ '^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}$')`);
    await runner.query(`CREATE FUNCTION preserve_order_external_uuid() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.external_uuid IS DISTINCT FROM OLD.external_uuid THEN
          RAISE EXCEPTION 'Order external identifier is immutable';
        END IF;
        RETURN NEW;
      END $$`);
    await runner.query(`CREATE TRIGGER orders_external_uuid_immutable BEFORE UPDATE ON orders
      FOR EACH ROW EXECUTE FUNCTION preserve_order_external_uuid()`);
    await runner.query(`UPDATE command_request c SET result=jsonb_set(c.result,'{externalUuid}',to_jsonb(o.external_uuid))
      FROM orders o WHERE c.command_type IN ('order.draft.create','order.pay') AND c.result->>'uuid'=o.uuid::text`);
    await runner.query(`UPDATE command_request c SET result=jsonb_set(c.result,'{order,externalUuid}',to_jsonb(o.external_uuid))
      FROM orders o WHERE c.command_type='order.confirm' AND c.result->'order'->>'uuid'=o.uuid::text`);
    await runner.query('ALTER TABLE orders DROP COLUMN search_vector');
    await runner.query(`ALTER TABLE orders ADD COLUMN search_vector tsvector GENERATED ALWAYS AS
      (to_tsvector('simple',coalesce(email,'')||' '||coalesce(phone,'')||' '||uuid::text||' '||snapshot::text
        ||' '||external_uuid||' '||replace(external_uuid,'-',''))) STORED`);
    await runner.query('CREATE INDEX orders_admin_search_idx ON orders USING gin(search_vector)');
  }

  async down(runner: QueryRunner): Promise<void> {
    const [row] = await runner.query(
      'SELECT EXISTS(SELECT 1 FROM orders WHERE payment_due_at IS NOT NULL) AS present',
    );
    if (row.present) throw new Error('Cannot remove public identifiers of accepted orders');
    await runner.query('DROP TRIGGER orders_external_uuid_immutable ON orders');
    await runner.query('DROP FUNCTION preserve_order_external_uuid()');
    await runner.query('ALTER TABLE orders DROP COLUMN search_vector, DROP COLUMN external_uuid');
    await runner.query('DROP FUNCTION generate_order_external_uuid()');
    await runner.query(`ALTER TABLE orders ADD COLUMN search_vector tsvector GENERATED ALWAYS AS
      (to_tsvector('simple',coalesce(email,'')||' '||coalesce(phone,'')||' '||uuid::text||' '||snapshot::text)) STORED`);
    await runner.query('CREATE INDEX orders_admin_search_idx ON orders USING gin(search_vector)');
  }
}
