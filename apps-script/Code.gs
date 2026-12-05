/**
 * SEF — Secure Exchange of Files (ACRI) · Google edition
 * ------------------------------------------------------
 * Everything runs on Google:
 *   • this Apps Script web app is the server (one /exec endpoint),
 *   • the Google Sheet it is attached to is the database (one tab per table),
 *   • Google Drive holds the encrypted file chunks and the identity-check photos,
 *   • emails go out through Zoho CPaaS from @journals.acriindia.org.
 *
 * Files and messages are encrypted in the sender's browser (AES-256-GCM). Drive and this
 * script only ever see ciphertext; the decryption key travels in the link's #fragment.
 *
 * SET-UP (once): see README.md — in short
 *   1. Paste this file into the Sheet's Extensions → Apps Script (replace everything).
 *   2. Project Settings → Script properties:
 *        PEPPER      a long random string (given to you)
 *        MAIL_TOKEN  "Zoho-enczapikey <your CPaaS send-mail token>"
 *        DIGEST_TO   (optional) admin emails for the daily summary, comma separated
 *        ADMIN_EMAIL your email — becomes the first administrator when you run setup()
 *   3. Run setup() once and allow the permissions.
 *   4. Deploy → Manage deployments → Edit → Version: New version → Deploy
 *      (or New deployment → Web app, Execute as: Me, Who has access: Anyone).
 */

/* =============================================================== settings */

const CFG = {
  APP_NAME: 'ACRI Secure Exchange of Files',
  ORG_NAME: 'Ahmedabad Centre for Research and Innovation (ACRI)',
  APP_URL: 'https://sef.acriindia.org.in',
  SUPPORT_EMAIL: 'sef@journals.acriindia.org',
  MAIL_FROM: 'sef@journals.acriindia.org',
  MAIL_FROM_NAME: 'ACRI Secure Exchange',
  MAIL_API_URL: 'https://cpaas.zoho.in/v1.1/email', // Zoho CPaaS (formerly ZeptoMail), India
  CHUNK: 4 * 1024 * 1024, // must match js/crypto.js
  TAG: 16,
  MAX_FILE_MB: 300,
  MAX_MESSAGE_MB: 1000,
  MAX_RECIPIENTS: 50,
  TOKEN_MINUTES: 15,
  SESSION_HOURS: 8,
  SECRET_VERIFY_MINUTES: 15,
  KEEP_CHECKS_DAYS: 30, // identity photos/locations kept this long after a message ends
};

const SCHEMA = {
  users: ['email', 'name', 'role', 'active', 'created_at'],
  sessions: ['id_hash', 'email', 'created_at', 'expires_at'],
  tokens: ['id', 'email', 'code_hash', 'link_hash', 'claim_hash', 'return_to', 'state', 'attempts', 'created_at', 'expires_at'],
  messages: ['id', 'sender_email', 'subject', 'body_ref', 'pass_salt', 'wrapped_key', 'allow_download', 'max_downloads', 'status',
    'created_at', 'sent_at', 'expires_at', 'classification', 'require_verify', 'view_seconds', 'folder_id'],
  recipients: ['k', 'message_id', 'email', 'name', 'first_opened_at', 'link_hash'],
  files: ['id', 'message_id', 'name_enc', 'type_enc', 'size', 'enc_size', 'chunks', 'iv_base', 'status', 'downloads', 'created_at'],
  parts: ['k', 'file_id', 'n', 'drive_id'],
  access: ['k', 'n'],
  verifications: ['id', 'message_id', 'email', 'session_hash', 'at', 'lat', 'lon', 'accuracy', 'photo_id', 'photo_bytes', 'brightness', 'contrast', 'face'],
  audit: ['time', 'at', 'actor', 'action', 'message_id', 'file_id', 'detail'],
};
const TAB = {
  users: 'Users', sessions: 'Sessions', tokens: 'Tokens', messages: 'Messages', recipients: 'Recipients', files: 'Files',
  parts: 'Parts', access: 'Access', verifications: 'Identity checks', audit: 'Audit',
};
const NUMERIC = ['active', 'created_at', 'expires_at', 'attempts', 'allow_download', 'max_downloads', 'sent_at', 'require_verify',
  'view_seconds', 'first_opened_at', 'size', 'enc_size', 'chunks', 'downloads', 'n', 'at', 'lat', 'lon', 'accuracy', 'photo_bytes',
  'brightness', 'contrast', 'face'];

/* ================================================================ entry */

function doPost(e) {
  let req;
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (x) {
    return out_({ status: 400, error: 'Bad request.' });
  }
  try {
    return out_(route_(req));
  } catch (err) {
    console.error(err && err.stack || err);
    return out_({ status: 500, error: 'Something went wrong on our side. Please try again.' });
  }
}

function doGet() {
  return out_({ status: 200, service: 'SEF', ok: true });
}

function out_(obj) {
  if (obj.status === undefined) obj.status = 200;
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

const ok_ = (o) => Object.assign({ status: 200 }, o || {});
const err_ = (msg, status) => ({ status: status || 400, error: msg });

/* ============================================================== helpers */

function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k); }
function now_() { return Date.now(); }

function pad64_(s) { s = String(s); while (s.length % 4) s += '='; return s; }
function b64u_(bytes) { return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, ''); }
function dec64_(s) {
  s = String(s || '');
  return /[-_]/.test(s) ? Utilities.base64DecodeWebSafe(pad64_(s)) : Utilities.base64Decode(pad64_(s));
}
function randBytes_(n) {
  let out = [];
  while (out.length < n) {
    out = out.concat(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Utilities.getUuid() + Math.random() + now_()));
  }
  return out.slice(0, n);
}
function rid_(n) { return b64u_(randBytes_(n || 16)); }

function hmac_(s) {
  const p = prop_('PEPPER');
  if (!p || p.length < 32) throw new Error('Script property PEPPER is missing or shorter than 32 characters.');
  return b64u_(Utilities.computeHmacSha256Signature(String(s), p));
}

