import { migratePostgres } from '../private/postgres-migrate.js';
import { postgresSetupMessage, PostgresSetupError } from '../private/postgres-connection.js';

try {
  const mode = process.env.PRIVATE_STORE_MODE ?? 'synthetic';
  if (!['synthetic', 'production'].includes(mode)) throw new PostgresSetupError('Unknown private store mode');
  await migratePostgres({
    migrationUrl: process.env.PRIVATE_STORE_PG_MIGRATION_URL,
    schema: process.env.PRIVATE_STORE_PG_SCHEMA,
    appRole: process.env.PRIVATE_STORE_PG_APP_ROLE,
    production: mode === 'production',
    caFile: process.env.PRIVATE_STORE_PG_CA_FILE,
  });
  console.log('Private PostgreSQL migration applied');
} catch (error) {
  console.error('Private PostgreSQL migration failed: ' + postgresSetupMessage(error));
  process.exitCode = 1;
}
