// ============================================
// CHAT EED — main.js
// Aucune donnée simulée : tout passe par l'API backend (/api/*) et WebSocket.
// ============================================

const state = {
  user: null,
  socket: null,
  conversations: [],
  activeConversationId: null,
  messagesByConv: {},
  typingTimeout: null,
  mediaRecorder: null,
  recordedChunks: [],
  recordingStart: null,
  recordingTimer: null,
  pendingAttachment: null, // { attachmentId, url, mimeType, suggestedMessageType }
};

const el = (id) => document.getElementById(id);
const qs = (sel, root = document) => root.querySelector(sel);

// ============ UTILITAIRES API ============
async function api(path, options = {}) {
  const res = await fetch(`/api${path}`, {
    method: options.method || 'GET',
    headers: options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' },
    body: options.body instanceof FormData ? options.body : (options.body ? JSON.stringify(options.body) : undefined),
    credentials: 'same-origin',
  });
  let data = {};
  try { data = await res.json(); } catch (_) {}
  if (!res.ok) throw new Error(data.error || `Erreur ${res.status}`);
  return data;
}

function toast(message, type = 'info') {
  const container = el('toast-container');
  const div = document.createElement('div');
  div.className = `toast ${type === 'error' ? 'error' : ''}`;
  div.textContent = message;
  container.appendChild(div);
  setTimeout(() => div.remove(), 4000);
}

function initials(name) {
  if (!name) return '?';
  return name.trim().split(/\s+/).slice(0, 2).map(w => w[0]?.toUpperCase() || '').join('');
}

function formatTime(dateStr) {
  const d = new Date(dateStr);
  return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}
function formatDay(dateStr) {
  const d = new Date(dateStr);
  const today = new Date();
  const yest = new Date(); yest.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Aujourd'hui";
  if (d.toDateString() === yest.toDateString()) return 'Hier';
  return d.toLocaleDateString('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' });
}

// ============ INTRODUCTION ANIMÉE ============
function playIntroThenBoot() {
  const already = sessionStorage.getItem('chateed_intro_played');
  const introEl = el('intro-screen');
  if (already) {
    introEl.style.display = 'none';
    boot();
    return;
  }
  sessionStorage.setItem('chateed_intro_played', '1');
  setTimeout(() => {
    introEl.classList.add('fade-out');
    setTimeout(() => { introEl.style.display = 'none'; boot(); }, 650);
  }, 2200);
}

// ============ DÉMARRAGE / VÉRIFICATION DE SESSION ============
async function boot() {
  try {
    const data = await api('/auth/me');
    state.user = data.user;
    enterApp();
  } catch (_) {
    el('auth-screen').classList.remove('hidden');
  }
}

// ============ AUTH — NAVIGATION ENTRE FORMULAIRES ============
el('show-register').onclick = () => switchAuthForm('register-form');
el('show-login').onclick = () => switchAuthForm('login-form');
el('show-forgot').onclick = () => switchAuthForm('forgot-form');
el('back-to-login').onclick = () => switchAuthForm('login-form');

function switchAuthForm(id) {
  ['login-form', 'register-form', 'forgot-form'].forEach(f => el(f).classList.toggle('hidden', f !== id));
}

// ============ AUTH — CONNEXION ============
el('login-submit').onclick = async () => {
  const btn = el('login-submit');
  const errorEl = el('login-error');
  errorEl.textContent = '';
  const email = el('login-email').value.trim();
  const password = el('login-password').value;
  if (!email || !password) { errorEl.textContent = 'Veuillez remplir tous les champs.'; return; }
  btn.disabled = true; btn.textContent = 'Connexion...';
  try {
    const data = await api('/auth/login', { method: 'POST', body: { email, password } });
    state.user = data.user;
    enterApp();
  } catch (err) {
    errorEl.textContent = err.message;
  } finally {
    btn.disabled = false; btn.textContent = 'Se connecter';
  }
};

// ============ AUTH — INSCRIPTION ============
el('register-submit').onclick = async () => {
  const btn = el('register-submit');
  const errorEl = el('register-error');
  errorEl.textContent = '';
  const fullName = el('reg-fullname').value.trim();
  const username = el('reg-username').value.trim();
  const email = el('reg-email').value.trim();
  const password = el('reg-password').value;
  const confirmPassword = el('reg-confirm').value;
  if (!fullName || !username || !email || !password || !confirmPassword) {
    errorEl.textContent = 'Veuillez remplir tous les champs.'; return;
  }
  btn.disabled = true; btn.textContent = 'Création...';
  try {
    const data = await api('/auth/register', { method: 'POST', body: { fullName, username, email, password, confirmPassword } });
    state.user = data.user;
    enterApp();
  } catch (err) {
    errorEl.textContent = err.message;
  } finally {
    btn.disabled = false; btn.textContent = 'Créer mon compte';
  }
};

