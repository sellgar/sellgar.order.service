import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddOrderPhone1795900000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`ALTER TABLE orders ADD COLUMN phone text
      CONSTRAINT orders_phone_format CHECK (phone IS NULL OR phone ~ '^[+][1-9][0-9]{7,14}$')`);
    await runner.query(`CREATE FUNCTION preserve_order_phone() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.status='draft' AND NEW.status<>'draft' AND NEW.phone IS NULL THEN
          RAISE EXCEPTION 'Order phone is required at confirmation';
        END IF;
        IF OLD.email IS NOT NULL AND NEW.phone IS DISTINCT FROM OLD.phone THEN
          RAISE EXCEPTION 'Order contact is immutable';
        END IF;
        RETURN NEW;
      END $$`);
    await runner.query(`CREATE TRIGGER orders_phone_immutable BEFORE UPDATE ON orders
      FOR EACH ROW EXECUTE FUNCTION preserve_order_phone()`);
    // Earlier agreements have no phone. Keep their durable command responses readable too.
    await runner.query(`UPDATE command_request SET result=result || '{"phone":null}'::jsonb
      WHERE command_type IN ('order.draft.create','order.pay') AND NOT result ? 'phone'`);
    await runner.query(`UPDATE command_request SET result=jsonb_set(result,'{order,phone}','null'::jsonb)
      WHERE command_type='order.confirm' AND NOT (result->'order') ? 'phone'`);
  }

  async down(runner: QueryRunner): Promise<void> {
    const [row] = await runner.query('SELECT EXISTS(SELECT 1 FROM orders WHERE phone IS NOT NULL) AS present');
    if (row.present) throw new Error('Cannot remove existing order contacts');
    await runner.query('DROP TRIGGER orders_phone_immutable ON orders');
    await runner.query('DROP FUNCTION preserve_order_phone()');
    await runner.query('ALTER TABLE orders DROP COLUMN phone');
    await runner.query(`UPDATE command_request SET result=result-'phone'
      WHERE command_type IN ('order.draft.create','order.pay')`);
    await runner.query(`UPDATE command_request SET result=result #- '{order,phone}'
      WHERE command_type='order.confirm'`);
  }
}
