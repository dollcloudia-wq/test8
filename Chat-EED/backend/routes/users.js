const express = require('express');
const bcrypt = require('bcrypt');
const pool = require('../config/db');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

// =============== RECHERCHE PAR NOM D'UTILISATEUR ===============
// GET /api/users/search?q=marie
router.get('/search', requireAuth, async (req, res) => {
  try {
    const q = (req.query.q || '').trim().replace(/^@/, '');
    if (q.length < 1) return res.json({ users: [] });

    const result = await pool.query(
      `SELECT u.id, u.full_name, u.username, p.avatar_url, p.status_message, p.is_online,
              p.show_online_status
       FROM users u
       JOIN profiles p ON p.user_id = u.id
       WHERE u.id != $2 AND (u.username ILIKE $1 OR u.full_name ILIKE $1)
       ORDER BY (u.username ILIKE $3) DESC, u.username ASC
       LIMIT 20`,
      [`%${q}%`, req.session.userId, `${q}%`]
    );

    const users = result.rows.map(u => ({
      id: u.id,
      fullName: u.full_name,
      username: u.username,
      avatarUrl: u.avatar_url,
      statusMessage: u.status_message,
      isOnline: u.show_online_status ? u.is_online : null,
    }));

    res.json({ users });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur lors de la recherche.' });
  }
});

