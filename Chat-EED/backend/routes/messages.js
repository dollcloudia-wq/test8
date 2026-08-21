const express = require('express');
const pool = require('../config/db');
const { requireAuth, requireConversationMember } = require('../middleware/auth');
const { isBlockedEitherWay } = require('./conversations');

const router = express.Router();

// =============== HISTORIQUE PAGINÉ ===============
// GET /api/messages/:conversationId?before=<ISO date>&limit=30
router.get('/:conversationId', requireAuth, requireConversationMember, async (req, res) => {
  try {
    const { conversationId } = req.params;
    const userId = req.session.userId;
    const limit = Math.min(Number(req.query.limit) || 30, 100);
    const before = req.query.before ? new Date(req.query.before) : new Date();

    const result = await pool.query(
      `SELECT m.id, m.sender_id, m.receiver_id, m.content, m.message_type, m.reply_to_id,
              m.status, m.is_edited, m.deleted_for_all, m.created_at, m.updated_at,
              (md.user_id IS NOT NULL) AS deleted_for_me
       FROM messages m
       LEFT JOIN message_deletions md ON md.message_id = m.id AND md.user_id = $3
       WHERE m.conversation_id = $1 AND m.created_at < $2
       ORDER BY m.created_at DESC
       LIMIT $4`,
      [conversationId, before, userId, limit]
    );

    const messageIds = result.rows.map(r => r.id);
    let attachmentsByMessage = {};
    if (messageIds.length > 0) {
      const att = await pool.query(
        `SELECT * FROM message_attachments WHERE message_id = ANY($1::uuid[])`,
        [messageIds]
      );
      for (const a of att.rows) {
        (attachmentsByMessage[a.message_id] ||= []).push({
          id: a.id, fileName: a.file_name, filePath: a.file_path, mimeType: a.mime_type,
          sizeBytes: Number(a.size_bytes), durationSec: a.duration_sec,
        });
      }
    }

    const messages = result.rows
      .filter(m => !m.deleted_for_me)
      .reverse()
      .map(m => ({
        id: m.id,
        senderId: m.sender_id,
        receiverId: m.receiver_id,
        content: m.deleted_for_all ? null : m.content,
        messageType: m.deleted_for_all ? 'deleted' : m.message_type,
        replyToId: m.reply_to_id,
        status: m.status,
        isEdited: m.is_edited,
        deletedForAll: m.deleted_for_all,
        createdAt: m.created_at,
        updatedAt: m.updated_at,
        attachments: m.deleted_for_all ? [] : (attachmentsByMessage[m.id] || []),
      }));

    res.json({ messages, hasMore: result.rows.length === limit });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

// =============== RECHERCHE DANS UNE CONVERSATION ===============
router.get('/:conversationId/search', requireAuth, requireConversationMember, async (req, res) => {
  try {
    const q = (req.query.q || '').trim();
    if (!q) return res.json({ messages: [] });
    const result = await pool.query(
      `SELECT id, sender_id, content, message_type, created_at
       FROM messages
       WHERE conversation_id = $1 AND deleted_for_all = FALSE AND content ILIKE $2
       ORDER BY created_at DESC LIMIT 50`,
      [req.params.conversationId, `%${q}%`]
    );
    res.json({ messages: result.rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

// =============== ENVOI D'UN MESSAGE (texte, ou métadonnées d'un fichier déjà uploadé) ===============
// La diffusion temps réel se fait via WebSocket (backend/websocket) ; cette route sert de
// persistance HTTP de secours / API REST classique.
router.post('/:conversationId', requireAuth, requireConversationMember, async (req, res) => {
  try {
    const { conversationId } = req.params;
    const userId = req.session.userId;
    const { content, messageType = 'text', replyToId, attachmentIds } = req.body;

    if (messageType === 'text' && (!content || !content.trim())) {
      return res.status(400).json({ error: 'Message vide.' });
    }

    // Pour une conversation directe : vérifier qu'aucun blocage n'existe
    const convResult = await pool.query(`SELECT type FROM conversations WHERE id = $1`, [conversationId]);
    if (convResult.rows[0]?.type === 'direct') {
      const peer = await pool.query(
        `SELECT user_id FROM conversation_members WHERE conversation_id = $1 AND user_id != $2`,
        [conversationId, userId]
      );
      if (peer.rowCount > 0 && await isBlockedEitherWay(userId, peer.rows[0].user_id)) {
        return res.status(403).json({ error: 'Impossible d\'envoyer un message : blocage actif.' });
      }
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const inserted = await client.query(
        `INSERT INTO messages (conversation_id, sender_id, content, message_type, reply_to_id)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [conversationId, userId, content || null, messageType, replyToId || null]
      );
      const message = inserted.rows[0];

      if (Array.isArray(attachmentIds) && attachmentIds.length > 0) {
        await client.query(
          `UPDATE message_attachments SET message_id = $1 WHERE id = ANY($2::uuid[])`,
          [message.id, attachmentIds]
        );
      }

      await client.query(`UPDATE conversations SET last_message_at = now() WHERE id = $1`, [conversationId]);
      await client.query('COMMIT');

      const io = req.app.get('io');
      io.to(`conversation:${conversationId}`).emit('message:new', { message });

      res.status(201).json({ message });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Erreur serveur lors de l'envoi du message." });
  }
});

// =============== MODIFIER UN MESSAGE ===============
router.patch('/message/:messageId', requireAuth, async (req, res) => {
  try {
    const { content } = req.body;
    const result = await pool.query(
      `UPDATE messages SET content = $1, is_edited = TRUE
       WHERE id = $2 AND sender_id = $3 AND message_type = 'text'
       RETURNING *`,
      [content, req.params.messageId, req.session.userId]
    );
    if (result.rowCount === 0) return res.status(403).json({ error: 'Modification impossible.' });

    const io = req.app.get('io');
    io.to(`conversation:${result.rows[0].conversation_id}`).emit('message:edited', { message: result.rows[0] });
    res.json({ message: result.rows[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

// =============== SUPPRIMER POUR SOI ===============
router.delete('/message/:messageId/me', requireAuth, async (req, res) => {
  try {
    await pool.query(
      `INSERT INTO message_deletions (message_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [req.params.messageId, req.session.userId]
    );
    res.json({ message: 'Message supprimé pour vous.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

// =============== SUPPRIMER POUR TOUS ===============
router.delete('/message/:messageId/all', requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      `UPDATE messages SET deleted_for_all = TRUE, content = NULL
       WHERE id = $1 AND sender_id = $2 RETURNING conversation_id`,
      [req.params.messageId, req.session.userId]
    );
    if (result.rowCount === 0) return res.status(403).json({ error: 'Suppression impossible.' });

    const io = req.app.get('io');
    io.to(`conversation:${result.rows[0].conversation_id}`).emit('message:deleted', { messageId: req.params.messageId });
    res.json({ message: 'Message supprimé pour tous.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

// =============== TRANSFÉRER UN MESSAGE ===============
router.post('/message/:messageId/forward', requireAuth, async (req, res) => {
  try {
    const { targetConversationId } = req.body;
    const original = await pool.query(`SELECT * FROM messages WHERE id = $1`, [req.params.messageId]);
    if (original.rowCount === 0) return res.status(404).json({ error: 'Message introuvable.' });

    const check = await pool.query(
      `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 AND left_at IS NULL`,
      [targetConversationId, req.session.userId]
    );
    if (check.rowCount === 0) return res.status(403).json({ error: "Vous n'êtes pas membre de cette conversation." });

    const inserted = await pool.query(
      `INSERT INTO messages (conversation_id, sender_id, content, message_type) VALUES ($1, $2, $3, $4) RETURNING *`,
      [targetConversationId, req.session.userId, original.rows[0].content, original.rows[0].message_type]
    );
    await pool.query(`UPDATE conversations SET last_message_at = now() WHERE id = $1`, [targetConversationId]);

    const io = req.app.get('io');
    io.to(`conversation:${targetConversationId}`).emit('message:new', { message: inserted.rows[0] });
    res.status(201).json({ message: inserted.rows[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

module.exports = router;
