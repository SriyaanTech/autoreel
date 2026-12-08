// App API. Everything here requires a logged-in user; paid features also require an active trial/subscription.
// Every query is scoped to req.user.id so customers can only ever see their own data.
import { Router } from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { query, one, toJson, getSettings, saveSettings } from './db.js';
import { config, FORMATS, AI_PRESETS, USERS_DIR } from './config.js';
import * as P from './pipeline.js';
import * as hf from './services/hyperframes.js';
import * as buffer from './services/buffer.js';
import { stockSearch, download, hasStock } from './services/media.js';
import * as photos from './services/photos.js';
import { requireAuth, requireActive } from './auth.js';
import { publicKeys, saveKeys, testKey, capabilities, loadKeys, KEY_FIELDS } from './keys.js';
import { runAs } from './context.js';
import { decodeImage } from './posters.js';

const r = Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const id = (req) => Number(req.params.id);
const uid = (req) => req.user.id;

async function requireProject(req, res) {
  const p = await P.getProject(id(req));
  if (!p || p.user_id !== uid(req)) { res.status(404).json({ error: 'Project not found' }); return null; }
  return p;
}

async function tooManyJobs(userId) {
  const row = await one('SELECT COUNT(*) AS n FROM jobs WHERE user_id = ? AND status IN ("queued","running")', [userId]);
  return row.n >= config.maxJobsPerUser;
}

/* ---------- API keys (bring your own) ---------- */
r.get('/keys', requireAuth, wrap(async (req, res) => {
  res.json({
    keys: await publicKeys(uid(req)),
    fields: Object.keys(KEY_FIELDS),
    aiPresets: Object.fromEntries(Object.entries(AI_PRESETS).filter(([k]) => k !== 'custom' || config.allowCustomAiUrl)),
    capabilities: capabilities(),
    publicBaseUrl: config.publicBaseUrl,
    publicUrlOk: !/localhost|127\.0\.0\.1/.test(config.publicBaseUrl),
  });
}));
r.put('/keys', requireAuth, wrap(async (req, res) => {
  const keys = await saveKeys(uid(req), req.body || {});
  res.json({ keys });
}));
// Tests run with the freshly saved keys: re-run inside a new context
r.post('/keys/test/:service', requireAuth, wrap(async (req, res) => {
  const keys = await loadKeys(uid(req));
  try {
    const message = await runAs({ userId: uid(req), keys }, () => testKey(req.params.service));
    res.json({ ok: true, message });
  } catch (e) {
    res.json({ ok: false, message: e.message });
  }
}));

/* ---------- settings (brand kit) ---------- */
r.get('/settings', requireAuth, wrap(async (req, res) => res.json(await getSettings(uid(req)))));
r.put('/settings', requireAuth, wrap(async (req, res) => {
  const { has_logo: _ignored, ...rest } = req.body || {};
  res.json(await saveSettings(rest, uid(req)));
}));
r.put('/settings/logo', requireAuth, wrap(async (req, res) => {
  const dir = path.join(USERS_DIR, String(uid(req)));
  if (!req.body?.dataUrl) {
    await fs.rm(path.join(dir, 'logo.png'), { force: true });
    return res.json(await saveSettings({ has_logo: false }, uid(req)));
  }
  const { buf } = decodeImage(req.body.dataUrl, 3 * 1024 * 1024);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'logo.png'), buf); // browsers/Chrome sniff the real type
  res.json(await saveSettings({ has_logo: true }, uid(req)));
}));
r.get('/settings/logo', requireAuth, wrap(async (req, res) => {
  const file = path.join(USERS_DIR, String(uid(req)), 'logo.png');
  try { await fs.access(file); res.sendFile(file); } catch { res.status(404).end(); }
}));

/* ---------- Buffer ---------- */
r.get('/buffer/channels', requireAuth, wrap(async (_req, res) => res.json(await buffer.listChannels())));

/* ======================= everything below needs an active plan ======================= */
r.use(requireActive);

