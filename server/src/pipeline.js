// Production pipeline: research → script → media → compose (HyperFrames) → render → publish (Buffer).
import fs from 'node:fs/promises';
import path from 'node:path';
import { query, one, toJson, fromJson, getSettings } from './db.js';
import { config, PROJECTS_DIR, MEDIA_DIR } from './config.js';
import { runAs, currentUserId } from './context.js';
import { loadKeys } from './keys.js';
import { accessFor } from './billing.js';
import * as social from './social.js';
import { getOrCreateKit } from './kit.js';
import * as claude from './services/claude.js';
import * as media from './services/media.js';
import * as photos from './services/photos.js';
import * as hf from './services/hyperframes.js';
import * as buffer from './services/buffer.js';

export const projectDir = (id) => path.join(PROJECTS_DIR, String(id));

export async function getProject(id) {
  const p = await one('SELECT * FROM projects WHERE id = ?', [id]);
  if (!p) return null;
  p.sources = fromJson(p.sources, []);
  p.script = fromJson(p.script, null);
  p.hashtags = fromJson(p.hashtags, []);
  p.auto_publish = Boolean(p.auto_publish);
  return p;
}
export const getScenes = (id) => query('SELECT * FROM scenes WHERE project_id = ? ORDER BY idx', [id]);
const setStatus = (id, status) => query('UPDATE projects SET status = ? WHERE id = ?', [status, id]);

/* ------------------------------ job runner ------------------------------ */
let renderLock = Promise.resolve();
export function withRenderLock(fn) {
  const next = renderLock.then(fn, fn);
  renderLock = next.catch(() => {});
  return next;
}

export async function startJob(projectId, type, fn) {
  const r = await query('INSERT INTO jobs (user_id, project_id, type, status, message) VALUES (?, ?, ?, "queued", "Queued")', [currentUserId(), projectId, type]);
  const jobId = r.insertId;
  let logBuf = '';
  let flushTimer = null;
  const ctx = {
    id: jobId,
    async progress(pct, message) {
      await query('UPDATE jobs SET progress = ?, message = ? WHERE id = ?', [Math.round(pct), message?.slice(0, 500) ?? null, jobId]);
    },
    log(line) {
      logBuf += line.endsWith('\n') ? line : `${line}\n`;
      if (logBuf.length > 200000) logBuf = logBuf.slice(-200000);
      clearTimeout(flushTimer);
      flushTimer = setTimeout(() => query('UPDATE jobs SET log = ? WHERE id = ?', [logBuf, jobId]).catch(() => {}), 500);
    },
  };
  // run in background
  (async () => {
    try {
      await query('UPDATE jobs SET status = "running", message = "Starting" WHERE id = ?', [jobId]);
      await fn(ctx);
      clearTimeout(flushTimer);
      await query('UPDATE jobs SET status = "done", progress = 100, message = "Done", log = ? WHERE id = ?', [logBuf, jobId]);
    } catch (err) {
      console.error(`[job ${jobId} ${type}]`, err);
      clearTimeout(flushTimer);
      await query('UPDATE jobs SET status = "failed", error = ?, log = ? WHERE id = ?', [String(err.message || err).slice(0, 5000), logBuf, jobId]).catch(() => {});
      if (projectId) await setStatus(projectId, 'error').catch(() => {});
    }
  })();
  return one('SELECT * FROM jobs WHERE id = ?', [jobId]);
}

/* -------------------------------- steps -------------------------------- */
export async function stepResearch(projectId, job) {
  const p = await getProject(projectId);
  await setStatus(projectId, 'researching');
  await job.progress(10, 'AI is researching…');
  const { markdown, sources } = await claude.research({ topic: p.topic, audience: p.audience, tone: p.tone });
  await query('UPDATE projects SET research_md = ?, sources = ?, status = "researched" WHERE id = ?', [markdown, toJson(sources), projectId]);
  job.log(`Found ${sources.length} sources`);
}

export async function stepScript(projectId, job) {
  const p = await getProject(projectId);
  await setStatus(projectId, 'scripting');
  await job.progress(10, 'AI is writing the script…');
  const s = await claude.writeScript({ project: p, researchMd: p.research_md });
  await query('DELETE FROM scenes WHERE project_id = ?', [projectId]);
  let i = 0;
  for (const sc of s.scenes) {
    await query(
      'INSERT INTO scenes (project_id, idx, narration, on_screen_text, visual_query, visual_prompt, duration) VALUES (?,?,?,?,?,?,?)',
      [projectId, i++, sc.narration || '', (sc.on_screen_text || '').slice(0, 500), (sc.visual_query || p.topic).slice(0, 500), sc.visual_prompt || null, Number(sc.duration) || 4],
    );
  }
  const hashtags = (s.hashtags || []).map((h) => (h.startsWith('#') ? h : `#${h}`));
  await query('UPDATE projects SET script = ?, title = ?, caption = ?, hashtags = ?, status = "scripted" WHERE id = ?',
    [toJson(s), (s.title || p.title).slice(0, 255), s.caption || '', toJson(hashtags), projectId]);
  job.log(`Script: ${s.scenes.length} scenes`);
}

