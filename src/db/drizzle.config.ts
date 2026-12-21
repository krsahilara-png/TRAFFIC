import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';
import { resolvePostgresConfig } from './config.ts';

dotenv.config();

const config = resolvePostgresConfig(process.env, { preferAdminCredentials: true });

if (!config.host) throw new Error('SQL_HOST must be set in environment variables.');
if (!config.database) throw new Error('SQL_DB_NAME must be set in environment variables.');
if (!config.user) throw new Error('SQL_USER (or SQL_ADMIN_USER) must be set in environment variables.');
if (!config.password) throw new Error('SQL_PASSWORD (or SQL_ADMIN_PASSWORD) must be set in environment variables.');

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  schemaFilter: ['public'],
  dbCredentials: {
    host: config.host,
    ...(config.port !== undefined ? { port: config.port } : {}),
    user: config.user,
    password: config.password,
    database: config.database,
    ssl: config.ssl,
  },
  verbose: true,
});
