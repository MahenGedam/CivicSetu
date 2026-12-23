const path = require('path');
const { Pool } = require('pg');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const connectionString = (process.env.DATABASE_URL || '').trim();

function isDatabaseConfigured() {
  return Boolean(connectionString);
}

if (!connectionString) {
  console.warn('[CivicSetu] WARNING: DATABASE_URL is not set. Copy backend/.env.example to backend/.env and add your Supabase Session Pooler URI.');
} else if (connectionString.includes('[YOUR-PASSWORD]') || /:\[[^\]]+\]@/.test(connectionString)) {
  console.error('[CivicSetu] ERROR: DATABASE_URL still contains square brackets around the password. Remove [ and ] around your password.');
}

const isLocal =
  !connectionString ||
  connectionString.includes('localhost') ||
  connectionString.includes('127.0.0.1');

const pool = new Pool({
  connectionString: connectionString || undefined,
  ssl: isLocal ? false : { rejectUnauthorized: false },
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

pool.on('error', (err) => {
  console.error('[CivicSetu] Unexpected PostgreSQL pool error:', err.message);
});

async function verifyConnection(targetPool = pool) {
  if (!connectionString && targetPool === pool) {
    throw new Error('DATABASE_URL environment variable is not configured.');
  }
  const client = await targetPool.connect();
  try {
    await client.query('SELECT 1 AS ok');
    return true;
  } finally {
    client.release();
  }
}

module.exports = {
  pool,
  verifyConnection,
  isDatabaseConfigured
};