export async function stepMedia(projectId, job, { sceneIds, reshuffle = false } = {}) {
  const p = await getProject(projectId);
  const settings = await getSettings();
  let scenes = await getScenes(projectId);
  if (!scenes.length) throw new Error('No scenes yet — write the script first');
  if (sceneIds?.length) scenes = scenes.filter((s) => sceneIds.includes(s.id));
  const assets = path.join(projectDir(projectId), 'assets');
  await fs.mkdir(assets, { recursive: true });
  await setStatus(projectId, 'generating');

  const doVoice = settings.voiceover_enabled && media.voiceEnabled();
  let n = 0;
  for (const s of scenes) {
    n++;
    await job.progress((n - 1) / scenes.length * 100, `Scene ${n}/${scenes.length}: generating visuals`);
    let file = `scene-${s.idx}-${Date.now()}.mp4`;
    let dest = path.join(assets, file);
    let result = null;
    const provider = p.media_provider || 'pexels';
    const q = s.visual_query || p.topic;
    const skip = reshuffle ? Math.floor(Date.now() / 1000) : s.idx;
    // Stock photo + slow zoom/pan: used when there's no stock-VIDEO key, or video sources fail
    const photoScene = async () => {
      file = `scene-${s.idx}-${Date.now()}.jpg`;
      dest = path.join(assets, file);
      return photos.fetchScenePhoto({ query: q, format: p.format, dest, skip });
    };
    try {
      if (provider === 'ai') result = await media.generateAiClip({ prompt: s.visual_prompt || s.visual_query, format: p.format, dest });
      else if (media.hasStock()) result = await media.fetchStockClip({ query: q, format: p.format, minDuration: Number(s.duration), dest, skip });
      else result = await photoScene();
    } catch (err) {
      job.log(`Scene ${n}: ${provider === 'ai' ? 'AI video' : 'stock'} failed (${err.message})`);
      try {
        if (provider === 'ai' && media.hasStock()) {
          job.log('  → falling back to stock footage');
          result = await media.fetchStockClip({ query: q, format: p.format, minDuration: Number(s.duration), dest, skip });
        } else {
          job.log('  → using a stock photo with motion instead');
          result = await photoScene();
        }
      } catch (err2) {
        job.log(`  → ${err2.message}; scene will use a branded gradient background`);
        result = null;
      }
    }
    if (result) {
      await query('UPDATE scenes SET media_file = ?, media_source = ?, media_credit = ? WHERE id = ?', [file, result.source, result.credit, s.id]);
    }

    if (doVoice && s.narration) {
      await job.progress((n - 0.5) / scenes.length * 100, `Scene ${n}/${scenes.length}: recording voiceover`);
      const vfile = `voice-${s.idx}-${Date.now()}.mp3`;
      try {
        await media.synthesizeVoice({ text: s.narration, dest: path.join(assets, vfile) });
      } catch (err) {
        job.log(`Scene ${n}: voiceover skipped — ${err.message}`);
        continue;
      }
      const vd = await media.probeDuration(path.join(assets, vfile));
      const duration = vd ? Math.max(Number(s.duration), Math.round((vd + 0.35) * 100) / 100) : s.duration;
      await query('UPDATE scenes SET voice_file = ?, duration = ? WHERE id = ?', [vfile, duration, s.id]);
    }
  }
  await setStatus(projectId, 'media_ready');
}

