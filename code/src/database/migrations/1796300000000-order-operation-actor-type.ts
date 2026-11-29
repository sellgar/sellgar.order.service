import { MigrationInterface, QueryRunner } from 'typeorm';

export class OrderOperationActorType1796300000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(
      "ALTER TABLE order_operation ADD COLUMN actor_type text NOT NULL DEFAULT 'staff' CHECK(actor_type IN ('staff','customer'))",
    );
    await runner.query(`UPDATE command_request SET result=jsonb_set(result,'{operations}',
      (SELECT coalesce(jsonb_agg(operation||jsonb_build_object('actorType','staff')),'[]'::jsonb)
      FROM jsonb_array_elements(result->'operations') operation))
      WHERE command_type LIKE 'order.admin.%' AND jsonb_typeof(result->'operations')='array'`);
  }

  async down(runner: QueryRunner): Promise<void> {
    const [row] = await runner.query(
      "SELECT EXISTS(SELECT 1 FROM order_operation WHERE actor_type='customer') AS present",
    );
    if (row.present) throw new Error('Cannot remove customer cancellation history');
    await runner.query('ALTER TABLE order_operation DROP COLUMN actor_type');
    await runner.query(`UPDATE command_request SET result=jsonb_set(result,'{operations}',
      (SELECT coalesce(jsonb_agg(operation-'actorType'),'[]'::jsonb) FROM jsonb_array_elements(result->'operations') operation))
      WHERE command_type LIKE 'order.admin.%' AND jsonb_typeof(result->'operations')='array'`);
  }
}
