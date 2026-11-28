import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateOrders1795850000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`CREATE TABLE orders (
      uuid uuid PRIMARY KEY, owner_uuid uuid NOT NULL, shop_uuid uuid NOT NULL, cart_uuid uuid NOT NULL,
      checkout_uuid uuid NOT NULL UNIQUE, reservation_uuid uuid NOT NULL UNIQUE,
      status text NOT NULL DEFAULT 'draft', step text, command_ids jsonb NOT NULL,
      version bigint NOT NULL DEFAULT 1 CHECK(version>0), snapshot jsonb NOT NULL,
      email text, access_token_hash text UNIQUE, payment_due_at timestamptz, failure_code text,
      payment_uuid uuid UNIQUE,payment_provider text,payment_source_version bigint NOT NULL DEFAULT 0 CHECK(payment_source_version>=0),
      lease_uuid uuid, lease_until timestamptz, next_attempt_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      CHECK(status IN ('draft','confirming','ready','processing','paid','rejecting','rejected','expiring','expired')),
      CHECK(((status='draft' AND email IS NULL AND access_token_hash IS NULL AND step IS NULL AND payment_due_at IS NULL)
        OR (status='confirming' AND email IS NOT NULL AND access_token_hash IS NOT NULL AND step IN ('prepare_cart','reserve_stock') AND payment_due_at IS NULL)
        OR (status='rejecting' AND email IS NOT NULL AND access_token_hash IS NOT NULL AND step IN ('release_stock','cancel_cart') AND payment_due_at IS NULL)
        OR (status='rejected' AND email IS NOT NULL AND access_token_hash IS NOT NULL AND step IS NULL AND payment_due_at IS NULL)
        OR (status IN ('ready','expired') AND email IS NOT NULL AND access_token_hash IS NOT NULL AND step IS NULL AND payment_due_at IS NOT NULL)
        OR (status='processing' AND email IS NOT NULL AND access_token_hash IS NOT NULL AND payment_due_at IS NOT NULL AND payment_uuid IS NOT NULL AND (step IS NULL OR step='start_payment'))
        OR (status='paid' AND email IS NOT NULL AND access_token_hash IS NOT NULL AND payment_due_at IS NOT NULL AND payment_uuid IS NOT NULL AND step IS NULL)
        OR (status='expiring' AND email IS NOT NULL AND access_token_hash IS NOT NULL AND step='release_stock' AND payment_due_at IS NOT NULL)) IS TRUE),
      CHECK((lease_uuid IS NULL)=(lease_until IS NULL)),
      CHECK((jsonb_typeof(snapshot)='object' AND snapshot->>'cartUuid'=cart_uuid::text
        AND snapshot->>'ownerUuid'=owner_uuid::text AND snapshot->'shop'->>'uuid'=shop_uuid::text) IS TRUE)
    )`);
    await runner.query(
      `CREATE INDEX orders_owner_shop_idx ON orders(owner_uuid,shop_uuid,created_at DESC,uuid)`,
    );
    await runner.query(
      `CREATE INDEX orders_pending_idx ON orders(next_attempt_at,uuid) WHERE step IS NOT NULL`,
    );
    await runner.query(`CREATE INDEX orders_expiry_idx ON orders(payment_due_at,uuid) WHERE status='ready'`);
    await runner.query(`CREATE FUNCTION preserve_order_agreement() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF (NEW.snapshot,NEW.owner_uuid,NEW.shop_uuid,NEW.cart_uuid,NEW.checkout_uuid,NEW.reservation_uuid,NEW.command_ids)
          IS DISTINCT FROM (OLD.snapshot,OLD.owner_uuid,OLD.shop_uuid,OLD.cart_uuid,OLD.checkout_uuid,OLD.reservation_uuid,OLD.command_ids)
          OR (OLD.email IS NOT NULL AND (NEW.email,NEW.access_token_hash) IS DISTINCT FROM (OLD.email,OLD.access_token_hash)) THEN
          RAISE EXCEPTION 'Order agreement is immutable';
        END IF;
        RETURN NEW;
      END $$`);
    await runner.query(
      `CREATE TRIGGER orders_agreement_immutable BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION preserve_order_agreement()`,
    );
    await runner.query(`CREATE TABLE command_request (
      command_id uuid PRIMARY KEY, command_type text NOT NULL, request_hash text NOT NULL,
      result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
    )`);
    await runner.query(`CREATE TABLE outbox_event (
      uuid uuid PRIMARY KEY,aggregate_type text NOT NULL,aggregate_uuid uuid NOT NULL,aggregate_version bigint NOT NULL,
      event_type text NOT NULL,schema_version integer NOT NULL DEFAULT 1,payload jsonb NOT NULL,
      occurred_at timestamptz NOT NULL DEFAULT now(),status text NOT NULL DEFAULT 'pending',attempts integer NOT NULL DEFAULT 0,
      next_attempt_at timestamptz DEFAULT now(),processing_started_at timestamptz,published_at timestamptz,last_error text
    )`);
    await runner.query(`CREATE INDEX outbox_event_pending_idx ON outbox_event(status,next_attempt_at)`);
    await runner.query(
      `CREATE UNIQUE INDEX outbox_event_aggregate_version_uq ON outbox_event(aggregate_type,aggregate_uuid,aggregate_version)`,
    );
  }

  async down(runner: QueryRunner): Promise<void> {
    const [row] = await runner.query('SELECT EXISTS(SELECT 1 FROM orders) AS present');
    if (row.present) throw new Error('Cannot remove existing order agreements');
    await runner.query('DROP TABLE outbox_event,command_request,orders');
    await runner.query('DROP FUNCTION preserve_order_agreement()');
  }
}
