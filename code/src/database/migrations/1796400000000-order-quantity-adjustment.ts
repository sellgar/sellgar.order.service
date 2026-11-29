import { MigrationInterface, QueryRunner } from 'typeorm';

export class OrderQuantityAdjustment1796400000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query('ALTER TABLE order_operation DROP CONSTRAINT order_operation_kind_check');
    await runner.query(`ALTER TABLE order_operation ADD CONSTRAINT order_operation_kind_check
      CHECK(kind IN ('adjust','reduce','cancel','fulfill','return','restock','refund'))`);
  }

  async down(runner: QueryRunner): Promise<void> {
    const [row] = await runner.query(
      "SELECT EXISTS(SELECT 1 FROM order_operation WHERE kind='adjust') AS present",
    );
    if (row.present) throw new Error('Cannot remove order adjustment history');
    await runner.query('ALTER TABLE order_operation DROP CONSTRAINT order_operation_kind_check');
    await runner.query(`ALTER TABLE order_operation ADD CONSTRAINT order_operation_kind_check
      CHECK(kind IN ('reduce','cancel','fulfill','return','restock','refund'))`);
  }
}