/* ---------- projects ---------- */
r.get('/projects', wrap(async (req, res) => {
  res.json(await query(`SELECT p.id, p.title, p.topic, p.format, p.status, p.style_preset, p.video_file, p.thumbnail_file, p.updated_at,
    (SELECT COUNT(*) FROM scenes s WHERE s.project_id = p.id) AS scene_count
    FROM projects p WHERE p.user_id = ? ORDER BY p.updated_at DESC`, [uid(req)]));
}));

r.post('/projects', wrap(async (req, res) => {
  const b = req.body || {};
  if (!b.topic?.trim()) return res.status(400).json({ error: 'Topic is required' });
  const s = await getSettings();
  const result = await query(
    'INSERT INTO projects (user_id, title, topic, format, target_duration, tone, audience, style_preset, media_provider, auto_publish) VALUES (?,?,?,?,?,?,?,?,?,?)',
    [uid(req), String(b.title || b.topic).slice(0, 255), b.topic, FORMATS[b.format] ? b.format : 'vertical', Math.min(600, Number(b.target_duration) || 45),
      String(b.tone || 'energetic, informative').slice(0, 100), b.audience ? String(b.audience).slice(0, 255) : null,
      b.style_preset || s.default_style, b.media_provider || s.default_media_provider, b.auto_publish ? 1 : 0],
  );
  const pid = result.insertId;
  if (b.autopilot && !(await tooManyJobs(uid(req)))) await P.startJob(pid, 'autopilot', (j) => P.autopilot(pid, j, { publish: Boolean(b.auto_publish) }));
  res.status(201).json(await P.getProject(pid));
}));

r.get('/projects/:id', wrap(async (req, res) => {
  const p = await requireProject(req, res); if (!p) return;
  const scenes = await P.getScenes(p.id);
  const publications = await query('SELECT * FROM publications WHERE project_id = ? ORDER BY id DESC', [p.id]);
  const hasComposition = await fs.access(path.join(P.projectDir(p.id), 'index.html')).then(() => true, () => false);
  res.json({ ...p, scenes: hf.withTimings(scenes), publications, hasComposition,
    videoUrl: p.video_file ? `/media/${p.video_file}` : null, thumbnailUrl: p.thumbnail_file ? `/media/${p.thumbnail_file}` : null });
}));

r.put('/projects/:id', wrap(async (req, res) => {
  const p = await requireProject(req, res); if (!p) return;
  const allowed = ['title', 'topic', 'format', 'target_duration', 'tone', 'audience', 'style_preset', 'media_provider', 'research_md', 'caption', 'auto_publish'];
  const sets = [], vals = [];
  for (const k of allowed) if (k in req.body) { sets.push(`${k} = ?`); vals.push(k === 'auto_publish' ? (req.body[k] ? 1 : 0) : req.body[k]); }
  if ('hashtags' in req.body) { sets.push('hashtags = ?'); vals.push(toJson(req.body.hashtags)); }
  if (sets.length) await query(`UPDATE projects SET ${sets.join(', ')} WHERE id = ?`, [...vals, p.id]);
  res.json(await P.getProject(p.id));
}));

r.delete('/projects/:id', wrap(async (req, res) => {
  const p = await requireProject(req, res); if (!p) return;
  await query('DELETE FROM projects WHERE id = ?', [p.id]);
  await fs.rm(P.projectDir(p.id), { recursive: true, force: true });
  res.json({ ok: true });
}));

/* ---------- scenes ---------- */
r.put('/projects/:id/scenes', wrap(async (req, res) => {
  const p = await requireProject(req, res); if (!p) return;
  const scenes = (req.body.scenes || []).slice(0, 60);
  const keep = scenes.filter((s) => s.id).map((s) => Number(s.id));
  if (keep.length) await query('DELETE FROM scenes WHERE project_id = ? AND id NOT IN (?)', [p.id, keep]);
  else await query('DELETE FROM scenes WHERE project_id = ?', [p.id]);
  let idx = 0;
  for (const s of scenes) {
    const v = [idx++, s.narration || '', (s.on_screen_text || '').slice(0, 500), (s.visual_query || '').slice(0, 500), s.visual_prompt || null, Number(s.duration) || 4];
    if (s.id) await query('UPDATE scenes SET idx=?, narration=?, on_screen_text=?, visual_query=?, visual_prompt=?, duration=? WHERE id=? AND project_id=?', [...v, s.id, p.id]);
    else await query('INSERT INTO scenes (idx, narration, on_screen_text, visual_query, visual_prompt, duration, project_id) VALUES (?,?,?,?,?,?,?)', [...v, p.id]);
  }
  res.json(hf.withTimings(await P.getScenes(p.id)));
}));

