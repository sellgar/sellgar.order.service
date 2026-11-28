import { MigrationInterface, QueryRunner } from 'typeorm';

export class OrderManagement1796000000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`ALTER TABLE orders
      ADD COLUMN item_state jsonb NOT NULL DEFAULT '[]',
      ADD COLUMN current_total numeric(14,2) NOT NULL DEFAULT 0 CHECK(current_total>=0),
      ADD COLUMN paid_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK(paid_amount>=0),
      ADD COLUMN refunded_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK(refunded_amount>=0),
      ADD COLUMN refund_pending_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK(refund_pending_amount>=0),
      ADD COLUMN payment_amount numeric(14,2),
      ADD COLUMN management_busy boolean NOT NULL DEFAULT false,
      ADD CHECK (refunded_amount + refund_pending_amount <= paid_amount)`);
    await runner.query(`CREATE FUNCTION initialize_order_management() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        NEW.item_state := (SELECT jsonb_agg(jsonb_build_object('recordUuid', i->>'recordUuid',
          'quantity',(i->>'quantity')::int,'cancelledQuantity',0,'fulfilledQuantity',0,'returnedQuantity',0,'restockedQuantity',0))
          FROM jsonb_array_elements(NEW.snapshot->'items') i);
        NEW.current_total := (NEW.snapshot->>'itemsTotal')::numeric;
        RETURN NEW;
      END $$`);
    await runner.query(`CREATE TRIGGER orders_management_initialize BEFORE INSERT ON orders
      FOR EACH ROW EXECUTE FUNCTION initialize_order_management()`);
    await runner.query(`UPDATE orders SET item_state=(SELECT jsonb_agg(jsonb_build_object('recordUuid',i->>'recordUuid',
      'quantity',(i->>'quantity')::int,'cancelledQuantity',0,'fulfilledQuantity',0,'returnedQuantity',0,'restockedQuantity',0))
      FROM jsonb_array_elements(snapshot->'items') i),current_total=(snapshot->>'itemsTotal')::numeric,
      paid_amount=CASE WHEN status='paid' THEN (snapshot->>'itemsTotal')::numeric ELSE 0 END,
      payment_amount=CASE WHEN status IN ('processing','paid') THEN (snapshot->>'itemsTotal')::numeric ELSE NULL END`);
    const checks: { conname: string }[] = await runner.query(`SELECT conname FROM pg_constraint
      WHERE conrelid='orders'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%status%'`);
    for (const check of checks)
      await runner.query('ALTER TABLE orders DROP CONSTRAINT "' + check.conname.replace(/"/g, '""') + '"');
    await runner.query(`ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK
      (status IN ('draft','confirming','ready','processing','paid','rejecting','rejected','expiring','expired','cancelled','completed'))`);
    await runner.query(`ALTER TABLE orders ADD CONSTRAINT orders_lifecycle_check CHECK ((
      (status='draft' AND email IS NULL AND access_token_hash IS NULL AND step IS NULL AND payment_due_at IS NULL)
      OR (status='confirming' AND email IS NOT NULL AND access_token_hash IS NOT NULL AND step IN ('prepare_cart','reserve_stock') AND payment_due_at IS NULL)
      OR (status='rejecting' AND email IS NOT NULL AND access_token_hash IS NOT NULL AND step IN ('release_stock','cancel_cart') AND payment_due_at IS NULL)
      OR (status='rejected' AND email IS NOT NULL AND access_token_hash IS NOT NULL AND step IS NULL AND payment_due_at IS NULL)
      OR (status IN ('ready','expired','cancelled','completed') AND email IS NOT NULL AND access_token_hash IS NOT NULL AND step IS NULL AND payment_due_at IS NOT NULL)
      OR (status='processing' AND email IS NOT NULL AND access_token_hash IS NOT NULL AND payment_due_at IS NOT NULL AND payment_uuid IS NOT NULL AND (step IS NULL OR step='start_payment'))
      OR (status='paid' AND email IS NOT NULL AND access_token_hash IS NOT NULL AND payment_due_at IS NOT NULL AND payment_uuid IS NOT NULL AND step IS NULL)
      OR (status='expiring' AND email IS NOT NULL AND access_token_hash IS NOT NULL AND step='release_stock' AND payment_due_at IS NOT NULL)) IS TRUE)`);
    // A saved response stays a historical response; backfill from its own agreement, not today's row.
    await runner.query(`WITH receipts AS (
      SELECT command_id,command_type,CASE WHEN command_type='order.confirm' THEN result->'order' ELSE result END AS order_view
      FROM command_request WHERE command_type IN ('order.draft.create','order.pay','order.confirm')
    ), views AS (SELECT command_id,command_type,jsonb_build_object(
      'items',(SELECT jsonb_agg(jsonb_build_object('recordUuid',i->>'recordUuid','quantity',(i->>'quantity')::int,
        'cancelledQuantity',0,'fulfilledQuantity',0,'returnedQuantity',0,'restockedQuantity',0,'subtotal',i->>'subtotal'))
        FROM jsonb_array_elements(order_view->'snapshot'->'items') i),
      'currentTotal',order_view->'snapshot'->>'itemsTotal',
      'paidAmount',CASE WHEN order_view->>'status'='paid' THEN order_view->'snapshot'->>'itemsTotal' ELSE '0.00' END,
      'refundedAmount','0.00','refundPendingAmount','0.00','refundDueAmount','0.00','inProcess',false) AS management FROM receipts)
      UPDATE command_request c SET result=CASE WHEN v.command_type='order.confirm'
      THEN jsonb_set(c.result,'{order,management}',v.management) ELSE c.result||jsonb_build_object('management',v.management) END
      FROM views v WHERE v.command_id=c.command_id`);
    await runner.query(`CREATE TABLE order_operation (
      uuid uuid PRIMARY KEY,order_uuid uuid NOT NULL REFERENCES orders(uuid) ON DELETE RESTRICT,
      kind text NOT NULL CHECK(kind IN ('reduce','cancel','fulfill','return','restock','refund')),
      status text NOT NULL DEFAULT 'processing' CHECK(status IN ('processing','completed','failed')),
      actor_uuid uuid NOT NULL,reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 512),
      amount numeric(14,2) NOT NULL CHECK(amount>=0),items jsonb NOT NULL,
      next_items jsonb NOT NULL,next_total numeric(14,2) NOT NULL CHECK(next_total>=0),next_status text NOT NULL,
      step text NOT NULL CHECK(step IN ('stock','refund','refund_wait','done')),
      stock_command_uuid uuid NOT NULL,refund_uuid uuid NOT NULL UNIQUE,refund_source_version bigint NOT NULL DEFAULT 0,
      lease_uuid uuid,lease_until timestamptz,next_attempt_at timestamptz NOT NULL DEFAULT now(),
      failure_code text,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now())`);
    await runner.query(
      `CREATE UNIQUE INDEX order_operation_active_idx ON order_operation(order_uuid) WHERE status='processing'`,
    );
    await runner.query(
      `CREATE INDEX order_operation_work_idx ON order_operation(next_attempt_at,uuid) WHERE status='processing'`,
    );
    await runner.query(`CREATE INDEX orders_admin_created_idx ON orders(created_at DESC,uuid)`);
    await runner.query(
      `CREATE INDEX orders_admin_shop_created_idx ON orders(shop_uuid,created_at DESC,uuid)`,
    );
    await runner.query(`ALTER TABLE orders ADD COLUMN search_vector tsvector GENERATED ALWAYS AS
      (to_tsvector('simple',coalesce(email,'')||' '||coalesce(phone,'')||' '||uuid::text||' '||snapshot::text)) STORED`);
    await runner.query('CREATE INDEX orders_admin_search_idx ON orders USING gin(search_vector)');
  }

  async down(runner: QueryRunner): Promise<void> {
    const [row] = await runner.query('SELECT EXISTS(SELECT 1 FROM order_operation) AS present');
    if (row.present) throw new Error('Cannot remove order management history');
    await runner.query('DROP TABLE order_operation');
    await runner.query('DROP TRIGGER orders_management_initialize ON orders');
    await runner.query('DROP FUNCTION initialize_order_management()');
    await runner.query(`ALTER TABLE orders DROP COLUMN item_state,DROP COLUMN current_total,DROP COLUMN paid_amount,
      DROP COLUMN refunded_amount,DROP COLUMN refund_pending_amount,DROP COLUMN payment_amount,DROP COLUMN management_busy,DROP COLUMN search_vector`);
    await runner.query('DROP INDEX orders_admin_created_idx');
    await runner.query('DROP INDEX orders_admin_shop_created_idx');
    await runner.query('ALTER TABLE orders DROP CONSTRAINT orders_status_check');
    await runner.query('ALTER TABLE orders DROP CONSTRAINT orders_lifecycle_check');
    // The original schema migration remains the source for its lifecycle constraint.
    await runner.query(`ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK
      (status IN ('draft','confirming','ready','processing','paid','rejecting','rejected','expiring','expired'))`);
    await runner.query(`ALTER TABLE orders ADD CONSTRAINT orders_lifecycle_check CHECK ((
      (status='draft' AND email IS NULL AND access_token_hash IS NULL AND step IS NULL AND payment_due_at IS NULL)
      OR (status='confirming' AND email IS NOT NULL AND access_token_hash IS NOT NULL AND step IN ('prepare_cart','reserve_stock') AND payment_due_at IS NULL)
      OR (status='rejecting' AND email IS NOT NULL AND access_token_hash IS NOT NULL AND step IN ('release_stock','cancel_cart') AND payment_due_at IS NULL)
      OR (status='rejected' AND email IS NOT NULL AND access_token_hash IS NOT NULL AND step IS NULL AND payment_due_at IS NULL)
      OR (status IN ('ready','expired') AND email IS NOT NULL AND access_token_hash IS NOT NULL AND step IS NULL AND payment_due_at IS NOT NULL)
      OR (status='processing' AND email IS NOT NULL AND access_token_hash IS NOT NULL AND payment_due_at IS NOT NULL AND payment_uuid IS NOT NULL AND (step IS NULL OR step='start_payment'))
      OR (status='paid' AND email IS NOT NULL AND access_token_hash IS NOT NULL AND payment_due_at IS NOT NULL AND payment_uuid IS NOT NULL AND step IS NULL)
      OR (status='expiring' AND email IS NOT NULL AND access_token_hash IS NOT NULL AND step='release_stock' AND payment_due_at IS NOT NULL)) IS TRUE)`);
    await runner.query(
      `UPDATE command_request SET result=result-'management' WHERE command_type IN ('order.draft.create','order.pay')`,
    );
    await runner.query(
      `UPDATE command_request SET result=result #- '{order,management}' WHERE command_type='order.confirm'`,
    );
  }
}