// ============ AUTH — MOT DE PASSE OUBLIÉ ============
el('forgot-submit').onclick = async () => {
  const btn = el('forgot-submit');
  const errorEl = el('forgot-error');
  errorEl.textContent = '';
  const email = el('forgot-email').value.trim();
  if (!email) { errorEl.textContent = 'Veuillez saisir votre email.'; return; }
  btn.disabled = true; btn.textContent = 'Envoi...';
  try {
    const data = await api('/auth/forgot-password', { method: 'POST', body: { email } });
    toast(data.message);
    switchAuthForm('login-form');
  } catch (err) {
    errorEl.textContent = err.message;
  } finally {
    btn.disabled = false; btn.textContent = 'Envoyer le lien';
  }
};

// ============ AUTH — GOOGLE ============
// Nécessite que le frontend charge la lib Google Identity Services et obtienne un idToken,
// qui est ensuite vérifié côté serveur dans /api/auth/google (voir backend/routes/auth.js).
// Ici on affiche un message clair si GOOGLE_CLIENT_ID n'est pas configuré, plutôt que de simuler la connexion.
function setupGoogleButton(buttonId) {
  el(buttonId).onclick = () => {
    toast("Connexion Google : nécessite la configuration de GOOGLE_CLIENT_ID côté serveur et l'intégration du script Google Identity Services. Voir le README.", 'error');
  };
}
setupGoogleButton('google-login-btn');
setupGoogleButton('google-register-btn');

// ============ ENTRÉE DANS L'APPLICATION ============
function enterApp() {
  el('auth-screen').classList.add('hidden');
  el('app-screen').classList.remove('hidden');
  connectSocket();
  loadConversations();
  requestBrowserNotifPermission();
}

function requestBrowserNotifPermission() {
  if ('Notification' in window && Notification.permission === 'default') {
    Notification.requestPermission();
  }
}

// ============ WEBSOCKET ============
function connectSocket() {
  state.socket = io({ withCredentials: true });

  state.socket.on('message:new', ({ message }) => {
    appendIncomingMessage(message);
    if (message.senderId !== state.user.id) {
      state.socket.emit('message:delivered', { messageId: message.id });
      notifyNewMessage(message);
    }
    refreshConversationPreview(message);
  });

  state.socket.on('message:edited', ({ message }) => updateMessageInDom(message));
  state.socket.on('message:deleted', ({ messageId }) => markMessageDeletedInDom(messageId));
  state.socket.on('message:status', ({ messageId, status }) => updateMessageStatusInDom(messageId, status));
  state.socket.on('conversation:read', ({ conversationId, readerId }) => {
    if (readerId !== state.user.id) markConversationSeenInDom(conversationId);
  });

  state.socket.on('typing:start', ({ conversationId, userId }) => {
    if (conversationId === state.activeConversationId && userId !== state.user.id) {
      el('typing-indicator').textContent = 'En train d\'écrire...';
    }
  });
  state.socket.on('typing:stop', ({ conversationId, userId }) => {
    if (conversationId === state.activeConversationId) el('typing-indicator').textContent = '';
  });

  state.socket.on('presence:update', ({ userId, isOnline }) => {
    updatePresenceInDom(userId, isOnline);
  });
}

function notifyNewMessage(message) {
  if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
    new Notification('Chat EED', { body: message.content || 'Nouveau message', icon: 'assets/logo.png' });
  }
}

// ============ CONVERSATIONS ============
async function loadConversations() {
  try {
    const data = await api('/conversations');
    state.conversations = data.conversations;
    renderConvList();
  } catch (err) {
    toast(err.message, 'error');
  }
}

