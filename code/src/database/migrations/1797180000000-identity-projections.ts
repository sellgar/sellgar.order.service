import { MigrationInterface, QueryRunner } from 'typeorm';

export class IdentityProjections1797180000000 implements MigrationInterface {
  name = 'IdentityProjections1797180000000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`CREATE TABLE inbox_event (
      event_uuid uuid PRIMARY KEY,producer text NOT NULL,event_type text NOT NULL,schema_version integer NOT NULL,
      aggregate_type text NOT NULL,aggregate_uuid uuid NOT NULL,aggregate_version bigint NOT NULL,
      payload jsonb,status text NOT NULL,attempts integer NOT NULL DEFAULT 0,
      last_error text,received_at timestamptz NOT NULL DEFAULT now(),processed_at timestamptz
    )`);
    await runner.query(`CREATE TABLE sync_issue (
      event_uuid uuid PRIMARY KEY,reason text NOT NULL,expected_version bigint,
      created_at timestamptz NOT NULL DEFAULT now(),resolved_at timestamptz
    )`);
    await runner.query(
      `CREATE INDEX inbox_event_source_idx ON inbox_event(producer,aggregate_type,aggregate_uuid,aggregate_version)`,
    );
    await runner.query(`CREATE INDEX sync_issue_open_idx ON sync_issue(created_at) WHERE resolved_at IS NULL`);
    await runner.query(`CREATE TABLE identity_subject_snapshot (
      realm varchar(16) NOT NULL CHECK (realm IN ('staff','customer','guest')),
      uuid uuid NOT NULL,source_version bigint NOT NULL CHECK(source_version>0),payload jsonb NOT NULL,
      PRIMARY KEY(realm,uuid)
    )`);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE identity_subject_snapshot,sync_issue,inbox_event');
  }
}
