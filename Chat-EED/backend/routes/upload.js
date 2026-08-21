const express = require('express');
const multer = require('multer');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const pool = require('../config/db');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

const ALLOWED_MIME = new Set([
  // images
  'image/jpeg', 'image/png', 'image/webp', 'image/gif',
  // vidéos
  'video/mp4', 'video/webm', 'video/quicktime',
  // audio (messages vocaux)
  'audio/webm', 'audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/wav',
  // documents
  'application/pdf', 'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain', 'application/zip',
]);

const MAX_SIZE_BYTES = Number(process.env.MAX_FILE_SIZE_MB || 25) * 1024 * 1024;
const UPLOAD_DIR = path.join(__dirname, '..', '..', process.env.UPLOAD_DIR || 'uploads');

if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    // Nommage sécurisé : jamais le nom original fourni par le client
    const safeExt = path.extname(file.originalname).toLowerCase().replace(/[^a-z0-9.]/g, '');
    const randomName = crypto.randomBytes(24).toString('hex');
    cb(null, `${randomName}${safeExt}`);
  },
});

const fileFilter = (req, file, cb) => {
  if (!ALLOWED_MIME.has(file.mimetype)) {
    return cb(new Error('Type de fichier non autorisé.'));
  }
  cb(null, true);
};

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: MAX_SIZE_BYTES },
});

function messageTypeFromMime(mime) {
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'voice';
  return 'file';
}

// =============== UPLOAD GÉNÉRIQUE (image / vidéo / document / vocal) ===============
router.post('/', requireAuth, (req, res) => {
  upload.single('file')(req, res, async (err) => {
    if (err) {
      const msg = err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
        ? `Fichier trop volumineux (max ${process.env.MAX_FILE_SIZE_MB || 25} Mo).`
        : err.message;
      return res.status(400).json({ error: msg });
    }
    if (!req.file) return res.status(400).json({ error: 'Aucun fichier reçu.' });

    try {
      // On crée l'attachment détaché (message_id sera lié lors de l'envoi du message)
      // On utilise une astuce : on crée un message "brouillon" invisible côté client
      // via l'endpoint /api/messages qui référencera cet attachmentId.
      const result = await pool.query(
        `INSERT INTO message_attachments (message_id, file_name, file_path, mime_type, size_bytes, duration_sec)
         VALUES (NULL, $1, $2, $3, $4, $5) RETURNING id`,
        [req.file.originalname, `/uploads/${req.file.filename}`, req.file.mimetype, req.file.size, req.body.durationSec || null]
      );

      res.status(201).json({
        attachmentId: result.rows[0].id,
        url: `/uploads/${req.file.filename}`,
        mimeType: req.file.mimetype,
        sizeBytes: req.file.size,
        suggestedMessageType: messageTypeFromMime(req.file.mimetype),
      });
    } catch (dbErr) {
      // Nettoyage du fichier si l'enregistrement DB échoue
      fs.unlink(path.join(UPLOAD_DIR, req.file.filename), () => {});
      console.error(dbErr);
      res.status(500).json({ error: 'Erreur serveur lors de l\'enregistrement du fichier.' });
    }
  });
});

// =============== TÉLÉCHARGEMENT SÉCURISÉ D'UN FICHIER ===============
// Contrôle d'accès : seul un membre de la conversation contenant ce fichier peut le télécharger.
router.get('/:attachmentId', requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT ma.file_path, ma.file_name, ma.mime_type, m.conversation_id
       FROM message_attachments ma
       JOIN messages m ON m.id = ma.message_id
       WHERE ma.id = $1`,
      [req.params.attachmentId]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Fichier introuvable.' });
    const att = result.rows[0];

    const member = await pool.query(
      `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 AND left_at IS NULL`,
      [att.conversation_id, req.session.userId]
    );
    if (member.rowCount === 0) return res.status(403).json({ error: 'Accès refusé.' });

    res.download(path.join(__dirname, '..', '..', att.file_path.replace(/^\//, '')), att.file_name);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur.' });
  }
});

module.exports = router;
