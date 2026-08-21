const express = require('express');
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const { OAuth2Client } = require('google-auth-library');
const pool = require('../config/db');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
const SALT_ROUNDS = 12;
const USERNAME_REGEX = /^[a-zA-Z0-9_]{3,32}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const googleClient = process.env.GOOGLE_CLIENT_ID
  ? new OAuth2Client(process.env.GOOGLE_CLIENT_ID)
  : null;

// =============== INSCRIPTION ===============
router.post('/register', async (req, res) => {
  try {
    let { fullName, username, email, password, confirmPassword } = req.body;
    username = (username || '').trim().replace(/^@/, '');
    email = (email || '').trim().toLowerCase();

    if (!fullName || !username || !email || !password || !confirmPassword) {
      return res.status(400).json({ error: 'Tous les champs obligatoires doivent être remplis.' });
    }
    if (!USERNAME_REGEX.test(username)) {
      return res.status(400).json({ error: "Nom d'utilisateur invalide (3-32 caractères, lettres/chiffres/_ uniquement)." });
    }
    if (!EMAIL_REGEX.test(email)) {
      return res.status(400).json({ error: 'Email invalide.' });
    }
    if (password.length < 8) {
      return res.status(400).json({ error: 'Le mot de passe doit contenir au moins 8 caractères.' });
    }
    if (password !== confirmPassword) {
      return res.status(400).json({ error: 'Les mots de passe ne correspondent pas.' });
    }

    const existing = await pool.query(
      `SELECT id FROM users WHERE LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($2)`,
      [username, email]
    );
    if (existing.rowCount > 0) {
      return res.status(409).json({ error: 'Ce nom d\'utilisateur ou cet email est déjà utilisé.' });
    }

    const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const userResult = await client.query(
        `INSERT INTO users (full_name, username, email, password_hash)
         VALUES ($1, $2, $3, $4) RETURNING id, full_name, username, email, created_at`,
        [fullName.trim(), username, email, passwordHash]
      );
      const user = userResult.rows[0];
      await client.query(`INSERT INTO profiles (user_id) VALUES ($1)`, [user.id]);
      await client.query('COMMIT');

      req.session.userId = user.id;
      res.status(201).json({ user: { id: user.id, fullName: user.full_name, username: user.username, email: user.email } });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Erreur serveur lors de l'inscription." });
  }
});

// =============== CONNEXION ===============
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: 'Email et mot de passe requis.' });
    }

    const result = await pool.query(
      `SELECT id, full_name, username, email, password_hash FROM users WHERE LOWER(email) = LOWER($1)`,
      [email.trim()]
    );
    const user = result.rows[0];

    // Message volontairement générique pour ne pas divulguer si l'email existe
    if (!user || !user.password_hash) {
      return res.status(401).json({ error: 'Identifiants incorrects.' });
    }

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'Identifiants incorrects.' });
    }

    req.session.userId = user.id;
    await pool.query(`UPDATE profiles SET is_online = TRUE, last_seen_at = now() WHERE user_id = $1`, [user.id]);

    res.json({ user: { id: user.id, fullName: user.full_name, username: user.username, email: user.email } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur lors de la connexion.' });
  }
});

