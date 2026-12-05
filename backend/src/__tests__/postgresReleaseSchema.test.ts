import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PostgresDb } from '../services/postgresDb';
import { preparePostgresCompatibility } from '../services/db';
import postgres from 'postgres';
import { expect, it } from 'vitest';
import { applyPostgresReleaseSchema } from '../scripts/applyPostgresReleaseSchema';

const fixture = process.env.LITE_ECONOMY_TEST_POSTGRES;
it.skipIf(!fixture)('upgrades a changed function without locking an unrelated active table and skips repeated DDL', async () => {
  if (!['127.0.0.1','localhost','[::1]'].includes(new URL(fixture!).hostname)) throw new Error('Local fixture required');
  const namespace = 'schema_release_' + randomUUID().replace(/-/g,'');
  const admin = postgres(fixture!, { max: 1, onnotice: () => {} });
  const connection = { search_path: namespace, lock_timeout: 500 };
  const client = postgres(fixture!, { max: 1, connection, onnotice: () => {} });
  const reader = postgres(fixture!, { max: 1, connection });
  try {
    await admin.unsafe('CREATE SCHEMA ' + namespace);
    const v1 = `CREATE TABLE IF NOT EXISTS system_configs(key text primary key, value text);
CREATE TABLE IF NOT EXISTS busy(id int);
ALTER TABLE busy ADD COLUMN IF NOT EXISTS label text;
-- online-index busy_id_idx
CREATE INDEX IF NOT EXISTS busy_id_idx ON busy(id);
-- end-online
-- online-function revision
CREATE OR REPLACE FUNCTION revision() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;
-- end-online`;
    expect(await applyPostgresReleaseSchema(client, v1)).toBe('full');
    await reader.begin(async tx => {
      await tx.unsafe('SELECT * FROM busy');
      const v2 = v1.replace('SELECT 1', 'SELECT 2');
      expect(await applyPostgresReleaseSchema(client, v2)).toBe('online');
      expect(await applyPostgresReleaseSchema(client, v2)).toBe('unchanged');
      expect((await client.unsafe('SELECT revision() AS n'))[0].n).toBe(2);
      const invalid = v2.replace('SELECT 2', 'SELECT nonexistent_name');
      await expect(applyPostgresReleaseSchema(client, invalid)).rejects.toThrow();
      expect(await applyPostgresReleaseSchema(client, v2)).toBe('unchanged');
    });
  } finally {
    await Promise.all([client.end(), reader.end()]);
    await admin.unsafe('DROP SCHEMA IF EXISTS ' + namespace + ' CASCADE');
    await admin.end();
  }
});

it.skipIf(!fixture)('retries interrupted startup migrations and runs them once across simultaneous workers', async () => {
  if (!['127.0.0.1','localhost','[::1]'].includes(new URL(fixture!).hostname)) throw new Error('Local fixture required');
  const namespace = 'schema_workers_' + randomUUID().replace(/-/g, '');
  const admin = postgres(fixture!, { max: 1, onnotice: () => {} });
  const connection = { search_path: namespace + ',public' };
  let migrationAttempts = 0;
  const workers = Array.from({ length: 3 }, () => postgres(fixture!, {
    max: 1, connection, onnotice: () => {},
    debug: (_connection, query) => {
      if (query.includes('ALTER TABLE users ADD COLUMN IF NOT EXISTS ticket_fragments')) migrationAttempts++;
    }
  }));
  const reader = postgres(fixture!, { max: 1, connection, onnotice: () => {} });
  try {
    await admin.unsafe('CREATE SCHEMA ' + namespace);
    await reader.unsafe(readFileSync(path.resolve(__dirname, '../../../init-db-postgres.sql'), 'utf8'));
    await reader.begin(async tx => {
      await tx.unsafe('SELECT id FROM users LIMIT 1');
      await expect(preparePostgresCompatibility(new PostgresDb(workers[0]))).rejects.toMatchObject({ code: '55P03' });
      expect(await tx.unsafe("SELECT key FROM system_configs WHERE key = 'postgres_compatibility_revision'")).toHaveLength(0);
    });
    const startWorkers = () => Promise.all(workers.map(pool => preparePostgresCompatibility(new PostgresDb(pool))));
    await startWorkers();
    expect(migrationAttempts).toBe(2); // One timed-out attempt and one successful migration.
    await reader.begin(async tx => {
      await tx.unsafe('SELECT id FROM users LIMIT 1');
      await startWorkers();
      expect(migrationAttempts).toBe(2);
    });
  } finally {
    await Promise.all([...workers, reader].map(pool => pool.end({ timeout: 2 })));
    await admin.unsafe('DROP SCHEMA IF EXISTS ' + namespace + ' CASCADE');
    await admin.end();
  }
}, 60_000);
