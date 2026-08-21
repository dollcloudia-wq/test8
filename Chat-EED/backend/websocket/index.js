const pool = require('../config/db');

// Map userId -> Set de socket.id (un utilisateur peut avoir plusieurs onglets/appareils ouverts)
const onlineUsers = new Map();

function registerWebSocket(io, sessionMiddleware) {
  // Réutilise le middleware de session Express pour authentifier les connexions WebSocket
  io.use((socket, next) => {
    sessionMiddleware(socket.request, {}, next);
  });

  io.use((socket, next) => {
    const userId = socket.request.session?.userId;
    if (!userId) return next(new Error('Non authentifié.'));
    socket.userId = userId;
    next();
  });

  io.on('connection', async (socket) => {
    const userId = socket.userId;

    // --- Présence : marquer en ligne ---
    if (!onlineUsers.has(userId)) onlineUsers.set(userId, new Set());
    onlineUsers.get(userId).add(socket.id);

    if (onlineUsers.get(userId).size === 1) {
      await pool.query(`UPDATE profiles SET is_online = TRUE WHERE user_id = $1`, [userId]);
      broadcastPresence(io, userId, true);
    }

    // Rejoindre la room de chacune de ses conversations pour recevoir les messages en temps réel
    const convs = await pool.query(
      `SELECT conversation_id FROM conversation_members WHERE user_id = $1 AND left_at IS NULL`,
      [userId]
    );
    for (const row of convs.rows) {
      socket.join(`conversation:${row.conversation_id}`);
    }
    socket.join(`user:${userId}`);

    // --- Indicateur de frappe ---
    socket.on('typing:start', ({ conversationId }) => {
      socket.to(`conversation:${conversationId}`).emit('typing:start', { conversationId, userId });
    });
    socket.on('typing:stop', ({ conversationId }) => {
      socket.to(`conversation:${conversationId}`).emit('typing:stop', { conversationId, userId });
    });

    // --- Rejoindre une nouvelle conversation dynamiquement (ex: nouveau groupe, nouvelle DM) ---
    socket.on('conversation:join', ({ conversationId }) => {
      socket.join(`conversation:${conversationId}`);
    });

    // --- Accusé de réception (delivered) dès que le destinataire est en ligne ---
    socket.on('message:delivered', async ({ messageId }) => {
      try {
        const result = await pool.query(
          `UPDATE messages SET status = 'delivered' WHERE id = $1 AND status = 'sent' RETURNING conversation_id`,
          [messageId]
        );
        if (result.rowCount > 0) {
          io.to(`conversation:${result.rows[0].conversation_id}`).emit('message:status', { messageId, status: 'delivered' });
        }
      } catch (err) {
        console.error(err);
      }
    });

    // --- Déconnexion ---
    socket.on('disconnect', async () => {
      const set = onlineUsers.get(userId);
      if (set) {
        set.delete(socket.id);
        if (set.size === 0) {
          onlineUsers.delete(userId);
          await pool.query(`UPDATE profiles SET is_online = FALSE, last_seen_at = now() WHERE user_id = $1`, [userId]);
          broadcastPresence(io, userId, false);
        }
      }
    });
  });
}

async function broadcastPresence(io, userId, isOnline) {
  // Diffuse le changement de statut uniquement aux conversations partagées avec cet utilisateur
  const convs = await pool.query(
    `SELECT conversation_id FROM conversation_members WHERE user_id = $1 AND left_at IS NULL`,
    [userId]
  );
  for (const row of convs.rows) {
    io.to(`conversation:${row.conversation_id}`).emit('presence:update', { userId, isOnline });
  }
}

module.exports = { registerWebSocket, onlineUsers };
