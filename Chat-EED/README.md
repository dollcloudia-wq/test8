# Chat EED

Application de messagerie instantanée en temps réel pour l'**Eglise Evangélique Dimensionnelle**.

Frontend (HTML/CSS/JS vanilla) + Backend (Node.js/Express) + PostgreSQL + Socket.IO temps réel.
Aucune donnée simulée : toutes les fonctionnalités visibles s'appuient sur une vraie base de données et une vraie API.

---

## 1. Présentation

Chat EED permet à des membres de rechercher n'importe quel utilisateur par son `@nomdutilisateur`,
d'échanger en temps réel (texte, images, vidéos, fichiers, messages vocaux), de créer des groupes,
de bloquer des utilisateurs et de gérer leurs paramètres de confidentialité — sans appels vocaux.

## 2. Prérequis

- Node.js ≥ 18
- PostgreSQL ≥ 13
- (Optionnel) un compte Google Cloud pour l'authentification Google OAuth
- (Optionnel) un serveur SMTP pour l'envoi d'emails de réinitialisation de mot de passe

## 3. Installation

```bash
npm install
cp .env.example .env
```

## 4. Dépendances principales

express, express-session, connect-pg-simple, pg, bcrypt, socket.io, multer,
google-auth-library, express-rate-limit, helmet, cors, nodemailer, dotenv.

## 5. Configuration `.env`

Ouvrez `.env` et renseignez au minimum :

```env
DATABASE_URL=postgres://user:password@localhost:5432/chat_eed
SESSION_SECRET=une_longue_chaine_aleatoire
PORT=3000
```

Ne jamais committer le fichier `.env` réel (déjà exclu par `.gitignore`).

## 6. Configuration PostgreSQL

Créez la base de données :

```bash
createdb chat_eed
```

## 7. Migrations

Exécute le schéma complet (tables `users`, `profiles`, `conversations`, `messages`, `groups`, etc.) :

```bash
npm run migrate
```

Le script lit tous les fichiers `.sql` de `database/migrations/` dans l'ordre alphabétique.

## 8. Seeds (données de démonstration)

```bash
npm run seed
```

Crée 3 comptes de démonstration (`@jean`, `@marie`, `@david`, mot de passe `Demo1234!`),
marqués `is_dev_seed = TRUE` en base — facilement identifiables et supprimables :

```sql
DELETE FROM users WHERE is_dev_seed = TRUE;
```

L'application ne dépend jamais de ces comptes pour fonctionner.

## 9. Google OAuth

1. Créez un projet sur [Google Cloud Console](https://console.cloud.google.com/apis/credentials).
2. Créez un identifiant OAuth 2.0 (type "Application Web").
3. Ajoutez votre domaine dans les origines JavaScript autorisées.
4. Copiez `GOOGLE_CLIENT_ID` et `GOOGLE_CLIENT_SECRET` dans `.env`.
5. Côté frontend, intégrez le script Google Identity Services (`accounts.google.com/gsi/client`)
   pour obtenir un `idToken`, puis envoyez-le à `POST /api/auth/google` (déjà implémenté côté backend
   dans `backend/routes/auth.js`, qui vérifie le token auprès de Google — jamais de simulation).

Tant que ces variables ne sont pas configurées, le bouton "Continuer avec Google" affiche un message
clair plutôt que de simuler une connexion.

## 10. Lancement — développement

```bash
npm run dev
```

Le serveur sert à la fois l'API (`/api/*`), le WebSocket, et les fichiers statiques
(`index.html`, `style.css`, `main.js` à la racine) sur `http://localhost:3000`.

## 11. Lancement — backend seul (production)

```bash
npm start
```

## 12. WebSocket

Socket.IO est monté sur le même serveur HTTP. L'authentification WebSocket réutilise la session
Express (cookie de session) — un utilisateur non connecté ne peut pas ouvrir de connexion WebSocket.
Chaque utilisateur rejoint automatiquement une "room" par conversation dont il est membre.

## 13. Stockage des fichiers

Les fichiers uploadés (images, vidéos, documents, messages vocaux) sont stockés dans `uploads/`
(configurable via `UPLOAD_DIR`), avec :
- nommage aléatoire sécurisé (jamais le nom original du client) ;
- validation de type MIME et d'extension ;
- limite de taille (`MAX_FILE_SIZE_MB`, 25 Mo par défaut) ;
- contrôle d'accès au téléchargement (seuls les membres de la conversation concernée
  peuvent télécharger un fichier, voir `GET /api/upload/:attachmentId`).

En production, envisagez un stockage objet externe (S3, GCS, etc.) plutôt que le disque local.

