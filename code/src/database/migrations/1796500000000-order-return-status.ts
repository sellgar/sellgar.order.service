import { MigrationInterface, QueryRunner } from 'typeorm';

export class OrderReturnStatus1796500000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await this.replaceChecks(runner, true);
    await runner.query(`UPDATE orders o SET status=CASE
      WHEN NOT EXISTS (SELECT 1 FROM jsonb_array_elements(o.item_state) i
        WHERE (i->>'returnedQuantity')::int <> (i->>'fulfilledQuantity')::int)
        THEN 'returned' ELSE 'partially_returned' END,
      version=version+1,updated_at=now()
      WHERE status='completed' AND EXISTS (SELECT 1 FROM jsonb_array_elements(o.item_state) i
        WHERE (i->>'returnedQuantity')::int > 0)`);
    // An already scheduled operation must not restore the old completed status.
    // Completed operations and command receipts remain historical results.
    await runner.query(`UPDATE order_operation op SET next_status=CASE
      WHEN NOT EXISTS (SELECT 1 FROM jsonb_array_elements(op.next_items) i
        WHERE (i->>'returnedQuantity')::int <> (i->>'fulfilledQuantity')::int)
        THEN 'returned' ELSE 'partially_returned' END
      WHERE status='processing' AND next_status='completed'
        AND kind IN ('return','restock','refund')
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(op.next_items) i
          WHERE (i->>'returnedQuantity')::int > 0)`);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`UPDATE orders SET status='completed',version=version+1,updated_at=now()
      WHERE status IN ('partially_returned','returned')`);
    await runner.query(`UPDATE order_operation SET next_status='completed'
      WHERE status='processing' AND next_status IN ('partially_returned','returned')`);
    await this.replaceChecks(runner, false);
  }

  private async replaceChecks(runner: QueryRunner, includeReturns: boolean): Promise<void> {
    const returns = includeReturns ? ",'partially_returned','returned'" : '';
    await runner.query('ALTER TABLE orders DROP CONSTRAINT orders_status_check');
    await runner.query('ALTER TABLE orders DROP CONSTRAINT orders_lifecycle_check');
    await runner.query(`ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK
      (status IN ('draft','confirming','ready','processing','paid','rejecting','rejected','expiring','expired','cancelled','completed'${returns}))`);
    await runner.query(`ALTER TABLE orders ADD CONSTRAINT orders_lifecycle_check CHECK ((
      (status='draft' AND email IS NULL AND access_token_hash IS NULL AND step IS NULL AND payment_due_at IS NULL)
      OR (status='confirming' AND email IS NOT NULL AND access_token_hash IS NOT NULL AND step IN ('prepare_cart','reserve_stock') AND payment_due_at IS NULL)
      OR (status='rejecting' AND email IS NOT NULL AND access_token_hash IS NOT NULL AND step IN ('release_stock','cancel_cart') AND payment_due_at IS NULL)
      OR (status='rejected' AND email IS NOT NULL AND access_token_hash IS NOT NULL AND step IS NULL AND payment_due_at IS NULL)
      OR (status IN ('ready','expired','cancelled','completed'${returns}) AND email IS NOT NULL AND access_token_hash IS NOT NULL AND step IS NULL AND payment_due_at IS NOT NULL)
      OR (status='processing' AND email IS NOT NULL AND access_token_hash IS NOT NULL AND payment_due_at IS NOT NULL AND payment_uuid IS NOT NULL AND (step IS NULL OR step='start_payment'))
      OR (status='paid' AND email IS NOT NULL AND access_token_hash IS NOT NULL AND payment_due_at IS NOT NULL AND payment_uuid IS NOT NULL AND step IS NULL)
      OR (status='expiring' AND email IS NOT NULL AND access_token_hash IS NOT NULL AND step='release_stock' AND payment_due_at IS NOT NULL)) IS TRUE)`);
  }
}
