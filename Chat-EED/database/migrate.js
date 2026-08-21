// Exécute toutes les migrations SQL dans database/migrations/, dans l'ordre alphabétique.
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

async function migrate() {
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL manquant. Copie .env.example vers .env et configure ta base PostgreSQL.');
    process.exit(1);
  }

  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const dir = path.join(__dirname, 'migrations');
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort();

  console.log(`Chat EED — ${files.length} migration(s) trouvée(s).`);

  for (const file of files) {
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    console.log(`→ Exécution de ${file}...`);
    try {
      await pool.query(sql);
      console.log(`  OK`);
    } catch (err) {
      console.error(`  ÉCHEC sur ${file}:`, err.message);
      process.exit(1);
    }
  }

  console.log('Migrations terminées avec succès.');
  await pool.end();
}

migrate();