function safeEqual_(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

function normEmail_(e) {
  e = String(e || '').trim().toLowerCase();
  if (e.length > 254 || !/^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/.test(e)) return null;
  return e;
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function makeCode_() {
  const out = [];
  while (out.length < 8) {
    for (const sb of randBytes_(32)) {
      const x = sb & 0xff;
      if (x < 256 - (256 % CODE_ALPHABET.length) && out.length < 8) out.push(CODE_ALPHABET[x % CODE_ALPHABET.length]);
    }
  }
  return out.slice(0, 4).join('') + '-' + out.slice(4).join('');
}
function normCode_(c) {
  const s = String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return s.length === 8 ? s.slice(0, 4) + '-' + s.slice(4) : null;
}

function esc_(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function istTime_(ms) { return Utilities.formatDate(new Date(ms), 'Asia/Kolkata', 'HH:mm:ss') + ' IST'; }
function istDate_(ms) { return Utilities.formatDate(new Date(ms), 'Asia/Kolkata', 'EEEE, d MMMM yyyy'); }
function istStamp_(ms) { return Utilities.formatDate(new Date(ms), 'Asia/Kolkata', 'dd MMM yyyy HH:mm:ss'); }

function safeReturn_(r) {
  r = String(r || '');
  if (/^\/message\/[A-Za-z0-9_-]{16,40}$/.test(r) || r === '/app') return r;
  return '/app';
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try { return fn(); } finally { lock.releaseLock(); }
}

// Approximate rate limits (CacheService). Returns true when over the limit.
function limited_(key, max, windowSec) {
  const c = CacheService.getScriptCache();
  const k = 'rl:' + key;
  const n = Number(c.get(k) || 0) + 1;
  c.put(k, String(n), windowSec);
  return n > max;
}

/* =============================================================== tables */

const sheetCache_ = {};
function ss_() { return SpreadsheetApp.getActive(); }
function sh_(t) {
  if (sheetCache_[t]) return sheetCache_[t];
  let s = ss_().getSheetByName(TAB[t]);
  if (!s) {
    s = ss_().insertSheet(TAB[t]);
    s.getRange(1, 1, 1000, SCHEMA[t].length).setNumberFormat('@'); // store everything as plain text
    s.getRange(1, 1, 1, SCHEMA[t].length).setValues([SCHEMA[t]]);
    s.setFrozenRows(1);
  }
  sheetCache_[t] = s;
  return s;
}
function toObj_(t, vals, row) {
  const o = { _row: row };
  SCHEMA[t].forEach((c, i) => {
    let v = vals[i];
    if (NUMERIC.indexOf(c) >= 0) v = v === '' || v === null || v === undefined ? null : Number(v);
    else v = v === '' || v === null || v === undefined ? null : String(v);
    o[c] = v;
  });
  return o;
}
function rowVals_(t, obj) {
  return SCHEMA[t].map((c) => (obj[c] === null || obj[c] === undefined ? '' : String(obj[c])));
}
function insert_(t, obj) {
  sh_(t).appendRow(rowVals_(t, obj));
}
function findRows_(t, col, val) {
  const s = sh_(t);
  const last = s.getLastRow();
  if (last < 2) return [];
  const ci = SCHEMA[t].indexOf(col) + 1;
  return s.getRange(2, ci, last - 1, 1).createTextFinder(String(val)).matchEntireCell(true).matchCase(true).findAll().map((r) => r.getRow());
}
function readRow_(t, row) {
  return toObj_(t, sh_(t).getRange(row, 1, 1, SCHEMA[t].length).getValues()[0], row);
}
function findOne_(t, col, val) {
  const rows = findRows_(t, col, val);
  return rows.length ? readRow_(t, rows[0]) : null;
}
function all_(t) {
  const s = sh_(t);
  const last = s.getLastRow();
  if (last < 2) return [];
  return s.getRange(2, 1, last - 1, SCHEMA[t].length).getValues().map((v, i) => toObj_(t, v, i + 2));
}
function findAll_(t, col, val) {
  const rows = findRows_(t, col, val);
  if (rows.length <= 3) return rows.map((r) => readRow_(t, r));
  const want = String(val);
  return all_(t).filter((o) => String(o[col]) === want);
}
function update_(t, obj, patch) {
  Object.keys(patch).forEach((k) => (obj[k] = patch[k]));
  sh_(t).getRange(obj._row, 1, 1, SCHEMA[t].length).setValues([rowVals_(t, obj)]);
  return obj;
}
function deleteRows_(t, rows) {
  const s = sh_(t);
  rows.slice().sort((a, b) => b - a).forEach((r) => s.deleteRow(r));
}

/* ================================================================ audit */

function audit_(actor, action, messageId, fileId, detail) {
  try {
    const at = now_();
    insert_('audit', { time: istStamp_(at), at, actor: clean_(actor), action, message_id: messageId || '', file_id: fileId || '', detail: clean_(String(detail || '').slice(0, 500)) });
  } catch (e) {
    console.error('audit failed', e);
  }
}
function clean_(v) {
  const s = String(v == null ? '' : v);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

/* ================================================================ email */

function sendMail_(to, subject, html) {
  const token = prop_('MAIL_TOKEN');
  if (!token) throw new Error('Script property MAIL_TOKEN is missing.');
  const payload = {
    from: { address: CFG.MAIL_FROM, name: CFG.MAIL_FROM_NAME },
    to: [{ email_address: { address: to } }],
    reply_to: [{ address: CFG.SUPPORT_EMAIL }],
    subject,
    htmlbody: html,
    track_clicks: false, // click tracking would rewrite links and lose the #key
    track_opens: false,
  };
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = UrlFetchApp.fetch(CFG.MAIL_API_URL, {
        method: 'post',
        contentType: 'application/json',
        headers: { Authorization: token.indexOf('Zoho-') === 0 ? token : 'Zoho-enczapikey ' + token, Accept: 'application/json' },
        payload: JSON.stringify(payload),
        muteHttpExceptions: true,
      });
      const code = r.getResponseCode();
      if (code >= 200 && code < 300) return true;
      last = new Error('mail ' + code + ' ' + String(r.getContentText()).slice(0, 300));
      if (code < 500 && code !== 429) break;
    } catch (e) {
      last = e;
    }
    Utilities.sleep(400 * (attempt + 1) * (attempt + 1));
  }
  throw last;
}

const env = CFG;
const esc = esc_;
const istTime = istTime_;
const istDate = istDate_;
// Email look: plain institutional letter — ink on paper, one red rule, monospace references.
const MAIL_FONT = "Georgia,'Times New Roman',serif";
const MAIL_SANS = "-apple-system,'Segoe UI',Helvetica,Arial,sans-serif";
const MAIL_MONO = "Consolas,'Courier New',monospace";

function mailShell(env, inner) {
  const app = esc(env.APP_NAME);
  const url = esc(env.APP_URL);
  const support = esc(env.SUPPORT_EMAIL);
  const helpHref = `mailto:${support}?subject=${encodeURIComponent('Please help me with ' + env.APP_URL)}&body=${encodeURIComponent(
    'Please describe the issues you are having in as much detail as you can. Thank you.'
  )}`;
  return `<!doctype html><html><body style="margin:0;padding:0;background:#efede6;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#efede6;padding:28px 0;">
<tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#fbfaf6;border:1px solid #d9d5c9;font-family:${MAIL_SANS};color:#17181c;">
<tr><td style="padding:22px 32px 14px;border-bottom:3px solid #9e2a2b;">
<div style="font-family:${MAIL_MONO};font-size:11px;letter-spacing:2px;color:#6b6a63;">ACRI · SEF</div>
<div style="font-family:${MAIL_FONT};font-size:21px;color:#17181c;margin-top:2px;">Secure Exchange of Files</div>
</td></tr>
<tr><td style="padding:26px 32px 8px;">${inner}
<p style="font-size:13px;color:#6b6a63;margin:28px 0 0;line-height:1.5;">If you need assistance accessing or using this system, please contact support at
<a href="${helpHref}" style="color:#17181c;">${support}</a>.</p>
</td></tr>
<tr><td style="padding:16px 32px 22px;font-size:12px;color:#6b6a63;">
<div style="border-top:1px solid #d9d5c9;padding-top:12px;">
<a href="${url}" style="color:#17181c;text-decoration:none;font-weight:600;">${app} — Secure File Transfer System</a><br>
<span style="font-family:${MAIL_MONO};">${url}</span></div>
</td></tr>
</table></td></tr></table></body></html>`;
}

function button(href, label) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:20px 0;"><tr><td style="background:#17181c;">
<a href="${esc(href)}" style="display:inline-block;padding:13px 24px;color:#fbfaf6;text-decoration:none;font-weight:600;font-size:15px;letter-spacing:.2px;">${esc(label)} &rarr;</a>
</td></tr></table>`;
}

function mailRow(k, v) {
  return `<tr><td style="padding:9px 0;width:160px;font-family:${MAIL_MONO};font-size:11px;letter-spacing:1px;text-transform:uppercase;color:#6b6a63;border-bottom:1px solid #e4e0d5;vertical-align:top;">${k}</td>
<td style="padding:9px 0;font-size:14px;border-bottom:1px solid #e4e0d5;overflow-wrap:anywhere;word-break:normal;">${v}</td></tr>`;
}

function validateEmailHtml(env, { code, link, expiresAt }) {
  return mailShell(env, `
<h1 style="font-family:${MAIL_FONT};font-weight:normal;font-size:24px;margin:0 0 12px;">Validate Email</h1>
<p style="font-size:15px;line-height:1.6;margin:0;">You are trying to access: <strong>${esc(env.APP_URL)}</strong>. In order to verify your email please either enter the Secure Token below, or click on the Validate Email button/link.</p>
<p style="font-family:${MAIL_MONO};font-size:11px;letter-spacing:1px;text-transform:uppercase;color:#6b6a63;margin:24px 0 6px;">Secure Token</p>
<div style="font-family:${MAIL_MONO};font-size:30px;letter-spacing:6px;font-weight:700;border:1px solid #17181c;padding:12px 20px;display:inline-block;background:#ffffff;">${esc(code)}</div>
${button(link, 'Validate Email')}
<p style="font-size:14px;margin:0;">Secure Token Expires at: <strong>${esc(istTime(expiresAt))}</strong></p>
<p style="font-size:12px;color:#6b6a63;margin-top:18px;line-height:1.5;">If this wasn't you, ignore this email — nothing can be accessed without this token. Never share it.</p>`);
}

function messageEmailHtml(env, { name, sender, senderName, id, expiresAt, link, hasPassphrase, secret, requireVerify }) {
  const plainLink = esc(env.APP_URL + '/message/' + id);
  const stamp = secret
    ? `<div style="display:inline-block;border:2px solid #9e2a2b;color:#9e2a2b;font-family:${MAIL_MONO};font-size:12px;letter-spacing:3px;padding:4px 10px;margin-bottom:14px;">CONFIDENTIAL</div>`
    : '';
  return mailShell(env, `${stamp}
<h1 style="font-family:${MAIL_FONT};font-weight:normal;font-size:24px;margin:0 0 12px;">Secure Private Message</h1>
<p style="font-size:15px;line-height:1.6;margin:0 0 6px;">${name ? 'Dear ' + esc(name) + ',' : 'Hello,'}</p>
<p style="font-size:15px;line-height:1.6;margin:0;">You have received a Secure Private Message. In order to access this message you will need to click on the Message URL or the Access Secure Private Message button below.</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;margin:18px 0 4px;border-collapse:collapse;">
${mailRow('Sender', esc(senderName ? senderName + ' <' + sender + '>' : sender))}
${mailRow('Message ID', `<span style="font-family:${MAIL_MONO};">${esc(id)}</span>`)}
${mailRow('Message Expires', esc(istDate(expiresAt)))}
${mailRow('Message URL', `<a href="${esc(link)}" style="color:#17181c;">${plainLink}</a>`)}
${mailRow('Access Permission', 'Only specified recipients can access this Secure Private Message.')}
${secret ? mailRow('Classification', 'Confidential photos — view only, limited views, timed viewing.') : ''}
${requireVerify ? mailRow('Identity check', 'You will be asked to share your location and take a live photo before opening.') : ''}
${hasPassphrase ? mailRow('Passphrase', 'Required. The sender will share it with you separately.') : ''}
</table>
${button(link, 'Access Secure Private Message')}
<p style="font-size:12px;color:#6b6a63;line-height:1.5;">This link is personal to you. Do not forward it: it carries the decryption key, and every access is logged.</p>`);
}

function openedEmailHtml(env, { id, subject, who, when }) {
  return mailShell(env, `
<h1 style="font-family:${MAIL_FONT};font-weight:normal;font-size:24px;margin:0 0 12px;">Your message was opened</h1>
<p style="font-size:15px;line-height:1.6;"><strong>${esc(who)}</strong> opened <strong>“${esc(subject)}”</strong> (<span style="font-family:${MAIL_MONO};">${esc(id)}</span>) at ${esc(istTime(when))}, ${esc(istDate(when))}.</p>
${button(env.APP_URL + '/app.html#sent', 'See the access record')}`);
}


/* ============================================================= sessions */

function getSession_(sid) {
  if (!sid || !/^[A-Za-z0-9_-]{30,64}$/.test(sid)) return null;
  const idHash = hmac_('sess:' + sid);
  const cache = CacheService.getScriptCache();
  let s = null;
  const cached = cache.get('S:' + idHash);
  if (cached) s = JSON.parse(cached);
  else {
    const row = findOne_('sessions', 'id_hash', idHash);
    if (row) {
      s = { email: row.email, expires_at: row.expires_at };
      cache.put('S:' + idHash, JSON.stringify(s), 600);
    }
  }
  if (!s || s.expires_at < now_()) return null;
  const u = findOne_('users', 'email', s.email);
  return { email: s.email, idHash, user: u && u.active ? u : null };
}

function newSession_(email) {
  const sid = rid_(32);
  const idHash = hmac_('sess:' + sid);
  const t = now_();
  insert_('sessions', { id_hash: idHash, email, created_at: t, expires_at: t + CFG.SESSION_HOURS * 3600e3 });
  return sid;
}

/* ================================================================ router */

function route_(req) {
  const method = String(req.method || 'GET').toUpperCase();
  const full = String(req.path || '');
  const qi = full.indexOf('?');
  const p = qi >= 0 ? full.slice(0, qi) : full;
  const q = {};
  if (qi >= 0) full.slice(qi + 1).split('&').forEach((kv) => { const i = kv.indexOf('='); if (i > 0) q[decodeURIComponent(kv.slice(0, i))] = decodeURIComponent(kv.slice(i + 1)); });
  const b = req.json || {};
  let m;

  if (p === '/api/config' && method === 'GET') {
    return ok_({
      appName: CFG.APP_NAME, orgName: CFG.ORG_NAME, supportEmail: CFG.SUPPORT_EMAIL, turnstileSiteKey: '',
      maxFileBytes: CFG.MAX_FILE_MB * 1048576, maxMessageBytes: CFG.MAX_MESSAGE_MB * 1048576, maxRecipients: CFG.MAX_RECIPIENTS, chunk: CFG.CHUNK,
    });
  }
  if (p === '/api/auth/request' && method === 'POST') return authRequest_(b);
  if (p === '/api/auth/verify' && method === 'POST') return authVerify_(b);
  if (p === '/api/auth/claim' && method === 'POST') return authClaim_(b);
  if (p === '/api/auth/link' && method === 'POST') return authLink_(b);
  if ((m = p.match(/^\/api\/messages\/([A-Za-z0-9_-]{16,40})\/hint$/)) && method === 'GET') return recipientHint_(m[1], q.r);

  const s = getSession_(req.sid);
  if (p === '/api/me' && method === 'GET') {
    if (!s) return ok_({ loggedIn: false, sid: '' });
    return ok_({ loggedIn: true, email: s.email, sender: !!s.user, role: s.user ? s.user.role : null, name: s.user ? s.user.name : '' });
  }
  if (p === '/api/auth/logout' && method === 'POST') {
    if (s) withLock_(() => { const r = findOne_('sessions', 'id_hash', s.idHash); if (r) update_('sessions', r, { expires_at: 0 }); });
    if (s) CacheService.getScriptCache().remove('S:' + s.idHash);
    return ok_({ sid: '' });
  }
  if (!s) return err_('Please verify your email to continue.', 401);

  if (p === '/api/messages' && method === 'POST') return createMessage_(s, b);
  if (p === '/api/messages' && method === 'GET') return listMessages_(s, q.box);
  if ((m = p.match(/^\/api\/messages\/([A-Za-z0-9_-]{16,40})$/)) && method === 'GET') return getMessage_(s, m[1]);
  if ((m = p.match(/^\/api\/messages\/([A-Za-z0-9_-]{16,40})\/files$/)) && method === 'POST') return createFile_(s, m[1], b);
  if ((m = p.match(/^\/api\/messages\/([A-Za-z0-9_-]{16,40})\/files\/([A-Za-z0-9_-]{16,40})\/parts\/(\d{1,5})$/)) && method === 'PUT')
    return uploadPart_(s, m[1], m[2], Number(m[3]), req.bin);
  if ((m = p.match(/^\/api\/messages\/([A-Za-z0-9_-]{16,40})\/files\/([A-Za-z0-9_-]{16,40})\/complete$/)) && method === 'POST') return completeFile_(s, m[1], m[2]);
  if ((m = p.match(/^\/api\/messages\/([A-Za-z0-9_-]{16,40})\/send$/)) && method === 'POST') return sendMessage_(s, m[1], b);
  if ((m = p.match(/^\/api\/messages\/([A-Za-z0-9_-]{16,40})\/revoke$/)) && method === 'POST') return revokeMessage_(s, m[1]);
  if ((m = p.match(/^\/api\/messages\/([A-Za-z0-9_-]{16,40})\/activity$/)) && method === 'GET') return messageActivity_(s, m[1]);
  if ((m = p.match(/^\/api\/messages\/([A-Za-z0-9_-]{16,40})\/verify$/)) && method === 'POST') return verifyIdentity_(s, m[1], b);
  if ((m = p.match(/^\/api\/messages\/([A-Za-z0-9_-]{16,40})\/verifications$/)) && method === 'GET') return listVerifications_(s, m[1]);
  if ((m = p.match(/^\/api\/verifications\/([A-Za-z0-9_-]{16,40})\/photo$/)) && method === 'GET') return verificationPhoto_(s, m[1]);
  if ((m = p.match(/^\/api\/files\/([A-Za-z0-9_-]{16,40})$/)) && method === 'GET') return downloadChunk_(s, m[1], q);

  if (p.indexOf('/api/admin/') === 0) {
    if (!s.user || s.user.role !== 'admin') return err_('Admins only.', 403);
    if (p === '/api/admin/users' && method === 'GET') {
      return ok_({ users: all_('users').map(strip_).sort((a, b2) => b2.created_at - a.created_at) });
    }
    if (p === '/api/admin/users' && method === 'POST') {
      const email = normEmail_(b.email);
      if (!email) return err_('Enter a valid email address.');
      const role = b.role === 'admin' ? 'admin' : 'sender';
      const active = b.active === false ? 0 : 1;
      if (email === s.email && (role !== 'admin' || !active)) return err_('You cannot remove your own admin access.');
      withLock_(() => {
        const u = findOne_('users', 'email', email);
        if (u) update_('users', u, { name: String(b.name || '').slice(0, 120), role, active });
        else insert_('users', { email, name: String(b.name || '').slice(0, 120), role, active, created_at: now_() });
      });
      audit_(s.email, 'admin.user', null, null, email + ' role=' + role + ' active=' + active);
      return ok_({ ok: true });
    }
    if (p === '/api/admin/audit' && method === 'GET') return ok_({ events: recentAudit_(300) });
  }
  return err_('Not found.', 404);
}

function strip_(o) { const c = Object.assign({}, o); delete c._row; return c; }

/* ================================================================= auth */

function authRequest_(b) {
  const email = normEmail_(b.email);
  if (!email) return err_('Please enter a valid email address.');
  const claim = String(b.claim || '');
  if (!/^[A-Za-z0-9_-]{30,64}$/.test(claim)) return err_('Bad request.');
  const purpose = b.purpose === 'sender' ? 'sender' : 'recipient';
  const returnTo = safeReturn_(b.returnTo);
  if (limited_('ar:em:' + email, 5, 900) || limited_('ar:all', 600, 3600)) return err_('Too many token requests. Please wait 15 minutes and try again.', 429);

  let eligible = false;
  const t = now_();
  if (purpose === 'sender') {
    const u = findOne_('users', 'email', email);
    eligible = !!(u && u.active);
  } else {
    const mid = (returnTo.match(/^\/message\/(.+)$/) || [])[1];
    if (mid) {
      const msg = findOne_('messages', 'id', mid);
      if (msg && msg.status === 'sent' && msg.expires_at > t) {
        eligible = msg.sender_email === email || !!findOne_('recipients', 'k', mid + '|' + email);
      }
    }
  }
  const tokenId = rid_(18);
  const expiresAt = t + CFG.TOKEN_MINUTES * 60e3;
  if (eligible) {
    const code = makeCode_();
    const linkSecret = rid_(32);
    insert_('tokens', {
      id: tokenId, email, code_hash: hmac_('code:' + tokenId + ':' + code), link_hash: hmac_('link:' + linkSecret),
      claim_hash: hmac_('claim:' + claim), return_to: returnTo, state: 'pending', attempts: 0, created_at: t, expires_at: expiresAt,
    });
    const link = CFG.APP_URL + '/validate.html?t=' + linkSecret;
    try {
      sendMail_(email, 'Validate Email — ' + CFG.APP_NAME, validateEmailHtml(env, { code, link, expiresAt }));
      audit_(email, 'token.sent', null, null, purpose);
    } catch (e) {
      audit_(email, 'token.mail_failed', null, null, String(e && e.message));
    }
  } else {
    audit_(email, 'token.denied', null, null, purpose + ' ' + returnTo);
  }
  return ok_({ ok: true, tokenId, expiresAt });
}

function authVerify_(b) {
  const tokenId = String(b.tokenId || '');
  const code = normCode_(b.code);
  if (!/^[A-Za-z0-9_-]{20,40}$/.test(tokenId) || !code) return err_('Please enter the 8-character Secure Token from the email.');
  if (limited_('av:' + tokenId, 8, 3600)) return err_('Too many attempts. Please request a new Secure Token.', 429);
  return withLock_(() => {
    const t = findOne_('tokens', 'id', tokenId);
    if (!t || t.expires_at < now_() || t.state === 'done' || t.attempts >= 5) return err_('This Secure Token is invalid or has expired. Please request a new one.');
    update_('tokens', t, { attempts: t.attempts + 1 });
    if (!safeEqual_(hmac_('code:' + tokenId + ':' + code), t.code_hash)) {
      audit_(t.email, 'token.wrong', null, null, 'attempt ' + t.attempts);
      const left = 5 - t.attempts;
      return err_(left > 0 ? 'That Secure Token is not correct. ' + left + ' attempt' + (left === 1 ? '' : 's') + ' left.' : 'Too many wrong attempts. Please request a new Secure Token.');
    }
    update_('tokens', t, { state: 'done' });
    const sid = newSession_(t.email);
    audit_(t.email, 'login.code');
    return ok_({ ok: true, returnTo: t.return_to, sid });
  });
}

// The original tab polls this; it succeeds once the Validate Email link has been confirmed.
function authClaim_(b) {
  const tokenId = String(b.tokenId || '');
  const claim = String(b.claim || '');
  if (!/^[A-Za-z0-9_-]{20,40}$/.test(tokenId) || !/^[A-Za-z0-9_-]{30,64}$/.test(claim)) return err_('Bad request.');
  const peek = findOne_('tokens', 'id', tokenId);
  if (!peek) return ok_({ pending: true });
  if (peek.expires_at < now_()) return ok_({ expired: true });
  if (peek.state !== 'linked') return ok_({ pending: true });
  return withLock_(() => {
    const t = findOne_('tokens', 'id', tokenId);
    if (!t || t.state !== 'linked' || !safeEqual_(hmac_('claim:' + claim), t.claim_hash)) return ok_({ pending: true });
    update_('tokens', t, { state: 'done' });
    const sid = newSession_(t.email);
    audit_(t.email, 'login.link');
    return ok_({ ok: true, returnTo: t.return_to, sid });
  });
}

// validate.html: look at a link (confirm:false), then confirm it with a button press (confirm:true).
function authLink_(b) {
  const secret = String(b.secret || '');
  if (!/^[A-Za-z0-9_-]{30,64}$/.test(secret)) return err_('This Validate Email link is not valid.', 400);
  const lh = hmac_('link:' + secret);
  const peek = findOne_('tokens', 'link_hash', lh);
  if (!peek || peek.expires_at < now_() || peek.state !== 'pending') return err_('This Validate Email link is invalid, already used, or has expired. Go back and request a new Secure Token.', 410);
  if (!b.confirm) return ok_({ email: peek.email, expiresAt: peek.expires_at });
  return withLock_(() => {
    const t = findOne_('tokens', 'link_hash', lh);
    if (!t || t.state !== 'pending') return err_('This link was already used.', 409);
    update_('tokens', t, { state: 'linked' });
    const sid = newSession_(t.email);
    audit_(t.email, 'token.link_confirmed');
    return ok_({ ok: true, email: t.email, returnTo: t.return_to, sid });
  });
}

/* ============================================================= messages */

function requireSender_(s) {
  return s.user ? null : err_('Your email is not registered as a sender. Please contact the administrator.', 403);
}

function storageRoot_() {
  const id = prop_('ROOT_FOLDER');
  if (id) return DriveApp.getFolderById(id);
  const f = DriveApp.createFolder('SEF Storage (encrypted — do not edit)');
  PropertiesService.getScriptProperties().setProperty('ROOT_FOLDER', f.getId());
  return f;
}
function checksRoot_() {
  const id = prop_('CHECKS_FOLDER');
  if (id) return DriveApp.getFolderById(id);
  const f = storageRoot_().createFolder('Identity checks');
  PropertiesService.getScriptProperties().setProperty('CHECKS_FOLDER', f.getId());
  return f;
}

function readBody_(m) {
  const r = m.body_ref || '';
  if (r.indexOf('drive:') === 0) return DriveApp.getFileById(r.slice(6)).getBlob().getDataAsString();
  return r.indexOf('inline:') === 0 ? r.slice(7) : r;
}

function createMessage_(s, b) {
  const no = requireSender_(s);
  if (no) return no;
  if (limited_('cm:' + s.email, 60, 3600)) return err_('Too many messages created. Please wait a while.', 429);
  const subject = String(b.subject || '').trim().slice(0, 200);
  if (!subject) return err_('Please add a subject.');
  const bodyEnc = String(b.bodyEnc || '');
  if (bodyEnc.length > 400000 || !/^[A-Za-z0-9_-]*$/.test(bodyEnc)) return err_('Message is too long.');

  const list = Array.isArray(b.recipients) ? b.recipients : [];
  const recip = {};
  const order = [];
  for (const x of list) {
    const email = normEmail_(typeof x === 'string' ? x : x && x.email);
    if (!email) return err_('One or more recipient emails are not valid.');
    const name = String((x && x.name) || '').replace(/[\r\n<>]/g, ' ').trim().slice(0, 100);
    if (!(email in recip)) { recip[email] = name; order.push(email); }
  }
  if (!order.length) return err_('Add at least one valid recipient email.');
  if (order.length > CFG.MAX_RECIPIENTS) return err_('At most ' + CFG.MAX_RECIPIENTS + ' recipients per message.');

  const secret = b.classification === 'secret';
  let days = Math.min(Math.max(Math.round(Number(b.expiresDays) || 14), 1), 30);
  let allowDownload = b.allowDownload === false ? 0 : 1;
  let maxDownloads = Math.min(Math.max(Math.round(Number(b.maxDownloads) || 0), 0), 1000);
  let requireVerify = b.requireVerify === false ? 0 : 1;
  let viewSeconds = 0;
  if (secret) {
    days = Math.min(days, 7);
    allowDownload = 0;
    requireVerify = 1;
    maxDownloads = Math.min(Math.max(maxDownloads || 1, 1), 5);
    viewSeconds = Math.min(Math.max(Math.round(Number(b.viewSeconds) || 60), 10), 600);
  }
  let passSalt = null, wrappedKey = null;
  if (b.passSalt || b.wrappedKey) {
    passSalt = String(b.passSalt || ''); wrappedKey = String(b.wrappedKey || '');
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(passSalt) || !/^[A-Za-z0-9_-]{40,200}$/.test(wrappedKey)) return err_('Bad passphrase data.');
  }

  const id = rid_(16);
  const t = now_();
  const folder = storageRoot_().createFolder(id);
  let bodyRef = 'inline:' + bodyEnc;
  if (bodyRef.length > 40000) bodyRef = 'drive:' + folder.createFile(Utilities.newBlob(bodyEnc, 'text/plain', 'body.enc')).getId();
  insert_('messages', {
    id, sender_email: s.email, subject, body_ref: bodyRef, pass_salt: passSalt, wrapped_key: wrappedKey, allow_download: allowDownload,
    max_downloads: maxDownloads, status: 'draft', created_at: t, sent_at: null, expires_at: t + days * 86400e3,
    classification: secret ? 'secret' : 'work', require_verify: requireVerify, view_seconds: viewSeconds, folder_id: folder.getId(),
  });
  order.forEach((email) => insert_('recipients', { k: id + '|' + email, message_id: id, email, name: recip[email], first_opened_at: null, link_hash: null }));
  audit_(s.email, 'message.create', id, null, (secret ? 'secret' : 'work') + '; ' + order.length + ' recipients');
  return ok_({ id });
}

