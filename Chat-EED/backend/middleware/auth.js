// Vérifie qu'une session utilisateur valide existe.
// La source de vérité est req.session.userId, posée lors du login (voir routes/auth.js).
function requireAuth(req, res, next) {
  if (!req.session || !req.session.userId) {
    return res.status(401).json({ error: 'Non authentifié. Veuillez vous connecter.' });
  }
  next();
}

// Vérifie que l'utilisateur connecté est bien membre de la conversation ciblée.
// Utilisé par les routes de messages/conversations. Nécessite req.session.userId.
async function requireConversationMember(req, res, next) {
  const pool = require('../config/db');
  const { conversationId } = req.params;
  try {
    const result = await pool.query(
      `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 AND left_at IS NULL`,
      [conversationId, req.session.userId]
    );
    if (result.rowCount === 0) {
      return res.status(403).json({ error: "Vous n'êtes pas membre de cette conversation." });
    }
    next();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
}

module.exports = { requireAuth, requireConversationMember };
