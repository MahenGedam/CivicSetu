const fs = require('fs');
const path = require('path');
const { pool, verifyConnection } = require('./db');

async function initDatabase({ closePool = true, targetPool = pool } = {}) {
  await verifyConnection(targetPool);
  const client = await targetPool.connect();
  try {
    const schemaPath = path.join(__dirname, '../database/schema.sql');
    const schemaSql = fs.readFileSync(schemaPath, 'utf8');
    await client.query(schemaSql);

    const migrationsDir = path.join(__dirname, '../database/migrations');
    if (fs.existsSync(migrationsDir)) {
      const files = fs
        .readdirSync(migrationsDir)
        .filter((f) => f.endsWith('.sql'))
        .sort();

      for (const file of files) {
        const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
        await client.query(sql);
        console.log(`[CivicSetu] Applied migration: ${file}`);
      }
    }

    console.log('[CivicSetu] PostgreSQL schema and migrations verified.');
  } finally {
    client.release();
    if (closePool) await targetPool.end();
  }
}

if (require.main === module) {
  initDatabase({ closePool: true }).catch((err) => {
    console.error('[CivicSetu] Database initialization failed:', err.message);
    process.exit(1);
  });
}

module.exports = { initDatabase };