function ownDraft_(s, id) {
  const m = findOne_('messages', 'id', id);
  if (!m || m.sender_email !== s.email) return [null, err_('Message not found.', 404)];
  if (m.status !== 'draft') return [null, err_('This message has already been sent.', 409)];
  return [m, null];
}

function createFile_(s, mid, b) {
  const r = ownDraft_(s, mid);
  if (r[1]) return r[1];
  const size = Math.round(Number(b.size));
  if (!(size >= 0) || size > CFG.MAX_FILE_MB * 1048576) return err_('Each file must be at most ' + CFG.MAX_FILE_MB + ' MB.');
  if (Number(b.chunkSize) !== CFG.CHUNK) return err_('Please reload the page (app updated).');
  const nameEnc = String(b.nameEnc || ''), typeEnc = String(b.typeEnc || ''), ivBase = String(b.ivBase || '');
  if (!/^[A-Za-z0-9_-]{20,2000}$/.test(nameEnc) || !/^[A-Za-z0-9_-]{20,600}$/.test(typeEnc) || !/^[A-Za-z0-9_-]{11}$/.test(ivBase)) return err_('Bad file metadata.');
  const existing = findAll_('files', 'message_id', mid).filter((f) => f.status !== 'deleted');
  if (existing.length >= 50) return err_('At most 50 files per message.');
  const total = existing.reduce((a, f) => a + f.size, 0);
  if (total + size > CFG.MAX_MESSAGE_MB * 1048576) return err_('All files together must be at most ' + CFG.MAX_MESSAGE_MB + ' MB.');
  const chunks = Math.max(1, Math.ceil(size / CFG.CHUNK));
  const fid = rid_(16);
  insert_('files', {
    id: fid, message_id: mid, name_enc: nameEnc, type_enc: typeEnc, size, enc_size: size + chunks * CFG.TAG, chunks, iv_base: ivBase,
    status: 'uploading', downloads: 0, created_at: now_(),
  });
  return ok_({ fileId: fid, chunks });
}

