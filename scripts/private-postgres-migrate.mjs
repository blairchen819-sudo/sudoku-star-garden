import { migratePostgres } from '../private/postgres-migrate.js';

try {
  await migratePostgres({
    migrationUrl: process.env.PRIVATE_STORE_PG_MIGRATION_URL,
    schema: process.env.PRIVATE_STORE_PG_SCHEMA,
    appRole: process.env.PRIVATE_STORE_PG_APP_ROLE,
  });
  console.log('Private PostgreSQL migration applied');
} catch (error) {
  console.error('Private PostgreSQL migration failed:', error.code ?? error.message);
  process.exitCode = 1;
}