// =============== PROFIL PUBLIC D'UN UTILISATEUR ===============
router.get('/:userId', requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT u.id, u.full_name, u.username, u.created_at, p.avatar_url, p.bio, p.status_message,
              p.is_online, p.last_seen_at, p.show_online_status, p.show_last_seen
       FROM users u JOIN profiles p ON p.user_id = u.id WHERE u.id = $1`,
      [req.params.userId]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Utilisateur introuvable.' });
    const u = result.rows[0];
    res.json({
      user: {
        id: u.id,
        fullName: u.full_name,
        username: u.username,
        createdAt: u.created_at,
        avatarUrl: u.avatar_url,
        bio: u.bio,
        statusMessage: u.status_message,
        isOnline: u.show_online_status ? u.is_online : null,
        lastSeenAt: u.show_last_seen ? u.last_seen_at : null,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

// =============== MISE À JOUR DU PROFIL ===============
router.patch('/me/profile', requireAuth, async (req, res) => {
  try {
    const { fullName, username, bio, statusMessage, avatarUrl } = req.body;
    const userId = req.session.userId;

    if (username) {
      const clean = username.trim().replace(/^@/, '');
      if (!/^[a-zA-Z0-9_]{3,32}$/.test(clean)) {
        return res.status(400).json({ error: "Nom d'utilisateur invalide." });
      }
      const dup = await pool.query(`SELECT id FROM users WHERE LOWER(username) = LOWER($1) AND id != $2`, [clean, userId]);
      if (dup.rowCount > 0) return res.status(409).json({ error: "Ce nom d'utilisateur est déjà pris." });
      await pool.query(`UPDATE users SET username = $1 WHERE id = $2`, [clean, userId]);
    }
    if (fullName) {
      await pool.query(`UPDATE users SET full_name = $1 WHERE id = $2`, [fullName.trim(), userId]);
    }
    await pool.query(
      `UPDATE profiles SET
         bio = COALESCE($1, bio),
         status_message = COALESCE($2, status_message),
         avatar_url = COALESCE($3, avatar_url),
         updated_at = now()
       WHERE user_id = $4`,
      [bio, statusMessage, avatarUrl, userId]
    );
    res.json({ message: 'Profil mis à jour.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

// =============== PARAMÈTRES DE CONFIDENTIALITÉ / NOTIFICATIONS / APPARENCE ===============
router.patch('/me/settings', requireAuth, async (req, res) => {
  try {
    const {
      showLastSeen, showOnlineStatus, showProfilePhoto,
      notifMessages, notifSound, notifBrowser, theme,
    } = req.body;

    await pool.query(
      `UPDATE profiles SET
         show_last_seen = COALESCE($1, show_last_seen),
         show_online_status = COALESCE($2, show_online_status),
         show_profile_photo = COALESCE($3, show_profile_photo),
         notif_messages = COALESCE($4, notif_messages),
         notif_sound = COALESCE($5, notif_sound),
         notif_browser = COALESCE($6, notif_browser),
         theme = COALESCE($7, theme),
         updated_at = now()
       WHERE user_id = $8`,
      [showLastSeen, showOnlineStatus, showProfilePhoto, notifMessages, notifSound, notifBrowser, theme, req.session.userId]
    );
    res.json({ message: 'Paramètres mis à jour.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

// =============== CHANGEMENT DE MOT DE PASSE ===============
router.post('/me/change-password', requireAuth, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword) return res.status(400).json({ error: 'Champs requis.' });
    if (newPassword.length < 8) return res.status(400).json({ error: 'Nouveau mot de passe trop court (min 8).' });

    const result = await pool.query(`SELECT password_hash FROM users WHERE id = $1`, [req.session.userId]);
    const user = result.rows[0];
    if (!user.password_hash) {
      return res.status(400).json({ error: 'Ce compte utilise la connexion Google, aucun mot de passe local à changer.' });
    }
    const valid = await bcrypt.compare(currentPassword, user.password_hash);
    if (!valid) return res.status(401).json({ error: 'Mot de passe actuel incorrect.' });

    const newHash = await bcrypt.hash(newPassword, 12);
    await pool.query(`UPDATE users SET password_hash = $1 WHERE id = $2`, [newHash, req.session.userId]);
    res.json({ message: 'Mot de passe changé avec succès.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

// =============== SUPPRESSION DE COMPTE ===============
router.delete('/me', requireAuth, async (req, res) => {
  try {
    await pool.query(`DELETE FROM users WHERE id = $1`, [req.session.userId]);
    req.session.destroy(() => {
      res.clearCookie('connect.sid');
      res.json({ message: 'Compte supprimé.' });
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

// =============== ESPACE DE STOCKAGE UTILISÉ ===============
router.get('/me/storage', requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT COALESCE(SUM(ma.size_bytes), 0) AS total_bytes, COUNT(*) AS file_count
       FROM message_attachments ma
       JOIN messages m ON m.id = ma.message_id
       WHERE m.sender_id = $1`,
      [req.session.userId]
    );
    res.json({
      totalBytes: Number(result.rows[0].total_bytes),
      fileCount: Number(result.rows[0].file_count),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

// =============== BLOCAGE ===============
router.post('/:userId/block', requireAuth, async (req, res) => {
  try {
    if (req.params.userId === req.session.userId) {
      return res.status(400).json({ error: 'Vous ne pouvez pas vous bloquer vous-même.' });
    }
    await pool.query(
      `INSERT INTO blocked_users (blocker_id, blocked_id) VALUES ($1, $2)
       ON CONFLICT DO NOTHING`,
      [req.session.userId, req.params.userId]
    );
    res.json({ message: 'Utilisateur bloqué.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

router.delete('/:userId/block', requireAuth, async (req, res) => {
  try {
    await pool.query(
      `DELETE FROM blocked_users WHERE blocker_id = $1 AND blocked_id = $2`,
      [req.session.userId, req.params.userId]
    );
    res.json({ message: 'Utilisateur débloqué.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

router.get('/me/blocked', requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT u.id, u.username, u.full_name, p.avatar_url
       FROM blocked_users b
       JOIN users u ON u.id = b.blocked_id
       JOIN profiles p ON p.user_id = u.id
       WHERE b.blocker_id = $1
       ORDER BY b.created_at DESC`,
      [req.session.userId]
    );
    res.json({ blocked: result.rows.map(r => ({ id: r.id, username: r.username, fullName: r.full_name, avatarUrl: r.avatar_url })) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

module.exports = router;
