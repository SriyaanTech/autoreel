// Email + password accounts with server-side sessions (httpOnly cookie). No third-party auth service needed.
import { Router } from 'express';
import { config } from './config.js';
import { query, one } from './db.js';
import { runAs } from './context.js';
import { hashPassword, verifyPassword, newToken, sha256 } from './security.js';
import { loadKeys, capabilities } from './keys.js';
import { accessFor } from './billing.js';

const COOKIE = 'ar_session';
const SESSION_DAYS = 30;
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function readCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

function setSessionCookie(res, token, maxAgeSec) {
  const attrs = [`${COOKIE}=${encodeURIComponent(token)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
  if (config.cookieSecure) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}

async function createSession(req, res, userId) {
  const token = newToken();
  const expires = new Date(Date.now() + SESSION_DAYS * 86400 * 1000);
  await query('INSERT INTO sessions (user_id, token_hash, expires_at, user_agent) VALUES (?,?,?,?)',
    [userId, sha256(token), expires, String(req.get('user-agent') || '').slice(0, 250)]);
  await query('UPDATE users SET last_login_at = NOW() WHERE id = ?', [userId]);
  setSessionCookie(res, token, SESSION_DAYS * 86400);
}

/* ---------------- middleware ---------------- */

/** Loads the logged-in user (if any) and runs the rest of the request inside their key context. */
export function attachUser(req, res, next) {
  (async () => {
    const token = readCookie(req, COOKIE);
    let user = null, keys = {};
    if (token) {
      user = await one(`SELECT u.id, u.email, u.name, u.is_admin, u.trial_ends_at, u.status FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ? AND s.expires_at > NOW()`, [sha256(token)]);
      if (user?.status === 'suspended') { req.suspended = true; user = null; }
      if (user) {
        user.is_admin = Boolean(user.is_admin) || config.adminEmails.includes(user.email.toLowerCase());
        keys = await loadKeys(user.id);
      }
    }
    req.user = user;
    runAs({ userId: user?.id || null, keys }, next);
  })().catch(next);
}

export function requireAuth(req, res, next) {
  if (req.suspended) return res.status(403).json({ error: 'This account has been suspended. Contact support.', code: 'suspended' });
  if (!req.user) return res.status(401).json({ error: 'Please log in', code: 'auth_required' });
  next();
}

/** Blocks paid features unless the user has an active subscription or trial. */
export function requireActive(req, res, next) {
  if (req.suspended) return res.status(403).json({ error: 'This account has been suspended. Contact support.', code: 'suspended' });
  if (!req.user) return res.status(401).json({ error: 'Please log in', code: 'auth_required' });
  accessFor(req.user).then((a) => {
    if (a.active) return next();
    res.status(402).json({ error: 'Your trial or subscription has ended — choose a plan on the Billing page', code: 'subscription_required' });
  }).catch(next);
}

export function requireAdmin(req, res, next) {
  if (!req.user?.is_admin) return res.status(403).json({ error: 'Admins only' });
  next();
}

/* ---------------- brute-force protection (in-memory) ---------------- */
const attempts = new Map();
function limited(key, max = 10, windowMs = 15 * 60 * 1000) {
  const now = Date.now();
  const a = (attempts.get(key) || []).filter((t) => now - t < windowMs);
  a.push(now);
  attempts.set(key, a);
  if (attempts.size > 10000) attempts.clear();
  return a.length > max;
}

const DUMMY_HASH = hashPassword('not-a-real-password');
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

/* ---------------- routes ---------------- */
export function authRouter() {
  const r = Router();

  r.post('/signup', wrap(async (req, res) => {
    if (limited(`signup:${req.ip}`, 8, 60 * 60 * 1000)) return res.status(429).json({ error: 'Too many sign-ups from this network. Try again later.' });
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const name = String(req.body?.name || '').trim().slice(0, 120) || null;
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Enter a valid email address' });
    if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
    if (await one('SELECT id FROM users WHERE email = ?', [email])) return res.status(409).json({ error: 'An account with this email already exists — log in instead' });

    const first = !(await one('SELECT id FROM users LIMIT 1')); // the very first account becomes the admin (you)
    const isAdmin = first || config.adminEmails.includes(email);
    const trialEnds = config.trialDays > 0 ? new Date(Date.now() + config.trialDays * 86400 * 1000) : null;
    const result = await query('INSERT INTO users (email, name, password_hash, is_admin, trial_ends_at) VALUES (?,?,?,?,?)',
      [email, name, await hashPassword(password), isAdmin ? 1 : 0, trialEnds]);
    await createSession(req, res, result.insertId);
    res.status(201).json({ ok: true });
  }));

  r.post('/login', wrap(async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (limited(`login:${req.ip}:${email}`)) return res.status(429).json({ error: 'Too many attempts. Wait 15 minutes and try again.' });
    const u = await one('SELECT id, password_hash, status FROM users WHERE email = ?', [email]);
    // compare against a dummy hash for unknown emails so response time doesn't reveal which emails exist
    const ok = await verifyPassword(String(req.body?.password || ''), u ? u.password_hash : await DUMMY_HASH);
    if (!u || !ok) return res.status(401).json({ error: 'Wrong email or password' });
    if (u.status === 'suspended') return res.status(403).json({ error: 'This account has been suspended. Contact support.' });
    await createSession(req, res, u.id);
    res.json({ ok: true });
  }));

  r.post('/logout', wrap(async (req, res) => {
    const token = readCookie(req, COOKIE);
    if (token) await query('DELETE FROM sessions WHERE token_hash = ?', [sha256(token)]);
    setSessionCookie(res, '', 0);
    res.json({ ok: true });
  }));

  r.get('/me', wrap(async (req, res) => {
    if (req.suspended) return res.json({ user: null, suspended: true });
    if (!req.user) return res.json({ user: null });
    const social = await query('SELECT platform, status FROM social_accounts WHERE user_id = ?', [req.user.id]);
    res.json({
      user: { id: req.user.id, email: req.user.email, name: req.user.name, is_admin: req.user.is_admin },
      access: await accessFor(req.user),
      billingEnabled: config.razorpay.enabled,
      capabilities: { ...capabilities(), social: social.filter((s) => s.status === 'active').length },
      appName: config.appName,
    });
  }));

  r.put('/password', requireAuth, wrap(async (req, res) => {
    const u = await one('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);
    if (!(await verifyPassword(String(req.body?.current || ''), u.password_hash))) return res.status(400).json({ error: 'Current password is wrong' });
    const next = String(req.body?.next || '');
    if (next.length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters' });
    await query('UPDATE users SET password_hash = ? WHERE id = ?', [await hashPassword(next), req.user.id]);
    // sign out every other device
    const token = readCookie(req, COOKIE);
    await query('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', [req.user.id, sha256(token)]);
    res.json({ ok: true });
  }));

  return r;
}

/* ---------------- admin ---------------- */
export function adminRouter() {
  const r = Router();
  r.use(requireAuth, requireAdmin);
  const uidParam = (req) => Number(req.params.id);
  const notSelf = (req, res) => {
    if (uidParam(req) === req.user.id) { res.status(400).json({ error: "You can't do that to your own account" }); return false; }
    return true;
  };

  r.get('/overview', wrap(async (_req, res) => {
    const users = await query('SELECT id, email, is_admin, trial_ends_at, status FROM users');
    let paying = 0, trial = 0;
    for (const u of users) {
      const a = await accessFor({ ...u, is_admin: Boolean(u.is_admin) || config.adminEmails.includes(u.email.toLowerCase()) });
      if (a.reason === 'subscription') paying++;
      if (a.reason === 'trial') trial++;
    }
    const [rev] = await query('SELECT COALESCE(SUM(amount),0) AS total, COALESCE(SUM(CASE WHEN created_at > DATE_SUB(NOW(), INTERVAL 30 DAY) THEN amount END),0) AS last30 FROM payments');
    const social = await query('SELECT platform, COUNT(*) AS n FROM social_accounts GROUP BY platform');
    const [posts] = await query("SELECT COUNT(*) AS n FROM publications WHERE status = 'sent' AND created_at > DATE_SUB(NOW(), INTERVAL 30 DAY)");
    const [content] = await query('SELECT (SELECT COUNT(*) FROM projects) AS videos, (SELECT COUNT(*) FROM posters) AS posters');
    res.json({
      users: users.length, paying, trial, suspended: users.filter((u) => u.status === 'suspended').length,
      revenue: { total: Number(rev.total), last30: Number(rev.last30) },
      social: Object.fromEntries(social.map((x) => [x.platform, x.n])), postsLast30: posts.n, ...content,
      billingEnabled: config.razorpay.enabled,
    });
  }));

  r.get('/users', wrap(async (_req, res) => {
    const users = await query(`SELECT u.id, u.email, u.name, u.is_admin, u.status, u.trial_ends_at, u.created_at, u.last_login_at,
        (SELECT COUNT(*) FROM projects p WHERE p.user_id = u.id) AS videos,
        (SELECT COUNT(*) FROM posters p WHERE p.user_id = u.id) AS posters,
        (SELECT COUNT(*) FROM social_accounts s WHERE s.user_id = u.id) AS social,
        (SELECT COALESCE(SUM(amount),0) FROM payments pm WHERE pm.user_id = u.id) AS paid
      FROM users u ORDER BY u.id DESC LIMIT 1000`);
    for (const u of users) {
      u.is_admin = Boolean(u.is_admin) || config.adminEmails.includes(u.email.toLowerCase());
      const a = await accessFor(u);
      u.access = { active: a.active, reason: a.reason, plan: a.subscription?.plan || null, status: a.subscription?.status || null, currentEnd: a.subscription?.currentEnd || null };
    }
    res.json(users);
  }));

  r.get('/users/:id', wrap(async (req, res) => {
    const u = await one('SELECT id, email, name, is_admin, status, trial_ends_at, created_at, last_login_at FROM users WHERE id = ?', [uidParam(req)]);
    if (!u) return res.status(404).json({ error: 'User not found' });
    u.is_admin = Boolean(u.is_admin) || config.adminEmails.includes(u.email.toLowerCase());
    const access = await accessFor(u);
    const [subs, payments, social, projects, posters, pubs, sessions] = await Promise.all([
      query('SELECT razorpay_subscription_id, plan_key, status, current_end, cancel_at_cycle_end, created_at FROM subscriptions WHERE user_id = ? ORDER BY id DESC', [u.id]),
      query('SELECT razorpay_payment_id, amount, currency, status, created_at FROM payments WHERE user_id = ? ORDER BY id DESC LIMIT 50', [u.id]),
      query('SELECT id, platform, name, username, avatar, status, last_error, expires_at, created_at FROM social_accounts WHERE user_id = ? ORDER BY platform', [u.id]),
      query('SELECT id, title, status, format, updated_at FROM projects WHERE user_id = ? ORDER BY updated_at DESC LIMIT 20', [u.id]),
      query('SELECT id, headline, status, size, created_at FROM posters WHERE user_id = ? ORDER BY id DESC LIMIT 20', [u.id]),
      query(`SELECT pb.service, pb.channel_name, pb.status, pb.post_url, pb.error, pb.created_at FROM publications pb
        LEFT JOIN projects pr ON pr.id = pb.project_id LEFT JOIN posters po ON po.id = pb.poster_id
        WHERE pr.user_id = ? OR po.user_id = ? ORDER BY pb.id DESC LIMIT 30`, [u.id, u.id]),
      query('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND expires_at > NOW()', [u.id]),
    ]);
    res.json({ user: u, access, subscriptions: subs, payments, social, projects, posters, publications: pubs, activeSessions: sessions[0].n });
  }));

  r.post('/users/:id/suspend', wrap(async (req, res) => {
    if (!notSelf(req, res)) return;
    await query("UPDATE users SET status = 'suspended' WHERE id = ?", [uidParam(req)]);
    await query('DELETE FROM sessions WHERE user_id = ?', [uidParam(req)]); // signs them out everywhere
    await query("UPDATE schedule SET status = 'failed', error = 'Account suspended' WHERE user_id = ? AND status = 'pending'", [uidParam(req)]);
    res.json({ ok: true });
  }));

  r.post('/users/:id/activate', wrap(async (req, res) => {
    await query("UPDATE users SET status = 'active' WHERE id = ?", [uidParam(req)]);
    res.json({ ok: true });
  }));

  // Generates a temporary password to give to the customer; they can change it after logging in
  r.post('/users/:id/reset-password', wrap(async (req, res) => {
    const temp = newToken().replace(/[^A-Za-z0-9]/g, '').slice(0, 12);
    const r2 = await query('UPDATE users SET password_hash = ? WHERE id = ?', [await hashPassword(temp), uidParam(req)]);
    if (!r2.affectedRows) return res.status(404).json({ error: 'User not found' });
    await query('DELETE FROM sessions WHERE user_id = ?', [uidParam(req)]);
    res.json({ ok: true, tempPassword: temp });
  }));

  r.post('/users/:id/admin', wrap(async (req, res) => {
    if (!notSelf(req, res)) return;
    await query('UPDATE users SET is_admin = ? WHERE id = ?', [req.body?.isAdmin ? 1 : 0, uidParam(req)]);
    res.json({ ok: true });
  }));

  r.post('/users/:id/trial', wrap(async (req, res) => {
    const days = Math.max(1, Math.min(365, Number(req.body?.days) || 7));
    await query('UPDATE users SET trial_ends_at = DATE_ADD(GREATEST(COALESCE(trial_ends_at, NOW()), NOW()), INTERVAL ? DAY) WHERE id = ?', [days, uidParam(req)]);
    res.json({ ok: true });
  }));

  r.post('/users/:id/end-trial', wrap(async (req, res) => {
    await query('UPDATE users SET trial_ends_at = NOW() WHERE id = ?', [uidParam(req)]);
    res.json({ ok: true });
  }));

  r.delete('/users/:id/social/:accountId', wrap(async (req, res) => {
    await query('DELETE FROM social_accounts WHERE id = ? AND user_id = ?', [Number(req.params.accountId), uidParam(req)]);
    res.json({ ok: true });
  }));

  // Permanently deletes the account and everything it made (videos, posters, keys, connections)
  r.delete('/users/:id', wrap(async (req, res) => {
    if (!notSelf(req, res)) return;
    const id = uidParam(req);
    if (String(req.body?.confirm || '').toLowerCase() !== 'delete') return res.status(400).json({ error: 'Type DELETE to confirm' });
    const { PROJECTS_DIR, POSTERS_DIR, MEDIA_DIR, USERS_DIR } = await import('./config.js');
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const projects = await query('SELECT id, video_file, thumbnail_file FROM projects WHERE user_id = ?', [id]);
    const posters = await query('SELECT id, image_file FROM posters WHERE user_id = ?', [id]);
    await query('DELETE FROM users WHERE id = ?', [id]); // cascades to all their rows
    for (const p of projects) {
      await fs.rm(path.join(PROJECTS_DIR, String(p.id)), { recursive: true, force: true });
      for (const f of [p.video_file, p.thumbnail_file]) if (f) await fs.rm(path.join(MEDIA_DIR, f), { force: true });
    }
    for (const p of posters) {
      await fs.rm(path.join(POSTERS_DIR, String(p.id)), { recursive: true, force: true });
      if (p.image_file) for (const f of [p.image_file, p.image_file.replace(/\.png$/, '.jpg')]) await fs.rm(path.join(MEDIA_DIR, f), { force: true });
    }
    await fs.rm(path.join(USERS_DIR, String(id)), { recursive: true, force: true });
    res.json({ ok: true });
  }));

  return r;
}