export async function stepCompose(projectId, job, { instructions, forceTemplate = false } = {}) {
  const p = await getProject(projectId);
  const settings = await getSettings();
  const scenes = await getScenes(projectId);
  if (!scenes.length) throw new Error('No scenes yet');
  await setStatus(projectId, 'editing');
  await job.progress(10, 'Building HyperFrames composition…');
  const dir = projectDir(projectId);
  await fs.mkdir(dir, { recursive: true });

  let html = hf.buildTemplate({ project: p, scenes, brand: settings });
  if (!forceTemplate && settings.ai_motion_design && claude.aiAvailable()) {
    await job.progress(30, 'AI is designing motion graphics…');
    try {
      html = await claude.designComposition({ project: p, scenes: hf.withTimings(scenes), baselineHtml: html, brand: settings, instructions });
      job.log('AI motion design applied');
    } catch (err) {
      job.log(`AI motion design failed, using template: ${err.message}`);
    }
  }
  html = await hf.vendorGsap(dir, html);
  await fs.writeFile(path.join(dir, 'index.html'), html);
  await job.progress(85, 'Linting composition…');
  const l = await hf.lint(dir);
  job.log(l.output || '');
  if (!l.ok) job.log('⚠ Lint reported problems (see above). You can fix them in the code editor.');
  await setStatus(projectId, 'edited');
}

export async function stepRender(projectId, job) {
  const dir = projectDir(projectId);
  try { await fs.access(path.join(dir, 'index.html')); }
  catch { throw new Error('No composition yet — run Edit first'); }
  // re-vendor in case the HTML was hand-edited to use a CDN
  const htmlPath = path.join(dir, 'index.html');
  await fs.writeFile(htmlPath, await hf.vendorGsap(dir, await fs.readFile(htmlPath, 'utf8')));
  await setStatus(projectId, 'rendering');
  await job.progress(5, 'Waiting for render slot…');
  const { fileName, thumb } = await withRenderLock(async () => {
    await job.progress(10, 'HyperFrames is rendering frames…');
    return hf.render(dir, projectId, (s) => job.log(s));
  });
  await query('UPDATE projects SET video_file = ?, thumbnail_file = ?, status = "rendered" WHERE id = ?', [fileName, thumb, projectId]);
}

export async function stepPublish(projectId, job, { channels, accounts, mode = 'addToQueue', dueAt, privacy } = {}) {
  const p = await getProject(projectId);
  if (!p.video_file) throw new Error('Render the video before publishing');
  const settings = await getSettings();
  // nothing chosen (e.g. Autopilot) → use the defaults from the Brand kit page
  const useDefaults = !channels?.length && !accounts?.length;
  const bufferTargets = useDefaults ? settings.default_channels || [] : channels || [];
  const socialTargets = useDefaults ? settings.default_social || [] : accounts || [];
  if (!bufferTargets.length && !socialTargets.length) {
    throw new Error('Choose where to publish: connect accounts on the Social accounts page (or add Buffer channels)');
  }

  const videoUrl = `${config.publicBaseUrl}/media/${p.video_file}`;
  const thumbnailUrl = p.thumbnail_file ? `${config.publicBaseUrl}/media/${p.thumbnail_file}` : null;
  // CC BY (Openverse) photos require a credit; Unsplash asks for one — add them to the post text
  const creditList = [...new Set((await getScenes(projectId))
    .filter((s) => /CC BY|Unsplash/.test(s.media_credit || '')).map((s) => s.media_credit.replace(/^Photo( by)?:? ?/, '')))];
  const credits = creditList.length ? `📷 Photos: ${creditList.join('; ')}` : '';
  const text = [p.caption, (p.hashtags || []).join(' '), credits].filter(Boolean).join('\n\n');
  let total = 0, failed = 0;

  // ---- direct to Instagram / YouTube / LinkedIn
  if (socialTargets.length) {
    await job.progress(5, 'Preparing titles & hashtags…');
    const kit = await getOrCreateKit('project', projectId, p.user_id).catch((e) => { job.log(`Publish kit: ${e.message}`); return null; });
    const item = {
      kind: 'video', file: path.join(MEDIA_DIR, p.video_file), url: videoUrl, title: p.title, privacy,
      isShort: p.format === 'vertical' && p.target_duration <= 180,
      text: social.textsFromKit(kit, { title: p.title, caption: p.caption, hashtags: p.hashtags, credits }),
    };
    await job.progress(15, 'Publishing to your accounts…');
    const results = await social.publishToAccounts(p.user_id, socialTargets, item, { projectId }, (l) => job.log(l));
    total += results.length;
    failed += results.filter((r) => !r.ok).length;
  }

  // ---- via Buffer (optional)
  if (bufferTargets.length) {
    const all = await buffer.listChannels();
    if (/localhost|127\.0\.0\.1/.test(videoUrl)) job.log('⚠ PUBLIC_BASE_URL points to localhost — Buffer cannot download the video. Use a public URL or tunnel.');
    let i = 0;
    for (const channelId of bufferTargets) {
      i++; total++;
      const ch = all.find((c) => c.id === channelId) || { id: channelId };
      await job.progress(50 + (i - 1) / bufferTargets.length * 50, `Sending to ${ch.name || channelId} via Buffer…`);
      try {
        const post = await buffer.createVideoPost({ channelId, text, videoUrl, thumbnailUrl, mode, dueAt });
        await query('INSERT INTO publications (project_id, channel_id, channel_name, service, buffer_post_id, mode, due_at, status) VALUES (?,?,?,?,?,?,?, "sent")',
          [projectId, channelId, ch.name || null, ch.service || null, post.id, mode, post.dueAt ? new Date(post.dueAt) : null]);
        job.log(`✔ Buffer ${ch.service || ''} ${ch.name || channelId}: post ${post.id}`);
      } catch (err) {
        failed++;
        await query('INSERT INTO publications (project_id, channel_id, channel_name, service, mode, status, error) VALUES (?,?,?,?,?, "failed", ?)',
          [projectId, channelId, ch.name || null, ch.service || null, mode, err.message]);
        job.log(`✖ Buffer ${ch.name || channelId}: ${err.message}`);
      }
    }
  }
  if (total && failed === total) throw new Error('Publishing failed everywhere — open the log to see why');
  await setStatus(projectId, 'published');
}