function uploadPart_(s, mid, fid, n, bin) {
  const r = ownDraft_(s, mid);
  if (r[1]) return r[1];
  const m = r[0];
  const f = findOne_('files', 'id', fid);
  if (!f || f.message_id !== mid || f.status !== 'uploading') return err_('Upload not found.', 404);
  if (!(n >= 1 && n <= f.chunks)) return err_('Bad part number.');
  const expected = n < f.chunks ? CFG.CHUNK + CFG.TAG : f.enc_size - (f.chunks - 1) * (CFG.CHUNK + CFG.TAG);
  const bytes = dec64_(bin);
  if (bytes.length !== expected) return err_('Part ' + n + ' has the wrong size.');
  const folder = DriveApp.getFolderById(m.folder_id);
  const driveId = folder.createFile(Utilities.newBlob(bytes, 'application/octet-stream', fid + '.' + n + '.enc')).getId();
  const k = fid + '|' + n;
  withLock_(() => {
    const old = findOne_('parts', 'k', k);
    if (old) {
      try { DriveApp.getFileById(old.drive_id).setTrashed(true); } catch (e) { /* gone */ }
      update_('parts', old, { drive_id: driveId });
    } else insert_('parts', { k, file_id: fid, n, drive_id: driveId });
  });
  return ok_({ ok: true, n });
}

