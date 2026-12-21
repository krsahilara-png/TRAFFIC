import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { getSafePostgresErrorSummary, resolvePostgresConfig } from './config.ts';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

export const createPool = () => {
  if (!global._postgresPool) {
    const config = resolvePostgresConfig(process.env);
    global._postgresPool = new Pool({
      host: config.host,
      port: config.port,
      user: config.user,
      password: config.password,
      database: config.database,
      ssl: config.ssl,
      max: 12,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 15_000,
      statement_timeout: 15_000,
    });

    global._postgresPool.on('error', (err) => {
      console.error(
        'Unexpected error on idle SQL pool client:',
        getSafePostgresErrorSummary(err),
      );
    });
  }
  return global._postgresPool;
};

export const pool = createPool();
export const db = drizzle(pool, { schema });