// Stock footage browser for manual swaps
r.get('/stock/search', wrap(async (req, res) => {
  const q = String(req.query.q || 'nature').slice(0, 100);
  const format = req.query.format || 'vertical';
  const page = Number(req.query.page) || 1;
  // videos need a Pixabay/Pexels key; photos (Unsplash/Openverse) always work
  if (req.query.kind === 'photo' || !hasStock()) {
    const orient = format === 'horizontal' ? 'horizontal' : format === 'square' ? 'all' : 'vertical';
    const list = await photos.searchPhotos(q, orient, page);
    return res.json(list.map((p) => ({ type: 'photo', provider: p.provider, id: p.id, image: p.thumb, credit: p.credit })));
  }
  res.json((await stockSearch(q, format, page)).map((v) => ({ ...v, type: 'video' })));
}));

r.post('/projects/:id/scenes/:sceneId/media', wrap(async (req, res) => {
  const p = await requireProject(req, res); if (!p) return;
  const scene = await one('SELECT * FROM scenes WHERE id = ? AND project_id = ?', [req.params.sceneId, p.id]);
  if (!scene) return res.status(404).json({ error: 'Scene not found' });
  const dir = path.join(P.projectDir(p.id), 'assets');
  await fs.mkdir(dir, { recursive: true });
  // photos are re-fetched by provider + id (never a URL from the browser)
  if (req.body.provider === 'openverse' || req.body.provider === 'unsplash') {
    const item = await photos.getPhoto(req.body.provider, String(req.body.id || ''));
    const file = `scene-${scene.idx}-${Date.now()}.jpg`;
    await photos.downloadPhoto(item, path.join(dir, file));
    await query('UPDATE scenes SET media_file = ?, media_source = ?, media_credit = ? WHERE id = ?', [file, item.provider, item.credit.slice(0, 500), scene.id]);
    return res.json({ ok: true, file });
  }
  const url = String(req.body.url || '');
  const host = /^https:\/\/([a-z0-9-]+\.)*(pexels|pixabay)\.com\//i.exec(url);
  if (!host) return res.status(400).json({ error: 'Only Pexels/Pixabay video URLs from the search are accepted' });
  const file = `scene-${scene.idx}-${Date.now()}.mp4`;
  await download(url, path.join(dir, file));
  await query('UPDATE scenes SET media_file = ?, media_source = ?, media_credit = ? WHERE id = ?', [file, host[2].toLowerCase(), String(req.body.credit || host[2]).slice(0, 500), scene.id]);
  res.json({ ok: true, file });
}));

/* ---------- pipeline actions ---------- */
const actions = {
  research: (pid) => (j) => P.stepResearch(pid, j),
  script: (pid) => (j) => P.stepScript(pid, j),
  media: (pid, b) => (j) => P.stepMedia(pid, j, { sceneIds: b.sceneIds, reshuffle: b.reshuffle }),
  compose: (pid, b) => (j) => P.stepCompose(pid, j, { instructions: b.instructions, forceTemplate: b.forceTemplate }),
  render: (pid) => (j) => P.stepRender(pid, j),
  publish: (pid, b) => (j) => P.stepPublish(pid, j, { channels: b.channels, accounts: b.accounts, mode: b.mode, dueAt: b.dueAt, privacy: ['public', 'unlisted', 'private'].includes(b.privacy) ? b.privacy : 'public' }),
  autopilot: (pid, b) => (j) => P.autopilot(pid, j, b),
};
r.post('/projects/:id/:action(research|script|media|compose|render|publish|autopilot)', wrap(async (req, res) => {
  const p = await requireProject(req, res); if (!p) return;
  const running = await one('SELECT id FROM jobs WHERE project_id = ? AND status IN ("queued","running")', [p.id]);
  if (running) return res.status(409).json({ error: 'A job is already running for this project', jobId: running.id });
  if (await tooManyJobs(uid(req))) return res.status(429).json({ error: `You can run ${config.maxJobsPerUser} jobs at once — wait for one to finish` });
  res.status(202).json(await P.startJob(p.id, req.params.action, actions[req.params.action](p.id, req.body || {})));
}));