function renderConvList() {
  const list = el('conv-list');
  if (state.conversations.length === 0) {
    list.innerHTML = `<div class="empty-state">Aucune conversation pour le moment.<br>Recherchez un utilisateur avec @ pour commencer.</div>`;
    return;
  }
  list.innerHTML = '';
  for (const conv of state.conversations) {
    const name = conv.type === 'group' ? conv.groupName : (conv.peer?.fullName || conv.peer?.username || 'Utilisateur');
    const item = document.createElement('div');
    item.className = 'conv-item' + (conv.id === state.activeConversationId ? ' active' : '');
    item.dataset.convId = conv.id;
    const online = conv.type === 'direct' && conv.peer?.isOnline;
    item.innerHTML = `
      <div class="avatar" data-avatar-for="${conv.id}">
        ${avatarInner(conv.type === 'group' ? conv.groupAvatar : conv.peer?.avatarUrl, name)}
        ${online ? '<span class="online-dot"></span>' : ''}
      </div>
      <div class="conv-info">
        <div class="row1">
          <span class="name">${escapeHtml(name)}</span>
          <span class="time">${conv.lastMessage ? formatTime(conv.lastMessage.createdAt) : ''}</span>
        </div>
        <div class="row2">
          <span class="preview">${previewText(conv.lastMessage)}</span>
          ${conv.unreadCount > 0 ? `<span class="unread-badge">${conv.unreadCount}</span>` : ''}
        </div>
      </div>`;
    item.onclick = () => openConversation(conv.id);
    list.appendChild(item);
  }
}

function previewText(lastMessage) {
  if (!lastMessage) return 'Aucun message';
  const map = { text: lastMessage.content, image: '📷 Photo', video: '🎥 Vidéo', voice: '🎤 Message vocal', file: '📎 Fichier' };
  return escapeHtml(map[lastMessage.type] || lastMessage.content || '');
}

function avatarInner(url, name) {
  return url ? `<img src="${url}" alt="" />` : initials(name);
}

function escapeHtml(str) {
  if (!str) return '';
  const d = document.createElement('div');
  d.textContent = str;
  return d.innerHTML;
}

async function openConversation(conversationId) {
  state.activeConversationId = conversationId;
  document.getElementById('app-screen').classList.add('showing-conversation');
  el('no-conversation').classList.add('hidden');
  el('active-conversation').classList.remove('hidden');
  el('active-conversation').style.display = 'flex';
  el('search-results').classList.add('hidden');
  el('search-input').value = '';

  const conv = state.conversations.find(c => c.id === conversationId);
  renderConvHeader(conv);
  renderConvList();

  state.socket.emit('conversation:join', { conversationId });

  el('messages-area').innerHTML = `<div class="empty-state">Chargement des messages...</div>`;
  try {
    const data = await api(`/messages/${conversationId}?limit=30`);
    state.messagesByConv[conversationId] = data.messages;
    renderMessages(conversationId);
    await api(`/conversations/${conversationId}/read`, { method: 'POST' });
    if (conv) conv.unreadCount = 0;
    renderConvList();
  } catch (err) {
    toast(err.message, 'error');
  }
}

function renderConvHeader(conv) {
  if (!conv) return;
  const name = conv.type === 'group' ? conv.groupName : (conv.peer?.fullName || conv.peer?.username);
  el('conv-header-name').textContent = name || '';
  el('conv-header-avatar').innerHTML = avatarInner(conv.type === 'group' ? conv.groupAvatar : conv.peer?.avatarUrl, name);
  if (conv.type === 'direct') {
    el('conv-header-status').textContent = conv.peer?.isOnline ? 'En ligne' : '';
  } else {
    el('conv-header-status').textContent = 'Groupe';
  }
}

function renderMessages(conversationId) {
  const messages = state.messagesByConv[conversationId] || [];
  const area = el('messages-area');
  area.innerHTML = '';
  let lastDay = null;
  for (const msg of messages) {
    const day = formatDay(msg.createdAt);
    if (day !== lastDay) {
      const sep = document.createElement('div');
      sep.className = 'date-sep';
      sep.textContent = day;
      area.appendChild(sep);
      lastDay = day;
    }
    area.appendChild(renderMessageRow(msg));
  }
  area.scrollTop = area.scrollHeight;
}

