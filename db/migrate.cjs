'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {Client} = require('pg');

async function migrate(client) {
  await client.query('BEGIN');
  try {
    await client.query('SELECT pg_advisory_xact_lock(283684147, 1)');
    await client.query(fs.readFileSync(path.join(__dirname,'schema.sql'),'utf8'));
    await client.query('INSERT INTO billing_replay_clock (version) VALUES (1) ON CONFLICT DO NOTHING');
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}
function migrationURL() {
  if (process.env.DATABASE_URL_UNPOOLED) return process.env.DATABASE_URL_UNPOOLED;
  if (!process.env.DATABASE_URL) throw new Error('Missing database configuration.');
  const url = new URL(process.env.DATABASE_URL);
  if (url.hostname.endsWith('.neon.tech')) url.hostname = url.hostname.replace('-pooler.','.');
  return url.href;
}
if (require.main === module) {
  (async () => {
    const client = new Client({connectionString:migrationURL(),connectionTimeoutMillis:15000});
    try {
      await client.connect();
      await migrate(client);
      console.log('Billing Replay schema is ready.');
    } finally { await client.end(); }
  })().catch(error => {
    console.error('Database migration failed.',error.code || error.name);
    process.exitCode = 1;
  });
}
module.exports = {migrate,migrationURL};
