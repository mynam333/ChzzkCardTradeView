import { getDbMode, getMysqlDb, getSqliteDb } from './db';

type Param = string | number | null;
type Statement = { sql: string; params: Param[]; read: boolean };
export type ContestQuery<T> = Generator<Statement, T, unknown>;

export function* rows<T>(sql: string, ...params: Param[]): ContestQuery<T[]> {
  return (yield { sql, params, read: true }) as T[];
}

export function* write(sql: string, ...params: Param[]): ContestQuery<void> {
  yield { sql, params, read: false };
}

// SQLite transactions must finish synchronously. Drive the same sequence of
// statements synchronously there and on a single pooled connection elsewhere.
export async function contestDb<T>(mutation: boolean, task: () => ContestQuery<T>): Promise<T> {
  if (getDbMode() === 'LOCAL_SQL') {
    const db = getSqliteDb();
    const work = db.transaction(() => {
      const query = task();
      let step = query.next();
      while (!step.done) {
        const { sql, params, read } = step.value;
        const stmt = db.prepare(sql.replace(/ FOR UPDATE$/, ''));
        step = query.next(read ? stmt.all(...params) : stmt.run(...params));
      }
      return step.value;
    });
    return mutation ? work.immediate() : work.deferred();
  }
  const db = getMysqlDb();
  const execute = async (tx: Pick<typeof db, 'all' | 'run'>) => {
    const query = task();
    let step = query.next();
    while (!step.done) {
      const { sql, params, read } = step.value;
      step = query.next(read ? await tx.all(sql, ...params) : await tx.run(sql, ...params));
    }
    return step.value;
  };
  return mutation ? db.transaction(execute) : execute(db);
}
