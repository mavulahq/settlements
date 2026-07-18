#!/usr/bin/env node
import pg from 'pg';

const databaseUrl = required('SETTLEMENTS_MIGRATION_DATABASE_URL');
const password = required('SETTLEMENTS_DATABASE_ROLE_PASSWORD');
if (password.length < 16 || password.startsWith('REPLACE_WITH_')) {
  throw new Error('SETTLEMENTS_DATABASE_ROLE_PASSWORD must be a non-placeholder secret of at least 16 characters');
}

const schema = schemaFrom(databaseUrl);
const pool = new pg.Pool({ connectionString: withoutSchema(databaseUrl) });
try {
  await pool.query(`ALTER ROLE settlements_app WITH LOGIN PASSWORD '${password.replaceAll("'", "''")}'`);
  await pool.query(`GRANT USAGE ON SCHEMA ${identifier(schema)} TO settlements_app`);
  await pool.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
    ${identifier(schema)}.payment_processes,
    ${identifier(schema)}.payment_webhook_receipts,
    ${identifier(schema)}.payment_outbox_events
    TO settlements_app`);
  const { rows } = await pool.query(
    'SELECT rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolinherit, rolbypassrls FROM pg_roles WHERE rolname = $1',
    ['settlements_app'],
  );
  const role = rows[0];
  if (!role?.rolcanlogin || role.rolsuper || role.rolcreatedb || role.rolcreaterole || role.rolinherit || role.rolbypassrls) {
    throw new Error('settlements_app role attributes do not satisfy the runtime policy');
  }
} finally {
  await pool.end();
}

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function schemaFrom(value) {
  return new URL(value).searchParams.get('schema') || 'public';
}

function withoutSchema(value) {
  const url = new URL(value);
  url.searchParams.delete('schema');
  return url.toString();
}

function identifier(value) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(value)) throw new Error('SETTLEMENTS_DATABASE_SCHEMA_INVALID');
  return `"${value.replaceAll('"', '""')}"`;
}