function completeFile_(s, mid, fid) {
  const r = ownDraft_(s, mid);
  if (r[1]) return r[1];
  const f = findOne_('files', 'id', fid);
  if (!f || f.message_id !== mid) return err_('Upload not found.', 404);
  if (f.status === 'ready') return ok_({ ok: true });
  const parts = findAll_('parts', 'file_id', fid);
  const have = {};
  parts.forEach((x) => (have[x.n] = true));
  for (let i = 1; i <= f.chunks; i++) if (!have[i]) return err_('Upload incomplete (part ' + i + ' missing). Please retry.', 409);
  withLock_(() => update_('files', findOne_('files', 'id', fid), { status: 'ready' }));
  audit_(s.email, 'file.uploaded', mid, fid, f.size + ' bytes');
  return ok_({ ok: true });
}

function sendMessage_(s, mid, b) {
  const r = ownDraft_(s, mid);
  if (r[1]) return r[1];
  const m = r[0];
  const linkKey = b.linkKey ? String(b.linkKey) : '';
  if (linkKey && !/^[A-Za-z0-9_-]{43}$/.test(linkKey)) return err_('Bad key.');
  if (!linkKey && !m.wrapped_key) return err_('Missing key.');
  if (findAll_('files', 'message_id', mid).some((f) => f.status === 'uploading')) return err_('Some files have not finished uploading.', 409);

  const sent = withLock_(() => {
    const cur = findOne_('messages', 'id', mid);
    if (cur.status !== 'draft') return false;
    update_('messages', cur, { status: 'sent', sent_at: now_() });
    return true;
  });
  if (!sent) return err_('Already sent.', 409);

  const people = findAll_('recipients', 'message_id', mid);
  const personal = [];
  withLock_(() => {
    people.forEach((p) => {
      const tok = rid_(16);
      update_('recipients', findOne_('recipients', 'k', p.k), { link_hash: hmac_('rl:' + tok) });
      personal.push({ email: p.email, name: p.name || '', r: tok });
    });
  });
  // The key is used only to build the links inside the emails; it is never stored or logged.
  const failed = [];
  personal.forEach((p) => {
    const link = CFG.APP_URL + '/message.html?m=' + mid + '&r=' + p.r + (linkKey ? '#k=' + linkKey : '');
    const html = messageEmailHtml(env, {
      name: p.name, sender: s.email, senderName: s.user.name, id: mid, expiresAt: m.expires_at, link,
      hasPassphrase: !!m.wrapped_key, secret: m.classification === 'secret', requireVerify: !!m.require_verify,
    });
    try { sendMail_(p.email, m.subject, html); } catch (e) { failed.push(p.email); console.error(e); }
  });
  audit_(s.email, 'message.sent', mid, null, (personal.length - failed.length) + '/' + personal.length + ' emails delivered to provider' + (failed.length ? '; failed: ' + failed.join(', ') : ''));
  return ok_({ ok: true, id: mid, delivered: personal.length - failed.length, failed, links: personal });
}

