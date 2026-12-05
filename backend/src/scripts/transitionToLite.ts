import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env.api'), override: true });

async function main() {
  // Supabase's HTTP API cannot wrap a cross-table cutover in a transaction.
  const configuredMode = process.env.DB_MODE || process.env.DB_CLIENT || process.env.DATABASE_CLIENT;
  if (configuredMode?.trim().toLowerCase() === 'supabase' || (!configuredMode && process.env.SUPABASE_REQUIRED === 'true')) {
    if (!(process.env.POSTGRES_URL || process.env.POSTGRESQL_URL || process.env.DATABASE_URL)) {
      throw new Error('Lite 전환에는 동일한 Supabase 프로젝트의 PostgreSQL 연결이 필요합니다.');
    }
    process.env.DB_MODE = 'postgres';
  }
  const db = await import('../services/db');
  const checking = process.argv.includes('--check');
  await db.initDatabaseConnection({ runCompatibilityMigrations: !checking });
  try {
    const { initRepositories } = await import('../repositories');
    initRepositories();
    const { systemConfigRepository } = await import('../repositories');
    // Distinguish a fresh database from a failed read before taking the API offline.
    async function readMarker(key: string): Promise<string> {
      const query = 'SELECT value FROM system_configs WHERE ' + (db.getSqlDialect() === 'mysql' ? '`key`' : 'key') + ' = ?';
      try {
        const row = db.getDbMode() === 'MYSQL' ? await db.getMysqlDb().get(query, key)
          : db.getSqliteDb().prepare(query).get(key) as { value: string } | undefined;
        return row?.value || '';
      } catch (error: any) {
        if (error.code === '42P01' || error.code === 'ER_NO_SUCH_TABLE' || /no such table: system_configs/.test(error.message)) return '';
        throw error;
      }
    }
    const done = await readMarker('lite_transition_complete');
    if (checking) {
      process.exitCode = done ? 0 : 10;
      return;
    }
    if (done) return;
    const start = await readMarker('lite_transition_started') || new Date().toISOString();
    await systemConfigRepository.set('lite_transition_started', start);
    const { transitionLiteMissionsAndAchievements } = await import('../services/liteMissionTransition');
    const { cancelLegacyTrades, archiveLegacyMarket } = await import('../services/liteTradeTransition');
    console.log('[Lite] missions', await transitionLiteMissionsAndAchievements(new Date(start)));
    await archiveLegacyMarket();
    console.log('[Lite] settlement', await cancelLegacyTrades());
    await systemConfigRepository.set('lite_transition_complete', start);
  } finally {
    if (db.getDbMode() === 'MYSQL') await db.getMysqlDb().close();
    else if (db.getDbMode() === 'LOCAL_SQL') db.getSqliteDb().close();
  }
}

main().catch(err => { console.error('[Lite]', err.message); process.exitCode = 1; });
