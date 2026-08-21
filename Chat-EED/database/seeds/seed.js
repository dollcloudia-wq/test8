// Données de démonstration pour le développement local.
// Ces comptes sont marqués is_dev_seed = TRUE et sont facilement supprimables
// (voir la commande de nettoyage en bas de ce fichier).
// L'application ne dépend JAMAIS de ces comptes pour fonctionner.
require('dotenv').config();
const bcrypt = require('bcrypt');
const { Pool } = require('pg');

const DEMO_USERS = [
  { fullName: 'Jean Baptiste', username: 'jean', email: 'jean@demo.chateed.local' },
  { fullName: 'Marie Joseph', username: 'marie', email: 'marie@demo.chateed.local' },
  { fullName: 'David Michel', username: 'david', email: 'david@demo.chateed.local' },
];
const DEMO_PASSWORD = 'Demo1234!'; // uniquement pour les comptes de démo locaux

async function seed() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();

  try {
    console.log('Chat EED — création des données de démonstration...');
    const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 12);
    const ids = {};

    await client.query('BEGIN');

    for (const u of DEMO_USERS) {
      const existing = await client.query(`SELECT id FROM users WHERE username = $1`, [u.username]);
      let userId;
      if (existing.rowCount > 0) {
        userId = existing.rows[0].id;
      } else {
        const inserted = await client.query(
          `INSERT INTO users (full_name, username, email, password_hash, is_dev_seed)
           VALUES ($1, $2, $3, $4, TRUE) RETURNING id`,
          [u.fullName, u.username, u.email, passwordHash]
        );
        userId = inserted.rows[0].id;
        await client.query(`INSERT INTO profiles (user_id, status_message) VALUES ($1, $2)`, [userId, 'Compte de démonstration']);
      }
      ids[u.username] = userId;
    }

    // Conversation directe Jean <-> Marie avec quelques messages
    const existingConv = await client.query(
      `SELECT c.id FROM conversations c
       JOIN conversation_members m1 ON m1.conversation_id = c.id AND m1.user_id = $1
       JOIN conversation_members m2 ON m2.conversation_id = c.id AND m2.user_id = $2
       WHERE c.type = 'direct' LIMIT 1`,
      [ids.jean, ids.marie]
    );

    let conversationId;
    if (existingConv.rowCount > 0) {
      conversationId = existingConv.rows[0].id;
    } else {
      const conv = await client.query(`INSERT INTO conversations (type, created_by) VALUES ('direct', $1) RETURNING id`, [ids.jean]);
      conversationId = conv.rows[0].id;
      await client.query(
        `INSERT INTO conversation_members (conversation_id, user_id) VALUES ($1, $2), ($1, $3)`,
        [conversationId, ids.jean, ids.marie]
      );
      await client.query(
        `INSERT INTO messages (conversation_id, sender_id, content, message_type, status) VALUES
         ($1, $2, 'Bonjour Marie ! Content de tester Chat EED 🔥', 'text', 'read'),
         ($1, $3, 'Salut Jean, ça fonctionne bien de mon côté !', 'text', 'read')`,
        [conversationId, ids.jean, ids.marie]
      );
      await client.query(`UPDATE conversations SET last_message_at = now() WHERE id = $1`, [conversationId]);
    }

    await client.query('COMMIT');
    console.log('Comptes créés (mot de passe pour tous: ' + DEMO_PASSWORD + '):');
    DEMO_USERS.forEach(u => console.log(`  - ${u.email} / @${u.username}`));
    console.log('Une conversation de démonstration Jean <-> Marie a été créée.');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Échec du seed:', err);
    process.exit(1);
  } finally {
    client.release();
    await pool.end();
  }
}

seed();