function accessFor_(s, mid) {
  const m = findOne_('messages', 'id', mid);
  if (!m) return [null, err_('This message does not exist.', 404)];
  const isSender = m.sender_email === s.email;
  const r = findOne_('recipients', 'k', mid + '|' + s.email);
  if (!isSender && (!r || m.status === 'draft')) {
    return [null, err_('This Secure Private Message was not sent to ' + s.email + '. Only specified recipients can access it.', 403)];
  }
  if (m.status === 'revoked') return [null, err_('The sender has withdrawn this message.', 410)];
  if (m.status === 'expired' || m.expires_at < now_()) return [null, err_('This message has expired.', 410)];
  return [{ m, r, isSender }, null];
}

function isVerified_(s, m) {
  if (!m.require_verify || m.sender_email === s.email) return true;
  const since = m.classification === 'secret' ? now_() - CFG.SECRET_VERIFY_MINUTES * 60e3 : 0;
  return findAll_('verifications', 'session_hash', s.idHash).some((v) => v.message_id === m.id && v.email === s.email && v.at > since);
}

function getMessage_(s, mid) {
  const a = accessFor_(s, mid);
  if (a[1]) return a[1];
  const m = a[0].m, r = a[0].r, isSender = a[0].isSender;
  if (!isVerified_(s, m)) {
    return Object.assign(err_('Identity check required before this message can be opened.', 428), {
      verify: true, classification: m.classification, name: r ? r.name : '', sender: m.sender_email,
    });
  }
  if (r && !isSender) {
    let first = false;
    withLock_(() => {
      const cur = findOne_('recipients', 'k', r.k);
      if (cur && !cur.first_opened_at) { update_('recipients', cur, { first_opened_at: now_() }); first = true; }
    });
    if (first) {
      try {
        sendMail_(m.sender_email, 'Opened: ' + m.subject, openedEmailHtml(env, { id: mid, subject: m.subject, who: r.name ? r.name + ' <' + s.email + '>' : s.email, when: now_() }));
      } catch (e) { console.error('open notice failed', e); }
    }
    audit_(s.email, 'message.open', mid);
  }
  const files = findAll_('files', 'message_id', mid).filter((f) => f.status === 'ready').sort((x, y) => x.created_at - y.created_at);
  const used = {};
  if (m.max_downloads && !isSender) files.forEach((f) => { const acc = findOne_('access', 'k', f.id + '|' + s.email); used[f.id] = acc ? acc.n : 0; });
  const checks = findAll_('verifications', 'session_hash', s.idHash).filter((v) => v.message_id === mid).sort((x, y) => y.at - x.at);
  const sender = findOne_('users', 'email', m.sender_email);
  return ok_({
    id: m.id, subject: m.subject, bodyEnc: readBody_(m), sender: m.sender_email, senderName: sender ? sender.name : '',
    sentAt: m.sent_at, expiresAt: m.expires_at, classification: m.classification, viewSeconds: m.view_seconds, requireVerify: !!m.require_verify,
    allowDownload: !!m.allow_download, maxDownloads: m.max_downloads, passSalt: m.pass_salt, wrappedKey: m.wrapped_key, isSender,
    viewer: {
      email: s.email, name: r ? r.name : (s.user ? s.user.name : ''), ip: '',
      place: checks.length ? checks[0].lat.toFixed(3) + ',' + checks[0].lon.toFixed(3) : '',
    },
    chunk: CFG.CHUNK,
    files: files.map((f) => ({
      id: f.id, nameEnc: f.name_enc, typeEnc: f.type_enc, size: f.size, encSize: f.enc_size, chunks: f.chunks, ivBase: f.iv_base,
      accessesLeft: m.max_downloads && !isSender ? Math.max(0, m.max_downloads - (used[f.id] || 0)) : null,
    })),
  });
}

