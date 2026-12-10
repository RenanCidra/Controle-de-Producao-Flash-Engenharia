import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';

const { SQL_HOST: host, SQL_DB_NAME: database, SQL_ADMIN_USER: user, SQL_ADMIN_PASSWORD: password } = process.env;
if (!host || !database || !user || !password) throw new Error('SQL_HOST, SQL_DB_NAME, SQL_ADMIN_USER e SQL_ADMIN_PASSWORD são necessários.');

const migration = await readFile(fileURLToPath(new URL('./20261210_communications_search_index.sql', import.meta.url)), 'utf8');
const statements = migration.split(';').map((statement) => statement.trim()).filter(Boolean);
const pool = new Pool({ host, database, user, password, max: 1, connectionTimeoutMillis: 15000 });
try {
  const client = await pool.connect();
  try {
    for (const statement of statements) await client.query(statement);
    console.log('Communication search indexes applied concurrently.');
  } finally { client.release(); }
} finally { await pool.end(); }
