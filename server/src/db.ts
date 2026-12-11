import pg from 'pg';

export type Db = pg.Pool;
export type Tx = pg.PoolClient;
export type Q = Pick<pg.PoolClient, 'query'>;

export function createPool(databaseUrl: string): Db {
  return new pg.Pool({ connectionString: databaseUrl, max: 10 });
}

/** Run fn in a transaction. Retries once on serialization failure / deadlock. */
export async function tx<T>(db: Db, fn: (c: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const c = await db.connect();
    try {
      await c.query('BEGIN');
      const out = await fn(c);
      await c.query('COMMIT');
      return out;
    } catch (err: any) {
      await c.query('ROLLBACK').catch(() => {});
      if (attempt < 2 && (err?.code === '40001' || err?.code === '40P01')) continue;
      throw err;
    } finally {
      c.release();
    }
  }
}