// One encrypted chunk per call: GET /api/files/<id>?mode=view|download&chunk=<i>&start=1
function downloadChunk_(s, fid, q) {
  const f = findOne_('files', 'id', fid);
  if (!f || f.status !== 'ready') return err_('File not found.', 404);
  const a = accessFor_(s, f.message_id);
  if (a[1]) return a[1];
  const m = a[0].m, isSender = a[0].isSender;
  if (!isVerified_(s, m)) return err_('Identity check required.', 428);
  if (limited_('dl:' + s.email, 3000, 3600)) return err_('Too many requests.', 429);
  const mode = q.mode === 'download' ? 'download' : 'view';
  if (mode === 'download' && !m.allow_download && !isSender) return err_('The sender has disabled downloads for this message.', 403);
  const i = Number(q.chunk || 0);
  if (!(i >= 0 && i < f.chunks)) return err_('Bad chunk.', 416);

  if (q.start === '1' && !isSender) {
    const okCount = withLock_(() => {
      if (m.max_downloads > 0) {
        const k = fid + '|' + s.email;
        const acc = findOne_('access', 'k', k);
        if (acc && acc.n >= m.max_downloads) return false;
        if (acc) update_('access', acc, { n: acc.n + 1 }); else insert_('access', { k, n: 1 });
      }
      const cur = findOne_('files', 'id', fid);
      update_('files', cur, { downloads: (cur.downloads || 0) + 1 });
      return true;
    });
    if (!okCount) return err_('You have used all your allowed views of this file.', 403);
    audit_(s.email, 'file.' + mode, m.id, fid);
  }
  const part = findOne_('parts', 'k', fid + '|' + (i + 1));
  if (!part) return err_('File data missing.', 404);
  const bytes = DriveApp.getFileById(part.drive_id).getBlob().getBytes();
  return ok_({ b64: Utilities.base64Encode(bytes), n: i });
}

function listMessages_(s, box) {
  if (box === 'inbox') {
    const mine = findAll_('recipients', 'email', s.email);
    const res = [];
    mine.forEach((r) => {
      const m = findOne_('messages', 'id', r.message_id);
      if (!m || m.status === 'draft') return;
      const files = findAll_('files', 'message_id', m.id).filter((f) => f.status === 'ready').length;
      res.push({ id: m.id, subject: m.subject, sender_email: m.sender_email, sent_at: m.sent_at, expires_at: m.expires_at, status: m.status, first_opened_at: r.first_opened_at, files });
    });
    return ok_({ messages: res.sort((a, b) => b.sent_at - a.sent_at).slice(0, 200) });
  }
  const no = requireSender_(s);
  if (no) return no;
  const msgs = findAll_('messages', 'sender_email', s.email).filter((m) => m.status !== 'draft').sort((a, b) => b.sent_at - a.sent_at).slice(0, 100);
  if (!msgs.length) return ok_({ messages: [] });
  const ids = {};
  msgs.forEach((m) => (ids[m.id] = true));
  const rec = {}, fstat = {}, checks = {};
  all_('recipients').forEach((r) => { if (ids[r.message_id]) (rec[r.message_id] = rec[r.message_id] || []).push(r); });
  all_('files').forEach((f) => { if (ids[f.message_id] && f.status === 'ready') { const x = (fstat[f.message_id] = fstat[f.message_id] || { n: 0, bytes: 0 }); x.n++; x.bytes += f.size; } });
  all_('verifications').forEach((v) => { if (ids[v.message_id]) { const k = v.message_id + '|' + v.email; checks[k] = (checks[k] || 0) + 1; } });
  return ok_({
    messages: msgs.map((m) => ({
      id: m.id, subject: m.subject, created_at: m.created_at, sent_at: m.sent_at, expires_at: m.expires_at, status: m.status,
      allow_download: m.allow_download, max_downloads: m.max_downloads, classification: m.classification, require_verify: m.require_verify,
      view_seconds: m.view_seconds, files: fstat[m.id] ? fstat[m.id].n : 0, bytes: fstat[m.id] ? fstat[m.id].bytes : 0,
      recipients: (rec[m.id] || []).map((r) => ({ email: r.email, name: r.name, openedAt: r.first_opened_at, checks: checks[m.id + '|' + r.email] || 0 })),
    })),
  });
}

function ownerOrAdmin_(s, mid) {
  const m = findOne_('messages', 'id', mid);
  if (!m) return [null, err_('Not found.', 404)];
  if (m.sender_email !== s.email && !(s.user && s.user.role === 'admin')) return [null, err_('Not allowed.', 403)];
  return [m, null];
}

function messageActivity_(s, mid) {
  const r = ownerOrAdmin_(s, mid);
  if (r[1]) return r[1];
  const ev = findAll_('audit', 'message_id', mid).sort((a, b) => b.at - a.at).slice(0, 500)
    .map((e) => ({ at: e.at, actor: e.actor, action: e.action, file_id: e.file_id, ip: '', country: '', detail: e.detail }));
  return ok_({ events: ev });
}

function recentAudit_(n) {
  const sh = sh_('audit');
  const last = sh.getLastRow();
  if (last < 2) return [];
  const start = Math.max(2, last - n + 1);
  return sh.getRange(start, 1, last - start + 1, SCHEMA.audit.length).getValues().map((v, i) => toObj_('audit', v, start + i)).reverse()
    .map((e) => ({ at: e.at, actor: e.actor, action: e.action, message_id: e.message_id, file_id: e.file_id, ip: '', country: '', detail: e.detail }));
}

function revokeMessage_(s, mid) {
  const r = ownerOrAdmin_(s, mid);
  if (r[1]) return r[1];
  const m = r[0];
  if (m.status === 'revoked' || m.status === 'expired') return ok_({ ok: true });
  purgeMessage_(m, 'revoked');
  audit_(s.email, 'message.revoke', mid);
  return ok_({ ok: true });
}

function purgeMessage_(m, status) {
  try { if (m.folder_id) DriveApp.getFolderById(m.folder_id).setTrashed(true); } catch (e) { console.error('trash folder', e); }
  withLock_(() => {
    const cur = findOne_('messages', 'id', m.id);
    update_('messages', cur, { status, body_ref: '', wrapped_key: null });
    findAll_('files', 'message_id', m.id).forEach((f) => update_('files', f, { status: 'deleted' }));
  });
}

/* ======================================================= identity check */