function renderMessageRow(msg) {
  const row = document.createElement('div');
  row.className = 'msg-row ' + (msg.senderId === state.user.id ? 'me' : 'them');
  row.dataset.messageId = msg.id;

  const bubble = document.createElement('div');
  bubble.className = 'bubble' + (msg.deletedForAll ? ' deleted' : '');

  if (msg.deletedForAll) {
    bubble.textContent = 'Ce message a été supprimé';
  } else {
    bubble.innerHTML = renderBubbleContent(msg);
  }

  const meta = document.createElement('div');
  meta.className = 'meta';
  meta.innerHTML = `${msg.isEdited ? '<span>modifié</span>' : ''}<span>${formatTime(msg.createdAt)}</span>${msg.senderId === state.user.id ? `<span class="status-tick">${statusTick(msg.status)}</span>` : ''}`;
  bubble.appendChild(meta);

  row.appendChild(bubble);
  return row;
}

function renderBubbleContent(msg) {
  const att = (msg.attachments || [])[0];
  if (msg.messageType === 'image' && att) {
    return `<img class="attachment-img" src="${att.filePath}" alt="image" />`;
  }
  if (msg.messageType === 'video' && att) {
    return `<video class="attachment-video" src="${att.filePath}" controls></video>`;
  }
  if (msg.messageType === 'voice' && att) {
    return `<div class="voice-note"><audio src="${att.filePath}" controls></audio></div>`;
  }
  if (msg.messageType === 'file' && att) {
    return `<div class="file-attachment">📄 <a href="${att.filePath}" download="${escapeHtml(att.fileName)}">${escapeHtml(att.fileName)}</a></div>`;
  }
  return escapeHtml(msg.content || '');
}

function statusTick(status) {
  if (status === 'read') return '✓✓';
  if (status === 'delivered') return '✓✓';
  return '✓';
}

// ============ ENVOI DE MESSAGES ============
const messageInput = el('message-input');
messageInput.addEventListener('input', () => {
  messageInput.style.height = 'auto';
  messageInput.style.height = Math.min(messageInput.scrollHeight, 120) + 'px';
  if (!state.activeConversationId) return;
  state.socket.emit('typing:start', { conversationId: state.activeConversationId });
  clearTimeout(state.typingTimeout);
  state.typingTimeout = setTimeout(() => {
    state.socket.emit('typing:stop', { conversationId: state.activeConversationId });
  }, 1500);
});
messageInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); }
});
el('send-btn').onclick = sendMessage;

async function sendMessage() {
  const content = messageInput.value.trim();
  if (!content && !state.pendingAttachment) return;
  if (!state.activeConversationId) return;

  const body = state.pendingAttachment
    ? { messageType: state.pendingAttachment.suggestedMessageType, attachmentIds: [state.pendingAttachment.attachmentId], content: content || null }
    : { content, messageType: 'text' };

  messageInput.value = '';
  messageInput.style.height = 'auto';
  state.pendingAttachment = null;

  try {
    const data = await api(`/messages/${state.activeConversationId}`, { method: 'POST', body });
    (state.messagesByConv[state.activeConversationId] ||= []).push(data.message);
    renderMessages(state.activeConversationId);
  } catch (err) {
    toast(err.message, 'error');
  }
}

function appendIncomingMessage(message) {
  const list = (state.messagesByConv[message.conversationId] ||= []);
  if (list.some(m => m.id === message.id)) return;
  list.push(message);
  if (message.conversationId === state.activeConversationId) {
    renderMessages(state.activeConversationId);
    api(`/conversations/${state.activeConversationId}/read`, { method: 'POST' }).catch(() => {});
  }
}

function refreshConversationPreview(message) {
  const conv = state.conversations.find(c => c.id === message.conversationId);
  if (!conv) { loadConversations(); return; }
  conv.lastMessage = { content: message.content, type: message.messageType, createdAt: message.createdAt, senderId: message.senderId };
  if (message.conversationId !== state.activeConversationId && message.senderId !== state.user.id) {
    conv.unreadCount = (conv.unreadCount || 0) + 1;
  }
  state.conversations.sort((a, b) => new Date(b.lastMessage?.createdAt || 0) - new Date(a.lastMessage?.createdAt || 0));
  renderConvList();
}