/** One click: everything, end to end. */
export async function autopilot(projectId, job, opts = {}) {
  const steps = [
    ['Research', stepResearch], ['Script', stepScript], ['Generate media', stepMedia],
    ['Edit (HyperFrames)', stepCompose], ['Render', stepRender],
  ];
  const p = await getProject(projectId);
  if (opts.publish ?? p.auto_publish) steps.push(['Publish', (id, j) => stepPublish(id, j, opts)]);
  for (let i = 0; i < steps.length; i++) {
    const [label, fn] = steps[i];
    const base = (i / steps.length) * 100;
    const scale = 100 / steps.length;
    job.log(`── ${label} ──`);
    await job.progress(base, label);
    await fn(projectId, {
      ...job,
      progress: (pct, msg) => job.progress(base + (pct / 100) * scale, `${label}: ${msg || ''}`),
    });
  }
}

/* ----------------------------- scheduler ----------------------------- */
export function startScheduler() {
  const tick = async () => {
    try {
      const due = await query('SELECT * FROM schedule WHERE status = "pending" AND run_at <= NOW() ORDER BY run_at LIMIT 3');
      for (const item of due) {
        await query('UPDATE schedule SET status = "running" WHERE id = ?', [item.id]);
        const user = await one('SELECT id, email, name, is_admin, trial_ends_at, status FROM users WHERE id = ?', [item.user_id]);
        if (!user) continue;
        if (user.status === 'suspended') { await query('UPDATE schedule SET status = "failed", error = "Account suspended" WHERE id = ?', [item.id]); continue; }
        user.is_admin = Boolean(user.is_admin) || config.adminEmails.includes(user.email.toLowerCase());
        const access = await accessFor(user);
        if (!access.active) {
          await query('UPDATE schedule SET status = "failed", error = ? WHERE id = ?', ['Subscription inactive — renew on the Billing page', item.id]);
          continue;
        }
        // run everything for this item with THIS customer's keys
        await runAs({ userId: user.id, keys: await loadKeys(user.id) }, () => runScheduled(item));
      }
    } catch (e) {
      if (e.code !== 'ECONNREFUSED') console.error('[scheduler]', e.message);
    }
  };
  async function runScheduled(item) {
    const settings = await getSettings();
    const r = await query(
      'INSERT INTO projects (user_id, title, topic, format, target_duration, style_preset, media_provider, auto_publish) VALUES (?,?,?,?,?,?,?,1)',
      [item.user_id, item.topic.slice(0, 255), item.topic, item.format, item.target_duration, item.style_preset, settings.default_media_provider],
    );
    const pid = r.insertId;
    await query('UPDATE schedule SET project_id = ? WHERE id = ?', [pid, item.id]);
    const job = await startJob(pid, 'autopilot', async (j) => {
      try {
        await autopilot(pid, j, { publish: true, mode: item.publish_mode });
        await query('UPDATE schedule SET status = "done" WHERE id = ?', [item.id]);
      } catch (e) {
        await query('UPDATE schedule SET status = "failed", error = ? WHERE id = ?', [e.message, item.id]);
        throw e;
      }
    });
    console.log(`[scheduler] started autopilot job ${job.id} for user ${item.user_id}: "${item.topic}"`);
  }
  setInterval(tick, 60 * 1000);
  setTimeout(tick, 5000);
}