function verifyIdentity_(s, mid, b) {
  const a = accessFor_(s, mid);
  if (a[1]) return a[1];
  const m = a[0].m;
  if (limited_('vf:' + s.email, 30, 3600)) return err_('Too many attempts. Please wait a while.', 429);
  const lat = Number(b.lat), lon = Number(b.lon), acc = Number(b.accuracy);
  if (b.lat == null || b.lon == null || b.lat === '' || !isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) {
    return err_('Location is required. Please allow location access and try again.');
  }
  const brightness = Number(b.brightness), contrast = Number(b.contrast);
  if (!(brightness >= 40) || !(contrast >= 14)) return err_('Photo cancelled: it is too dark or blank. Face a light and retake it.', 422);
  if (b.face === false) return err_('Photo cancelled: no face found. Keep your whole face, both eyes and both ears inside the circle.', 422);
  const mm = String(b.photo || '').match(/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/);
  if (!mm) return err_('Photo missing. Please take the photo again.', 422);
  const bytes = Utilities.base64Decode(mm[1]);
  if ((bytes[0] & 0xff) !== 0xff || (bytes[1] & 0xff) !== 0xd8 || (bytes[2] & 0xff) !== 0xff) return err_('Photo is not valid. Please retake it.', 422);
  // A black or covered camera compresses to a tiny JPEG — refuse it here too.
  if (bytes.length < 9000) return err_('Photo cancelled: it looks black or blank. Uncover the camera, face a light and retake it.', 422);
  if (bytes.length > 900000) return err_('Photo is too large.', 413);

  const vid = rid_(16);
  const folder = checksRoot_();
  const photoId = folder.createFile(Utilities.newBlob(bytes, 'image/jpeg', mid + '-' + s.email + '-' + vid + '.jpg')).getId();
  insert_('verifications', {
    id: vid, message_id: mid, email: s.email, session_hash: s.idHash, at: now_(), lat, lon, accuracy: isFinite(acc) ? acc : null,
    photo_id: photoId, photo_bytes: bytes.length, brightness, contrast, face: b.face === true ? 1 : null,
  });
  audit_(s.email, 'identity.verified', mid, null, lat.toFixed(5) + ',' + lon.toFixed(5) + ' ±' + Math.round(acc || 0) + 'm');
  return ok_({ ok: true, classification: m.classification });
}

function listVerifications_(s, mid) {
  const r = ownerOrAdmin_(s, mid);
  if (r[1]) return r[1];
  const names = {};
  findAll_('recipients', 'message_id', mid).forEach((x) => (names[x.email] = x.name));
  const checks = findAll_('verifications', 'message_id', mid).sort((a, b) => b.at - a.at).slice(0, 300).map((v) => ({
    id: v.id, email: v.email, name: names[v.email] || '', at: v.at, lat: v.lat, lon: v.lon, accuracy: v.accuracy, face: v.face, ip: '', country: '', city: '',
  }));
  return ok_({ checks });
}

function verificationPhoto_(s, vid) {
  const v = findOne_('verifications', 'id', vid);
  if (!v) return err_('Not found.', 404);
  const r = ownerOrAdmin_(s, v.message_id);
  if (r[1]) return r[1];
  try {
    return ok_({ mime: 'image/jpeg', b64: Utilities.base64Encode(DriveApp.getFileById(v.photo_id).getBlob().getBytes()) });
  } catch (e) {
    return err_('Photo deleted.', 404);
  }
}

function recipientHint_(mid, tok) {
  if (!/^[A-Za-z0-9_-]{20,30}$/.test(tok || '')) return ok_({});
  if (limited_('hint:' + mid, 120, 3600)) return err_('Too many requests.', 429);
  const m = findOne_('messages', 'id', mid);
  if (!m || m.status !== 'sent' || m.expires_at < now_()) return ok_({});
  const lh = hmac_('rl:' + tok);
  const r = findAll_('recipients', 'message_id', mid).filter((x) => x.link_hash === lh)[0];
  if (!r) return ok_({});
  return ok_({ email: r.email, name: r.name, classification: m.classification, requireVerify: !!m.require_verify });
}

/* =========================================================== maintenance */

/** Run once from the editor: creates the tabs, the Drive folder, the first admin and the triggers. */
function setup() {
  Object.keys(SCHEMA).forEach((t) => sh_(t));
  storageRoot_();
  checksRoot_();
  SpreadsheetApp.getActive().setSpreadsheetTimeZone('Asia/Kolkata');
  Object.keys(SCHEMA).forEach((t) => {
    const s = sh_(t);
    s.getRange(1, 1, 1, SCHEMA[t].length).setFontWeight('bold').setBackground('#17181c').setFontColor('#fbfaf6');
  });
  const admin = normEmail_(prop_('ADMIN_EMAIL'));
  if (admin && !findOne_('users', 'email', admin)) insert_('users', { email: admin, name: prop_('ADMIN_NAME') || '', role: 'admin', active: 1, created_at: now_() });
  ScriptApp.getProjectTriggers().forEach((t) => {
    if (['cleanup', 'dailyDigest'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('cleanup').timeBased().everyHours(1).create();
  ScriptApp.newTrigger('dailyDigest').timeBased().atHour(8).everyDays(1).inTimezone('Asia/Kolkata').create();
  if (!prop_('PEPPER')) throw new Error('Add the PEPPER script property, then run setup() again.');
  if (!prop_('MAIL_TOKEN')) console.warn('MAIL_TOKEN is not set yet — emails will fail until you add it.');
  console.log('SEF is set up. Now deploy the web app (Deploy → Manage deployments → New version).');
}

/** Hourly: ends expired messages (trashes their encrypted files) and removes old tokens/sessions/identity photos. */
function cleanup() {
  const t = now_();
  all_('messages').forEach((m) => {
    if ((m.status === 'sent' && m.expires_at < t) || (m.status === 'draft' && m.created_at < t - 24 * 3600e3)) {
      try { purgeMessage_(m, 'expired'); } catch (e) { console.error('purge', m.id, e); }
    }
  });
  const ended = {};
  all_('messages').forEach((m) => {
    if (m.status === 'expired' || m.status === 'revoked') ended[m.id] = Math.min(m.expires_at, (m.sent_at || m.created_at) + 31 * 86400e3);
  });
  withLock_(() => {
    const oldChecks = all_('verifications').filter((v) => ended[v.message_id] && ended[v.message_id] < t - CFG.KEEP_CHECKS_DAYS * 86400e3);
    oldChecks.forEach((v) => { try { DriveApp.getFileById(v.photo_id).setTrashed(true); } catch (e) { /* gone */ } });
    deleteRows_('verifications', oldChecks.map((v) => v._row));
    deleteRows_('tokens', all_('tokens').filter((x) => x.expires_at < t - 24 * 3600e3).map((x) => x._row));
    deleteRows_('sessions', all_('sessions').filter((x) => x.expires_at < t).map((x) => x._row));
  });
}

/** Daily 8 AM IST summary to DIGEST_TO (optional). */
function dailyDigest() {
  const to = prop_('DIGEST_TO');
  if (!to) return;
  const since = now_() - 24 * 3600e3;
  const recent = recentAudit_(5000).filter((e) => e.at >= since);
  const count = (a) => recent.filter((e) => e.action === a).length;
  const alerts = recent.filter((e) => ['token.wrong', 'token.denied', 'token.mail_failed'].indexOf(e.action) >= 0);
  const body =
    'SEF activity — last 24 hours\n\n' +
    'Messages sent: ' + count('message.sent') + '\n' +
    'Messages opened: ' + count('message.open') + '\n' +
    'Files viewed: ' + count('file.view') + '\n' +
    'Files downloaded: ' + count('file.download') + '\n' +
    'Messages withdrawn: ' + count('message.revoke') + '\n' +
    'Sign-ins: ' + (count('login.code') + count('login.link')) + '\n' +
    'Identity checks passed (location + photo): ' + count('identity.verified') + '\n\n' +
    'Security events (wrong tokens, denied requests, mail failures): ' + alerts.length + '\n' +
    alerts.slice(0, 40).map((e) => '  ' + istStamp_(e.at) + '  ' + e.action + '  ' + e.actor).join('\n') +
    '\n\nFull log: ' + SpreadsheetApp.getActive().getUrl();
  MailApp.sendEmail(to, 'SEF daily activity summary', body);
}
