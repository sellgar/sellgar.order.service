import { MigrationInterface, QueryRunner } from 'typeorm';
import { stageFileLocations } from './support/file-locations';

export class OrderImageLocations1798766404000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    if (!runner.isTransactionActive) throw new Error('Order image migration requires a transaction');
    await stageFileLocations(runner);
    const [missing] =
      await runner.query(`SELECT count(*)::int AS n FROM orders o CROSS JOIN LATERAL jsonb_array_elements(o.snapshot->'items') item
      LEFT JOIN legacy_file_location f ON item->>'imagePath'='/images/'||f.uuid::text
      WHERE item->>'imagePath' LIKE '/images/%' AND f.uuid IS NULL`);
    if (missing.n) throw new Error('File location manifest does not cover frozen Order images');
    // Change only the representation of the same image. The immutable-agreement guard is restored before commit.
    await runner.query('ALTER TABLE orders DISABLE TRIGGER orders_agreement_immutable');
    await runner.query(`UPDATE orders o SET snapshot=jsonb_set(snapshot,'{items}',(
      SELECT jsonb_agg(CASE WHEN item->>'imagePath' LIKE '/images/%'
        THEN item||jsonb_build_object('imageSource','s3','imagePath',f.path)
        WHEN item->>'imagePath' IS NULL THEN item||jsonb_build_object('imageSource',NULL)
        ELSE item END ORDER BY position)
      FROM jsonb_array_elements(o.snapshot->'items') WITH ORDINALITY AS entry(item,position)
      LEFT JOIN legacy_file_location f ON item->>'imagePath'='/images/'||f.uuid::text
    )) WHERE jsonb_array_length(snapshot->'items')>0`);
    await runner.query('ALTER TABLE orders ENABLE TRIGGER orders_agreement_immutable');
  }
  async down(): Promise<void> {
    throw new Error('Restore the pre-migration backup to recover previous frozen image locations');
  }
}
