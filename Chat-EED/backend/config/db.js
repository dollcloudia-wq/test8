const { Pool } = require('pg');

if (!process.env.DATABASE_URL) {
  console.warn('[ChatEED] ATTENTION: DATABASE_URL n\'est pas défini. Configure ton fichier .env.');
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

pool.on('error', (err) => {
  console.error('[Chat EED] Erreur inattendue du pool PostgreSQL:', err);
});

module.exports = pool;