r.get('/projects/:id/jobs', wrap(async (req, res) => {
  const p = await requireProject(req, res); if (!p) return;
  res.json(await query('SELECT id, type, status, progress, message, error, created_at, updated_at FROM jobs WHERE project_id = ? ORDER BY id DESC LIMIT 20', [p.id]));
}));
r.get('/jobs/:id', wrap(async (req, res) => {
  const j = await one('SELECT * FROM jobs WHERE id = ? AND user_id = ?', [id(req), uid(req)]);
  if (!j) return res.status(404).json({ error: 'Job not found' });
  res.json(j);
}));
r.get('/jobs', wrap(async (req, res) => {
  res.json(await query(`SELECT j.id, j.project_id, j.type, j.status, j.progress, j.message, j.updated_at, p.title
    FROM jobs j LEFT JOIN projects p ON p.id = j.project_id WHERE j.user_id = ? ORDER BY j.id DESC LIMIT 30`, [uid(req)]));
}));

/* ---------- composition (HyperFrames HTML) ---------- */
r.get('/projects/:id/composition', wrap(async (req, res) => {
  const p = await requireProject(req, res); if (!p) return;
  const html = await fs.readFile(path.join(P.projectDir(p.id), 'index.html'), 'utf8').catch(() => null);
  res.json({ html });
}));
r.put('/projects/:id/composition', wrap(async (req, res) => {
  const p = await requireProject(req, res); if (!p) return;
  const html = String(req.body.html || '');
  if (!/data-composition-id/.test(html)) return res.status(400).json({ error: 'HTML must contain a data-composition-id root' });
  await fs.mkdir(P.projectDir(p.id), { recursive: true });
  await fs.writeFile(path.join(P.projectDir(p.id), 'index.html'), await hf.vendorGsap(P.projectDir(p.id), html));
  res.json({ ok: true });
}));
r.post('/projects/:id/lint', wrap(async (req, res) => {
  const p = await requireProject(req, res); if (!p) return;
  res.json(await hf.lint(P.projectDir(p.id)));
}));

/* ---------- schedule (autopilot topics) ---------- */
r.get('/schedule', wrap(async (req, res) => res.json(await query('SELECT * FROM schedule WHERE user_id = ? ORDER BY run_at DESC LIMIT 100', [uid(req)]))));
r.post('/schedule', wrap(async (req, res) => {
  const b = req.body || {};
  const topics = (Array.isArray(b.topics) ? b.topics : [b.topic]).map((t) => String(t || '').trim()).filter(Boolean).slice(0, 100);
  if (!topics.length) return res.status(400).json({ error: 'At least one topic is required' });
  const start = b.run_at ? new Date(b.run_at) : new Date();
  const gapMs = Math.max(1, Number(b.every_hours) || 24) * 3600 * 1000;
  for (let i = 0; i < topics.length; i++) {
    await query('INSERT INTO schedule (user_id, topic, format, target_duration, style_preset, run_at, publish_mode) VALUES (?,?,?,?,?,?,?)',
      [uid(req), topics[i], FORMATS[b.format] ? b.format : 'vertical', Number(b.target_duration) || 45, b.style_preset || 'bold', new Date(start.getTime() + i * gapMs),
        b.publish_mode === 'shareNow' ? 'shareNow' : 'addToQueue']);
  }
  res.status(201).json(await query('SELECT * FROM schedule WHERE user_id = ? ORDER BY run_at DESC LIMIT 100', [uid(req)]));
}));
r.delete('/schedule/:id', wrap(async (req, res) => {
  await query('DELETE FROM schedule WHERE id = ? AND user_id = ? AND status = "pending"', [id(req), uid(req)]);
  res.json({ ok: true });
}));

export default r;
