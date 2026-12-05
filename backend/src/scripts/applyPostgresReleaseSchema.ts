import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import postgres from 'postgres';

const digest = (sql: string) => createHash('sha256').update(sql).digest('hex');
const releaseKey = 'postgres_release_schema_v1';
const originalLiteBase = '0dfe8a413a8f41374dd5f14070700f4a9980731798a113dcbcbe1c230aee82f7';
// The first Lite release predates schema receipts. Match its installed function bodies
// and completed financial cutover before using the online migration on that release.
const previousBodies = {
  sell_cards_atomic: '16cd3a87cd604d746ec2bf57ff6fd25f3f8153114ce4e22616c2e185808a423a',
  settle_streamer_card_deletion: 'd7e9935defbc67fa61ae49e234f1c258eb6996ce2bd5b8e45ef77ee43cac2282'
};

export async function applyPostgresReleaseSchema(sql: postgres.Sql, source: string) {
  const schema = source.replace(/\r\n/g, '\n');
  const indexes = new Map<string, string>();
  const functions: string[] = [];
  const base = schema.replace(/^-- online-(index|function) (\w+)\n([\s\S]*?)^-- end-online$/gm,
    (_block, kind: string, name: string, command: string) => {
      if (kind === 'index') {
        if (!command.startsWith('CREATE INDEX IF NOT EXISTS ' + name + ' ON ')) throw new Error('Invalid online index ' + name);
        indexes.set(name, command.replace('CREATE INDEX ', 'CREATE INDEX CONCURRENTLY '));
      } else {
        if (!command.startsWith('CREATE OR REPLACE FUNCTION ' + name + '(')) throw new Error('Invalid online function ' + name);
        functions.push(command);
      }
      // Keep the exact index definition and function signature in the baseline.
      // New objects and privilege/signature changes must use the full schema.
      return kind === 'index' ? command.trim() : command.slice(0, command.indexOf(' AS $$') + 3);
    });
  const current = { full: digest(schema), base: digest(base) };
  const [catalog] = await sql.unsafe("SELECT to_regclass('system_configs') IS NOT NULL AS initialized");
  const configs = catalog.initialized ? await sql.unsafe('SELECT key, value FROM system_configs WHERE key IN ($1, $2)', [releaseKey, 'lite_transition_complete']) : [];
  const receipt = configs.find(row => row.key === releaseKey)?.value;
  const installed = receipt ? JSON.parse(receipt) as typeof current : null;
  if (installed?.full === current.full) return 'unchanged';

  let online = installed?.base === current.base;
  if (!installed && current.base === originalLiteBase && configs.some(row => row.key === 'lite_transition_complete' && row.value)) {
    const bodies = await sql.unsafe(`SELECT proname, prosrc FROM pg_proc WHERE oid IN
      (to_regprocedure('sell_cards_atomic(text,text,text,jsonb)'), to_regprocedure('settle_streamer_card_deletion(text,text,boolean,text,text)'))`);
    online = Object.entries(previousBodies).every(([name, hash]) =>
      bodies.some(row => row.proname === name && digest(row.prosrc.replace(/\r\n/g, '\n')) === hash));
  }

  if (online) {
    for (const [name, create] of indexes) {
      const [index] = await sql.unsafe('SELECT indisvalid FROM pg_index WHERE indexrelid = to_regclass($1)', [name]);
      if (index?.indisvalid) continue;
      // An interrupted concurrent build can leave an invalid index of the same name.
      if (index) await sql.unsafe('DROP INDEX CONCURRENTLY ' + name);
      await sql.unsafe(create);
    }
  }
  await sql.begin(async tx => {
    if (online) {
      for (const statement of functions) await tx.unsafe(statement);
    } else {
      await tx.unsafe(schema);
    }
    await tx.unsafe(`INSERT INTO system_configs (key, value) VALUES ($1, $2)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [releaseKey, JSON.stringify(current)]);
  });
  return online ? 'online' : 'full';
}

if (require.main === module) {
  const url = process.env.DEPLOY_POSTGRES_URL!;
  const ssl = process.env.POSTGRES_SSL === 'true' || /sslmode=require|supabase\.(co|com)/i.test(url);
  const sql = postgres(url, { max: 1, ssl: ssl ? 'require' : false, connection: { lock_timeout: 2_000 } });
  applyPostgresReleaseSchema(sql, readFileSync('init-db-postgres.sql', 'utf8'))
    .then(result => console.log('[deploy] postgres schema:', result))
    .catch(error => { console.error(error.message); process.exitCode = 1; })
    .finally(() => sql.end({ timeout: 5 }));
}