function updateMessageInDom(message) {
  const list = state.messagesByConv[message.conversationId];
  if (list) {
    const idx = list.findIndex(m => m.id === message.id);
    if (idx >= 0) list[idx] = { ...list[idx], content: message.content, isEdited: true };
  }
  if (message.conversationId === state.activeConversationId) renderMessages(state.activeConversationId);
}
function markMessageDeletedInDom(messageId) {
  for (const convId in state.messagesByConv) {
    const list = state.messagesByConv[convId];
    const idx = list.findIndex(m => m.id === messageId);
    if (idx >= 0) { list[idx].deletedForAll = true; list[idx].content = null; }
  }
  if (state.activeConversationId) renderMessages(state.activeConversationId);
}
function updateMessageStatusInDom(messageId, status) {
  for (const convId in state.messagesByConv) {
    const msg = state.messagesByConv[convId].find(m => m.id === messageId);
    if (msg) msg.status = status;
  }
  if (state.activeConversationId) renderMessages(state.activeConversationId);
}
function markConversationSeenInDom(conversationId) {
  const list = state.messagesByConv[conversationId];
  if (!list) return;
  list.forEach(m => { if (m.senderId === state.user.id) m.status = 'read'; });
  if (conversationId === state.activeConversationId) renderMessages(conversationId);
}
function updatePresenceInDom(userId, isOnline) {
  const conv = state.conversations.find(c => c.type === 'direct' && c.peer?.id === userId);
  if (conv) {
    conv.peer.isOnline = isOnline;
    renderConvList();
    if (conv.id === state.activeConversationId) el('conv-header-status').textContent = isOnline ? 'En ligne' : '';
  }
}

// ============ RECHERCHE PAR USERNAME ============
let searchDebounce;
el('search-input').addEventListener('input', (e) => {
  clearTimeout(searchDebounce);
  const q = e.target.value.trim();
  if (!q) { el('search-results').classList.add('hidden'); return; }
  searchDebounce = setTimeout(() => doSearch(q), 250);
});

async function doSearch(q) {
  try {
    const data = await api(`/users/search?q=${encodeURIComponent(q.replace(/^@/, ''))}`);
    const box = el('search-results');
    box.classList.remove('hidden');
    if (data.users.length === 0) {
      box.innerHTML = `<div class="empty-state">Aucun utilisateur trouvé pour "@${escapeHtml(q.replace(/^@/, ''))}"</div>`;
      return;
    }
    box.innerHTML = '';
    for (const u of data.users) {
      const item = document.createElement('div');
      item.className = 'result-item';
      item.innerHTML = `
        <div class="avatar">${avatarInner(u.avatarUrl, u.fullName)}${u.isOnline ? '<span class="online-dot"></span>' : ''}</div>
        <div class="conv-info">
          <div class="name">${escapeHtml(u.fullName)}</div>
          <div class="preview">@${escapeHtml(u.username)}</div>
        </div>`;
      item.onclick = () => startDirectConversation(u.id);
      box.appendChild(item);
    }
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function startDirectConversation(targetUserId) {
  try {
    const data = await api('/conversations/direct', { method: 'POST', body: { targetUserId } });
    await loadConversations();
    openConversation(data.conversationId);
  } catch (err) {
    toast(err.message, 'error');
  }
}

// ============ FICHIERS & MESSAGES VOCAUX ============
el('attach-btn').onclick = () => el('file-input').click();
el('file-input').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const form = new FormData();
  form.append('file', file);
  try {
    toast('Envoi du fichier en cours...');
    const data = await api('/upload', { method: 'POST', body: form });
    state.pendingAttachment = data;
    sendMessage();
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    e.target.value = '';
  }
});

