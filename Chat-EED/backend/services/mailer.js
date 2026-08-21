const nodemailer = require('nodemailer');

function getTransport() {
  if (!process.env.SMTP_HOST) return null;
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: Number(process.env.SMTP_PORT) === 465,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
}

async function sendPasswordReset(toEmail, resetLink) {
  const transport = getTransport();
  if (!transport) {
    console.warn('[Chat EED] SMTP non configuré — lien de réinitialisation (dev uniquement):', resetLink);
    return;
  }
  await transport.sendMail({
    from: process.env.SMTP_FROM || 'no-reply@chat-eed.local',
    to: toEmail,
    subject: 'Chat EED — Réinitialisation de votre mot de passe',
    html: `<p>Vous avez demandé la réinitialisation de votre mot de passe Chat EED.</p>
           <p><a href="${resetLink}">Cliquez ici pour choisir un nouveau mot de passe</a> (valable 1 heure).</p>
           <p>Si vous n'êtes pas à l'origine de cette demande, ignorez cet email.</p>`,
  });
}

module.exports = { sendPasswordReset };
