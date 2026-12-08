import express from 'express';
import cors from 'cors';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { config, ROOT, PROJECTS_DIR, MEDIA_DIR, POSTERS_DIR, USERS_DIR } from './config.js';
import { query, one, pool } from './db.js';
import routes from './routes.js';
import { attachUser, requireAuth, requireActive, authRouter, adminRouter } from './auth.js';
import { billingRouter, webhookHandler } from './billing.js';
import { postersRouter, posterPreview } from './posters.js';
import { injectPreview } from './services/hyperframes.js';
import { startScheduler } from './pipeline.js';
import { migrate } from './migrate.js';
import { socialRouter } from './social.js';
import { kitRouter } from './kit.js';

for (const d of [PROJECTS_DIR, MEDIA_DIR, POSTERS_DIR, USERS_DIR]) await fs.mkdir(d, { recursive: true });

const app = express();
app.set('trust proxy', 1); // behind Nginx / Cloudflare: real client IP for rate limits
app.disable('x-powered-by');
app.use(cors({ origin: config.clientOrigin, credentials: true }));
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

// Razorpay webhook needs the RAW body for signature verification — must come before express.json()
app.post('/api/billing/webhook', express.raw({ type: '*/*', limit: '1mb' }), webhookHandler);

app.use(express.json({ limit: '12mb' })); // room for base64 image uploads (logo / poster backgrounds)

// CSRF defence in depth: state-changing API calls must be JSON (browsers can't send that cross-site without CORS)
app.use('/api', (req, res, next) => {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && req.headers['content-length'] && req.headers['content-length'] !== '0' && !req.is('application/json')) {
    return res.status(415).json({ error: 'Content-Type must be application/json' });
  }
  next();
});

app.get('/api/health', async (_req, res) => {
  let db = false;
  try { await pool.query('SELECT 1'); db = true; } catch { /* ignore */ }
  res.json({ ok: true, db });
});

app.use(attachUser); // loads the logged-in user + their decrypted keys into the request context

app.use('/api/auth', authRouter());
app.use('/api/billing', billingRouter({ requireAuth }));
app.use('/api/admin', adminRouter());
app.use('/api/posters', postersRouter({ requireActive }));
app.use('/api/social', socialRouter({ requireAuth }));
app.use('/api/kit', requireActive, kitRouter());
app.use('/api', requireAuth, routes);

// Rendered videos/posters — must be publicly reachable so Buffer can fetch them (file names are random).
app.use('/media', express.static(MEDIA_DIR, { maxAge: '1h' }));

// Private project/poster files: only the owner can open them (used by the editor previews)
async function owns(table, id, userId) {
  return Boolean(userId && await one(`SELECT id FROM ${table} WHERE id = ? AND user_id = ?`, [id, userId]));
}
const sendDenied = (res) => res.status(404).send('<p style="font-family:sans-serif;color:#888">Not found.</p>');

app.get('/files/:id/preview', async (req, res) => {
  const pid = Number(req.params.id);
  if (!(await owns('projects', pid, req.user?.id))) return sendDenied(res);
  try { res.type('html').send(injectPreview(await fs.readFile(path.join(PROJECTS_DIR, String(pid), 'index.html'), 'utf8'))); }
  catch { res.status(404).send('<p style="font-family:sans-serif;color:#888">No composition yet. Run “Edit” first.</p>'); }
});
app.use('/files/:id', async (req, res, next) => {
  const pid = Number(req.params.id);
  if (!(await owns('projects', pid, req.user?.id))) return sendDenied(res);
  express.static(path.join(PROJECTS_DIR, String(pid)))(req, res, next);
});

app.get('/pfiles/:id/preview', async (req, res) => {
  const pid = Number(req.params.id);
  if (!(await owns('posters', pid, req.user?.id))) return sendDenied(res);
  try { res.type('html').send(posterPreview(await fs.readFile(path.join(POSTERS_DIR, String(pid), 'index.html'), 'utf8'))); }
  catch { res.status(404).send('<p style="font-family:sans-serif;color:#888">Not rendered yet.</p>'); }
});
app.use('/pfiles/:id', async (req, res, next) => {
  const pid = Number(req.params.id);
  if (!(await owns('posters', pid, req.user?.id))) return sendDenied(res);
  express.static(path.join(POSTERS_DIR, String(pid)))(req, res, next);
});

// Serve the built React app in production (npm run build in /client)
const clientDist = path.resolve(ROOT, '..', 'client', 'dist');
if (existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get(/^\/(?!api|media|files|pfiles).*/, (_req, res) => res.sendFile(path.join(clientDist, 'index.html')));
}

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: err.message || 'Server error' });
});

try {
  await migrate();
} catch (e) {
  console.warn('⚠ Database upgrade skipped:', e.message);
}
try {
  await query('UPDATE jobs SET status = "failed", error = "Interrupted by server restart" WHERE status IN ("queued","running")');
  await query('UPDATE schedule SET status = "failed", error = "Interrupted by server restart" WHERE status = "running"');
  await query('UPDATE posters SET status = "error", error = "Interrupted by server restart — click Re-render" WHERE status IN ("queued","writing","imaging","rendering")');
  await query('DELETE FROM sessions WHERE expires_at < NOW()');
} catch (e) {
  console.warn('⚠ Database not reachable yet:', e.message, '\n  Import database/schema.sql in phpMyAdmin (or run npm run db:init) and check server/.env');
}

startScheduler();
app.listen(config.port, () => {
  console.log(`${config.appName} on http://localhost:${config.port}  (public: ${config.publicBaseUrl})`);
  console.log(config.razorpay.enabled ? '💳 Razorpay billing ON' : '💳 Razorpay not configured — billing OFF (everyone has access)');
});