el('mic-btn').onclick = async () => {
  if (state.mediaRecorder && state.mediaRecorder.state === 'recording') return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    state.recordedChunks = [];
    state.mediaRecorder = new MediaRecorder(stream);
    state.mediaRecorder.ondataavailable = (e) => state.recordedChunks.push(e.data);
    state.mediaRecorder.onstop = async () => {
      stream.getTracks().forEach(t => t.stop());
      if (state.recordingCancelled) { state.recordingCancelled = false; return; }
      const blob = new Blob(state.recordedChunks, { type: 'audio/webm' });
      const durationSec = Math.round((Date.now() - state.recordingStart) / 1000);
      const form = new FormData();
      form.append('file', blob, 'voice-note.webm');
      form.append('durationSec', durationSec);
      try {
        const data = await api('/upload', { method: 'POST', body: form });
        state.pendingAttachment = data;
        sendMessage();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
    state.mediaRecorder.start();
    state.recordingStart = Date.now();
    el('recording-bar').classList.add('active');
    state.recordingTimer = setInterval(() => {
      const secs = Math.floor((Date.now() - state.recordingStart) / 1000);
      el('recording-time').textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
    }, 250);
  } catch (err) {
    toast("Impossible d'accéder au microphone.", 'error');
  }
};

el('cancel-recording').onclick = () => {
  if (state.mediaRecorder && state.mediaRecorder.state === 'recording') {
    state.recordingCancelled = true;
    state.mediaRecorder.stop();
  }
  clearInterval(state.recordingTimer);
  el('recording-bar').classList.remove('active');
};

// Arrêter l'enregistrement en cliquant à nouveau sur le micro pendant l'enregistrement
el('mic-btn').addEventListener('dblclick', () => {
  if (state.mediaRecorder && state.mediaRecorder.state === 'recording') {
    state.mediaRecorder.stop();
    clearInterval(state.recordingTimer);
    el('recording-bar').classList.remove('active');
  }
});

// ============ NAVIGATION MOBILE ============
el('back-to-list').onclick = () => {
  document.getElementById('app-screen').classList.remove('showing-conversation');
};

// ============ PARAMÈTRES (aperçu simple, via prompt/modals légers) ============
el('settings-btn').onclick = openSettingsModal;

async function openSettingsModal() {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal-box">
      <div class="modal-header"><h3>Paramètres</h3><button class="icon-btn" id="close-settings">✕</button></div>
      <div class="modal-body">
        <div class="settings-section">
          <h4>Compte</h4>
          <div class="settings-row"><span>${escapeHtml(state.user.fullName || '')} (@${escapeHtml(state.user.username || '')})</span></div>
          <div class="settings-row"><span>Changer le mot de passe</span><button class="icon-btn" id="change-pwd-btn">✏️</button></div>
          <div class="settings-row"><span>Supprimer le compte</span><button class="icon-btn" id="delete-account-btn">🗑️</button></div>
        </div>
        <div class="settings-section">
          <h4>Apparence</h4>
          <div class="settings-row"><span>Thème sombre</span><div class="switch on" id="theme-switch"></div></div>
        </div>
        <div class="settings-section">
          <h4>Stockage</h4>
          <div class="settings-row" id="storage-row"><span>Chargement...</span></div>
        </div>
        <div class="settings-section">
          <h4>À propos</h4>
          <div class="settings-row"><span>Chat EED — Version 1.0.0</span></div>
        </div>
        <button class="btn-primary" id="logout-btn" style="margin-top:10px;">Déconnexion</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
  el('close-settings').onclick = () => overlay.remove();

  el('theme-switch').onclick = () => {
    const isDark = document.documentElement.dataset.theme !== 'light';
    document.documentElement.dataset.theme = isDark ? 'light' : 'dark';
    qs('#theme-switch').classList.toggle('on', isDark ? false : true);
    api('/users/me/settings', { body: { theme: isDark ? 'light' : 'dark' }, method: 'PATCH' }).catch(() => {});
  };

  el('logout-btn').onclick = async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    location.reload();
  };

  el('delete-account-btn').onclick = async () => {
    if (!confirm('Supprimer définitivement votre compte Chat EED ? Cette action est irréversible.')) return;
    await api('/users/me', { method: 'DELETE' }).catch(err => toast(err.message, 'error'));
    location.reload();
  };

  el('change-pwd-btn').onclick = async () => {
    const currentPassword = prompt('Mot de passe actuel :');
    if (!currentPassword) return;
    const newPassword = prompt('Nouveau mot de passe (min. 8 caractères) :');
    if (!newPassword) return;
    try {
      await api('/users/me/change-password', { method: 'POST', body: { currentPassword, newPassword } });
      toast('Mot de passe changé avec succès.');
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  try {
    const data = await api('/users/me/storage');
    const mb = (data.totalBytes / (1024 * 1024)).toFixed(1);
    el('storage-row').innerHTML = `<span>${mb} Mo utilisés (${data.fileCount} fichier(s))</span>`;
  } catch (_) {
    el('storage-row').innerHTML = `<span>Indisponible</span>`;
  }
}

// ============ NOUVEAU GROUPE (création simple) ============
el('new-group-btn').onclick = async () => {
  const name = prompt('Nom du groupe :');
  if (!name) return;
  try {
    const data = await api('/conversations/groups', { method: 'POST', body: { name, memberIds: [] } });
    await loadConversations();
    openConversation(data.conversationId);
    toast('Groupe créé. Ajoutez des membres via la recherche @ pour les inviter.');
  } catch (err) {
    toast(err.message, 'error');
  }
};

// ============ LANCEMENT ============
playIntroThenBoot();