## 14. Développement

Structure du projet :

```
Chat-EED/
├── index.html / style.css / main.js   (racine, comme requis)
├── reset-password.html
├── assets/                            (logo, icônes, sons)
├── backend/
│   ├── server.js                      (point d'entrée)
│   ├── config/db.js                   (pool PostgreSQL)
│   ├── middleware/auth.js
│   ├── routes/                        (auth, users, conversations, messages, upload, notifications)
│   ├── services/mailer.js
│   └── websocket/index.js
├── database/
│   ├── migrations/001_init.sql
│   ├── migrate.js
│   └── seeds/seed.js
└── uploads/
```

## 15. Production

- Définir `NODE_ENV=production`.
- Activer `cookie.secure = true` (déjà conditionné sur `NODE_ENV` dans `backend/server.js`) — nécessite HTTPS.
- Configurer une politique CSP adaptée dans `helmet()` (désactivée par défaut ici pour le développement).
- Utiliser un reverse proxy (nginx) devant Node.js pour le TLS et la mise en cache des assets statiques.
- Mettre le WebSocket derrière le même reverse proxy avec le support des upgrades HTTP (`Upgrade: websocket`).
- Externaliser le stockage des fichiers uploadés.

## 16. Sécurité

- Mots de passe hashés avec **bcrypt** (jamais en clair).
- Sessions stockées côté serveur en PostgreSQL (`connect-pg-simple`), cookies `httpOnly`.
- Toutes les routes privées protégées par le middleware `requireAuth`.
- Permissions vérifiées côté backend (appartenance à une conversation, statut administrateur de groupe,
  blocage entre utilisateurs) — jamais uniquement côté frontend.
- Validation des entrées (email, username, longueur de mot de passe) côté frontend **et** backend.
- Rate limiting global sur `/api/*` (`express-rate-limit`).
- En-têtes de sécurité via `helmet`.
- Uploads validés par type MIME, extension et taille ; noms de fichiers générés aléatoirement.
- Secrets exclusivement dans `.env` (jamais dans `index.html`, `main.js`, `style.css` ou Git).

## 17. Déploiement

1. Provisionner une base PostgreSQL managée (ou auto-hébergée).
2. Définir toutes les variables de `.env.example` sur la plateforme cible (Render, Railway, VPS, etc.).
3. Exécuter `npm run migrate` (puis `npm run seed` uniquement en environnement de démonstration).
4. Démarrer avec `npm start` derrière un reverse proxy TLS.
5. Vérifier que le WebSocket passe bien à travers le proxy/CDN utilisé.

---

## Vérification / procédure de test manuelle

Avant de considérer une évolution comme terminée, vérifier manuellement (ou via un outil comme
Postman/Playwright) :

- [ ] Inscription (email + username uniques, mot de passe hashé)
- [ ] Connexion / déconnexion
- [ ] Session persistante après rechargement de page
- [ ] Google OAuth (une fois `GOOGLE_CLIENT_ID` configuré)
- [ ] Recherche par `@username`
- [ ] Création de conversation directe (y compris avec un inconnu)
- [ ] Envoi / réception en temps réel (deux navigateurs/onglets différents)
- [ ] Historique + pagination
- [ ] Statuts envoyé / reçu / lu
- [ ] Indicateur de frappe
- [ ] Statut en ligne / dernière connexion
- [ ] Envoi de fichiers (image, vidéo, document)
- [ ] Message vocal (enregistrement, annulation, lecture)
- [ ] Création de groupe, ajout/retrait de membres, promotion admin
- [ ] Notifications (interne + navigateur)
- [ ] Blocage / déblocage (vérifier qu'un utilisateur bloqué ne peut plus écrire)
- [ ] Responsive (mobile / tablette / desktop)

## État actuel de l'implémentation

Ce dépôt contient une base fonctionnelle réelle (pas une maquette) couvrant l'essentiel du cahier
des charges : auth complète, recherche par username, conversations directes et de groupe, messagerie
temps réel via WebSocket, statuts de lecture, indicateur de frappe, présence en ligne, upload de
fichiers et messages vocaux, blocage, paramètres, et une UI responsive avec l'identité visuelle
Chat EED (or/orange/noir) et l'animation d'introduction.

Points nécessitant une configuration externe avant d'être pleinement opérationnels (documentés
ci-dessus, jamais simulés) : Google OAuth (clés Google Cloud requises) et l'envoi d'emails de
réinitialisation de mot de passe (SMTP requis — en son absence, le lien est loggé côté serveur en
développement). Le logo actuel dans `assets/logo.png` est un **placeholder** à remplacer par le
logo officiel fourni par l'église.