// =============== GOOGLE OAUTH ===============
// Flux "One Tap" / ID token: le frontend obtient un idToken via Google Identity Services,
// puis l'envoie ici pour vérification côté serveur (jamais de confiance aveugle au frontend).
router.post('/google', async (req, res) => {
  try {
    if (!googleClient) {
      return res.status(501).json({ error: 'Google OAuth non configuré côté serveur (GOOGLE_CLIENT_ID manquant dans .env).' });
    }
    const { idToken } = req.body;
    if (!idToken) return res.status(400).json({ error: 'idToken manquant.' });

    const ticket = await googleClient.verifyIdToken({
      idToken,
      audience: process.env.GOOGLE_CLIENT_ID,
    });
    const payload = ticket.getPayload();
    const googleId = payload.sub;
    const email = payload.email.toLowerCase();
    const fullName = payload.name || email.split('@')[0];

    let result = await pool.query(`SELECT * FROM users WHERE google_id = $1 OR LOWER(email) = $2`, [googleId, email]);
    let user = result.rows[0];

    if (!user) {
      // Génère un username disponible à partir de l'email
      let base = email.split('@')[0].replace(/[^a-zA-Z0-9_]/g, '').slice(0, 24) || 'user';
      let username = base;
      let suffix = 0;
      while (true) {
        const check = await pool.query(`SELECT 1 FROM users WHERE LOWER(username) = LOWER($1)`, [username]);
        if (check.rowCount === 0) break;
        suffix += 1;
        username = `${base}${suffix}`;
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const inserted = await client.query(
          `INSERT INTO users (full_name, username, email, google_id) VALUES ($1, $2, $3, $4) RETURNING *`,
          [fullName, username, email, googleId]
        );
        user = inserted.rows[0];
        await client.query(`INSERT INTO profiles (user_id, avatar_url) VALUES ($1, $2)`, [user.id, payload.picture || null]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    } else if (!user.google_id) {
      await pool.query(`UPDATE users SET google_id = $1 WHERE id = $2`, [googleId, user.id]);
    }

    req.session.userId = user.id;
    res.json({ user: { id: user.id, fullName: user.full_name, username: user.username, email: user.email } });
  } catch (err) {
    console.error(err);
    res.status(401).json({ error: 'Échec de la vérification Google.' });
  }
});

// =============== MOT DE PASSE OUBLIÉ ===============
router.post('/forgot-password', async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'Email requis.' });

    const result = await pool.query(`SELECT id FROM users WHERE LOWER(email) = LOWER($1)`, [email.trim()]);
    const user = result.rows[0];

    // Réponse identique que le compte existe ou non, pour ne pas divulguer d'information
    if (user) {
      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
      const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1h

      await pool.query(
        `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)`,
        [user.id, tokenHash, expiresAt]
      );

      const resetLink = `${process.env.APP_URL}/reset-password.html?token=${rawToken}&uid=${user.id}`;
      const mailer = require('../services/mailer');
      await mailer.sendPasswordReset(email, resetLink).catch(e => console.error('Envoi email échoué:', e.message));
    }

    res.json({ message: 'Si un compte existe avec cet email, un lien de réinitialisation a été envoyé.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

router.post('/reset-password', async (req, res) => {
  try {
    const { userId, token, newPassword } = req.body;
    if (!userId || !token || !newPassword) {
      return res.status(400).json({ error: 'Champs manquants.' });
    }
    if (newPassword.length < 8) {
      return res.status(400).json({ error: 'Le mot de passe doit contenir au moins 8 caractères.' });
    }

    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const result = await pool.query(
      `SELECT id FROM password_reset_tokens
       WHERE user_id = $1 AND token_hash = $2 AND used_at IS NULL AND expires_at > now()
       ORDER BY created_at DESC LIMIT 1`,
      [userId, tokenHash]
    );
    const record = result.rows[0];
    if (!record) {
      return res.status(400).json({ error: 'Lien invalide ou expiré.' });
    }

    const passwordHash = await bcrypt.hash(newPassword, SALT_ROUNDS);
    await pool.query(`UPDATE users SET password_hash = $1 WHERE id = $2`, [passwordHash, userId]);
    await pool.query(`UPDATE password_reset_tokens SET used_at = now() WHERE id = $1`, [record.id]);

    res.json({ message: 'Mot de passe réinitialisé avec succès.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

// =============== SESSION / DÉCONNEXION ===============
router.get('/me', requireAuth, async (req, res) => {
  const result = await pool.query(
    `SELECT u.id, u.full_name, u.username, u.email, p.avatar_url, p.bio, p.status_message, p.theme
     FROM users u JOIN profiles p ON p.user_id = u.id WHERE u.id = $1`,
    [req.session.userId]
  );
  if (result.rowCount === 0) return res.status(404).json({ error: 'Utilisateur introuvable.' });
  res.json({ user: result.rows[0] });
});

router.post('/logout', requireAuth, async (req, res) => {
  const userId = req.session.userId;
  await pool.query(`UPDATE profiles SET is_online = FALSE, last_seen_at = now() WHERE user_id = $1`, [userId]);
  req.session.destroy((err) => {
    if (err) return res.status(500).json({ error: 'Erreur lors de la déconnexion.' });
    res.clearCookie('connect.sid');
    res.json({ message: 'Déconnecté.' });
  });
});

module.exports = router;
