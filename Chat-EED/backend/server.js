require('dotenv').config();
const path = require('path');
const express = require('express');
const http = require('http');
const helmet = require('helmet');
const cors = require('cors');
const session = require('express-session');
const pgSession = require('connect-pg-simple')(session);
const rateLimit = require('express-rate-limit');
const { Server } = require('socket.io');

const pool = require('./config/db');
const { registerWebSocket } = require('./websocket');

const app = express();
const server = http.createServer(app);

// =============== SÉCURITÉ ===============
app.use(helmet({
  contentSecurityPolicy: false, // ajuster/activer en production avec les bonnes directives
}));
app.use(cors({ origin: process.env.APP_URL || true, credentials: true }));
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));

const limiter = rateLimit({
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS || 60000),
  max: Number(process.env.RATE_LIMIT_MAX || 100),
  standardHeaders: true,
  legacyHeaders: false,
});
app.use('/api/', limiter);

// =============== SESSIONS (stockées en base PostgreSQL — jamais en mémoire en prod) ===============
const sessionMiddleware = session({
  store: new pgSession({ pool, tableName: 'sessions', createTableIfMissing: false }),
  secret: process.env.SESSION_SECRET || 'dev_secret_a_changer',
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 30 * 24 * 60 * 60 * 1000, // 30 jours — session persistante
  },
});
app.use(sessionMiddleware);

// =============== FICHIERS STATIQUES ===============
// index.html / style.css / main.js restent à la racine du projet, comme demandé
const ROOT = path.join(__dirname, '..');
app.use(express.static(ROOT, { index: 'index.html' }));
app.use('/uploads', express.static(path.join(ROOT, 'uploads')));

// =============== ROUTES API ===============
app.use('/api/auth', require('./routes/auth'));
app.use('/api/users', require('./routes/users'));
app.use('/api/conversations', require('./routes/conversations'));
app.use('/api/messages', require('./routes/messages'));
app.use('/api/upload', require('./routes/upload'));
app.use('/api/notifications', require('./routes/notifications'));

app.get('/api/health', (req, res) => res.json({ status: 'ok', app: 'ChatEED' }));

// =============== GESTION DES ERREURS ===============
app.use((req, res, next) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Route API introuvable.' });
  next();
});
app.use((err, req, res, next) => {
  console.error('[Chat EED] Erreur non gérée:', err);
  res.status(500).json({ error: 'Erreur interne du serveur.' });
});

// =============== WEBSOCKET ===============
const io = new Server(server, {
  cors: { origin: process.env.APP_URL || true, credentials: true },
});
app.set('io', io);
registerWebSocket(io, sessionMiddleware);

// =============== DÉMARRAGE ===============
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`🔥 Chat EED démarré sur http://localhost:${PORT}`);
  console.log(`   Environnement: ${process.env.NODE_ENV || 'development'}`);
});

module.exports = { app, server, io };
