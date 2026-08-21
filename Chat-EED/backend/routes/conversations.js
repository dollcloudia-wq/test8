const express = require('express');
const pool = require('../config/db');
const { requireAuth, requireConversationMember } = require('../middleware/auth');

const router = express.Router();

// Vérifie si deux utilisateurs se sont bloqués mutuellement (dans un sens ou l'autre)
async function isBlockedEitherWay(userA, userB) {
  const result = await pool.query(
    `SELECT 1 FROM blocked_users
     WHERE (blocker_id = $1 AND blocked_id = $2) OR (blocker_id = $2 AND blocked_id = $1)`,
    [userA, userB]
  );
  return result.rowCount > 0;
}

// =============== LISTE DES CONVERSATIONS DE L'UTILISATEUR ===============
router.get('/', requireAuth, async (req, res) => {
  try {
    const userId = req.session.userId;
    const result = await pool.query(
      `SELECT
         c.id, c.type, c.last_message_at,
         g.name AS group_name, g.avatar_url AS group_avatar,
         cm.last_read_at,
         lm.content AS last_message_content, lm.message_type AS last_message_type,
         lm.created_at AS last_message_created_at, lm.sender_id AS last_message_sender_id,
         (SELECT COUNT(*) FROM messages m2
            WHERE m2.conversation_id = c.id
              AND m2.created_at > COALESCE(cm.last_read_at, 'epoch'::timestamptz)
              AND m2.sender_id != $1) AS unread_count
       FROM conversations c
       JOIN conversation_members cm ON cm.conversation_id = c.id AND cm.user_id = $1 AND cm.left_at IS NULL
       LEFT JOIN groups g ON g.conversation_id = c.id
       LEFT JOIN LATERAL (
         SELECT content, message_type, created_at, sender_id FROM messages
         WHERE conversation_id = c.id ORDER BY created_at DESC LIMIT 1
       ) lm ON TRUE
       ORDER BY c.last_message_at DESC NULLS LAST`,
      [userId]
    );

    // Pour les conversations directes, récupérer l'autre membre
    const conversations = [];
    for (const row of result.rows) {
      let peer = null;
      if (row.type === 'direct') {
        const peerResult = await pool.query(
          `SELECT u.id, u.username, u.full_name, p.avatar_url, p.is_online, p.show_online_status
           FROM conversation_members cm
           JOIN users u ON u.id = cm.user_id
           JOIN profiles p ON p.user_id = u.id
           WHERE cm.conversation_id = $1 AND cm.user_id != $2`,
          [row.id, userId]
        );
        if (peerResult.rowCount > 0) {
          const p = peerResult.rows[0];
          peer = { id: p.id, username: p.username, fullName: p.full_name, avatarUrl: p.avatar_url, isOnline: p.show_online_status ? p.is_online : null };
        }
      }
      conversations.push({
        id: row.id,
        type: row.type,
        groupName: row.group_name,
        groupAvatar: row.group_avatar,
        peer,
        unreadCount: Number(row.unread_count),
        lastMessage: row.last_message_content !== null || row.last_message_type ? {
          content: row.last_message_content,
          type: row.last_message_type,
          createdAt: row.last_message_created_at,
          senderId: row.last_message_sender_id,
        } : null,
      });
    }

    res.json({ conversations });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

// =============== DÉMARRER / RÉCUPÉRER UNE CONVERSATION DIRECTE AVEC UN USERNAME ===============
router.post('/direct', requireAuth, async (req, res) => {
  try {
    const userId = req.session.userId;
    const { username, targetUserId } = req.body;

    let target;
    if (targetUserId) {
      const r = await pool.query(`SELECT id FROM users WHERE id = $1`, [targetUserId]);
      target = r.rows[0];
    } else if (username) {
      const clean = username.trim().replace(/^@/, '');
      const r = await pool.query(`SELECT id FROM users WHERE LOWER(username) = LOWER($1)`, [clean]);
      target = r.rows[0];
    }
    if (!target) return res.status(404).json({ error: 'Utilisateur introuvable.' });
    if (target.id === userId) return res.status(400).json({ error: 'Impossible de démarrer une conversation avec soi-même.' });

    if (await isBlockedEitherWay(userId, target.id)) {
      return res.status(403).json({ error: 'Conversation impossible : blocage actif entre ces deux utilisateurs.' });
    }

    // Cherche une conversation directe existante entre les deux
    const existing = await pool.query(
      `SELECT c.id FROM conversations c
       JOIN conversation_members m1 ON m1.conversation_id = c.id AND m1.user_id = $1
       JOIN conversation_members m2 ON m2.conversation_id = c.id AND m2.user_id = $2
       WHERE c.type = 'direct' LIMIT 1`,
      [userId, target.id]
    );
    if (existing.rowCount > 0) {
      return res.json({ conversationId: existing.rows[0].id, created: false });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const conv = await client.query(`INSERT INTO conversations (type, created_by) VALUES ('direct', $1) RETURNING id`, [userId]);
      const conversationId = conv.rows[0].id;
      await client.query(
        `INSERT INTO conversation_members (conversation_id, user_id) VALUES ($1, $2), ($1, $3)`,
        [conversationId, userId, target.id]
      );
      await client.query('COMMIT');
      res.status(201).json({ conversationId, created: true });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

// =============== MARQUER COMME LU ===============
router.post('/:conversationId/read', requireAuth, requireConversationMember, async (req, res) => {
  try {
    await pool.query(
      `UPDATE conversation_members SET last_read_at = now() WHERE conversation_id = $1 AND user_id = $2`,
      [req.params.conversationId, req.session.userId]
    );
    await pool.query(
      `UPDATE messages SET status = 'read' WHERE conversation_id = $1 AND sender_id != $2 AND status != 'read'`,
      [req.params.conversationId, req.session.userId]
    );
    res.json({ message: 'Conversation marquée comme lue.' });

    const io = req.app.get('io');
    io.to(`conversation:${req.params.conversationId}`).emit('conversation:read', {
      conversationId: req.params.conversationId,
      readerId: req.session.userId,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

// =============== CRÉER UN GROUPE ===============
router.post('/groups', requireAuth, async (req, res) => {
  try {
    const { name, description, avatarUrl, memberIds } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'Nom de groupe requis.' });

    const ids = Array.isArray(memberIds) ? [...new Set(memberIds)].filter(id => id !== req.session.userId) : [];

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const conv = await client.query(`INSERT INTO conversations (type, created_by) VALUES ('group', $1) RETURNING id`, [req.session.userId]);
      const conversationId = conv.rows[0].id;

      await client.query(
        `INSERT INTO groups (conversation_id, name, description, avatar_url, created_by) VALUES ($1, $2, $3, $4, $5)`,
        [conversationId, name.trim(), description || '', avatarUrl || null, req.session.userId]
      );

      await client.query(
        `INSERT INTO conversation_members (conversation_id, user_id, is_admin) VALUES ($1, $2, TRUE)`,
        [conversationId, req.session.userId]
      );
      for (const memberId of ids) {
        await client.query(
          `INSERT INTO conversation_members (conversation_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [conversationId, memberId]
        );
      }
      await client.query('COMMIT');
      res.status(201).json({ conversationId });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

// =============== DÉTAILS D'UN GROUPE (membres) ===============
router.get('/:conversationId/members', requireAuth, requireConversationMember, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT u.id, u.username, u.full_name, p.avatar_url, cm.is_admin, cm.joined_at
       FROM conversation_members cm
       JOIN users u ON u.id = cm.user_id
       JOIN profiles p ON p.user_id = u.id
       WHERE cm.conversation_id = $1 AND cm.left_at IS NULL
       ORDER BY cm.is_admin DESC, cm.joined_at ASC`,
      [req.params.conversationId]
    );
    res.json({ members: result.rows.map(m => ({ id: m.id, username: m.username, fullName: m.full_name, avatarUrl: m.avatar_url, isAdmin: m.is_admin, joinedAt: m.joined_at })) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

// Vérifie que l'appelant est admin du groupe
async function requireGroupAdmin(req, res, next) {
  const result = await pool.query(
    `SELECT is_admin FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 AND left_at IS NULL`,
    [req.params.conversationId, req.session.userId]
  );
  if (result.rowCount === 0 || !result.rows[0].is_admin) {
    return res.status(403).json({ error: 'Action réservée aux administrateurs du groupe.' });
  }
  next();
}

router.post('/:conversationId/members', requireAuth, requireConversationMember, requireGroupAdmin, async (req, res) => {
  try {
    const { userId } = req.body;
    if (!userId) return res.status(400).json({ error: 'userId requis.' });
    await pool.query(
      `INSERT INTO conversation_members (conversation_id, user_id) VALUES ($1, $2)
       ON CONFLICT (conversation_id, user_id) DO UPDATE SET left_at = NULL`,
      [req.params.conversationId, userId]
    );
    res.json({ message: 'Membre ajouté.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

router.delete('/:conversationId/members/:userId', requireAuth, requireConversationMember, async (req, res) => {
  try {
    const isSelf = req.params.userId === req.session.userId;
    if (!isSelf) {
      const check = await pool.query(
        `SELECT is_admin FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 AND left_at IS NULL`,
        [req.params.conversationId, req.session.userId]
      );
      if (check.rowCount === 0 || !check.rows[0].is_admin) {
        return res.status(403).json({ error: 'Seul un administrateur peut retirer un autre membre.' });
      }
    }
    await pool.query(
      `UPDATE conversation_members SET left_at = now() WHERE conversation_id = $1 AND user_id = $2`,
      [req.params.conversationId, req.params.userId]
    );
    res.json({ message: isSelf ? 'Vous avez quitté le groupe.' : 'Membre retiré.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

router.patch('/:conversationId/members/:userId/admin', requireAuth, requireConversationMember, requireGroupAdmin, async (req, res) => {
  try {
    const { isAdmin } = req.body;
    await pool.query(
      `UPDATE conversation_members SET is_admin = $1 WHERE conversation_id = $2 AND user_id = $3`,
      [!!isAdmin, req.params.conversationId, req.params.userId]
    );
    res.json({ message: isAdmin ? 'Promu administrateur.' : "Droits d'administrateur retirés." });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

router.delete('/:conversationId/groups', requireAuth, requireConversationMember, requireGroupAdmin, async (req, res) => {
  try {
    await pool.query(`DELETE FROM conversations WHERE id = $1 AND type = 'group'`, [req.params.conversationId]);
    res.json({ message: 'Groupe supprimé.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

module.exports = router;
module.exports.isBlockedEitherWay = isBlockedEitherWay;
