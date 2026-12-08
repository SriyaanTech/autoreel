// "Publish kit": one AI call writes everything needed to post a video/poster on each network —
// YouTube title/description/tags, Instagram caption + hashtags, LinkedIn post — plus alternative hook titles.
import { Router } from 'express';
import { query, one, toJson, fromJson } from './db.js';
import * as claude from './services/claude.js';

const clip = (s, n) => String(s || '').trim().slice(0, n);
// engagement-bait tags that platforms down-rank — never let them through, whatever the AI says
const BANNED = new Set(['follow4follow', 'followforfollow', 'f4f', 'like4like', 'likeforlike', 'l4l', 'followback', 'followme',
  'tagsforlikes', 'likes4likes', 'spam4spam', 'sub4sub', 'instalike', 'likeback', 'followers', 'likes']);
const tag = (h) => {
  const t = String(h || '').replace(/[^\p{L}\p{N}_]/gu, '');
  return t && !BANNED.has(t.toLowerCase()) ? `#${t}` : '';
};

/** Normalises whatever the AI returned into safe lengths for each network. */
export function cleanKit(d = {}) {
  const yt = d.youtube || {}, ig = d.instagram || {}, li = d.linkedin || {};
  const ytTags = (Array.isArray(yt.tags) ? yt.tags : []).map((t) => String(t).replace(/^#/, '').trim()).filter((t) => t && !BANNED.has(t.toLowerCase()));
  // YouTube allows 500 characters of tags in total
  const tags = [];
  let total = 0;
  for (const t of ytTags) { if (total + t.length + 1 > 480) break; tags.push(t); total += t.length + 1; }
  const igTags = [...new Set((Array.isArray(ig.hashtags) ? ig.hashtags : []).map(tag).filter(Boolean))].slice(0, 30); // Instagram max 30
  const liTags = [...new Set((Array.isArray(li.hashtags) ? li.hashtags : []).map(tag).filter(Boolean))].slice(0, 5);
  return {
    titles: (Array.isArray(d.titles) ? d.titles : []).map((t) => clip(t, 100)).filter(Boolean).slice(0, 5),
    youtube: { title: clip(yt.title, 100), description: clip(yt.description, 4800), tags },
    instagram: { caption: clip(ig.caption, 1900), hashtags: igTags },
    linkedin: { text: clip(li.text, 2800), hashtags: liTags },
    generatedAt: d.generatedAt || new Date().toISOString(),
  };
}

export async function generateKit({ kind, title, topic, details }) {
  const isClaude = claude.aiProvider() === 'claude';
  const text = await claude.ask({
    system: 'You are a social media growth strategist for short-form video and graphic posts. You write scroll-stopping titles, ' +
      'platform-native captions and well-researched hashtags. Mix broad, niche and community hashtags; never use banned or spammy tags ' +
      '(#follow4follow, #like4like). Keep every fact exactly as given. Output JSON only.',
    prompt:
      `Create a complete publishing kit for this ${kind === 'poster' ? 'image post (poster)' : 'short video'}.\n` +
      `Working title: ${title || '(none)'}\nTopic: ${topic}\nContent:\n${String(details || '').slice(0, 6000)}\n\n` +
      'Return ONLY this JSON:\n{\n' +
      '  "titles": ["5 alternative hook titles, max 70 chars each, curiosity-driven, no clickbait lies"],\n' +
      `  "youtube": { "title": "best title, max 90 chars${kind === 'poster' ? '' : ', include 1-2 search keywords'}", "description": "3 short paragraphs: hook, value, call to action; then a line with 3 hashtags", "tags": ["10-15 search keywords/phrases, no #"] },\n` +
      '  "instagram": { "caption": "hook in first line, 2-4 short lines, emoji where natural, call to action (save/share/follow); no hashtags here", "hashtags": ["20-25 hashtags: ~5 big, ~10 mid-size, ~8 niche/local"] },\n' +
      '  "linkedin": { "text": "professional post: insight-led hook, 3-5 short paragraphs or bullets, question at the end; no hashtags here", "hashtags": ["3-5 professional hashtags"] }\n}' +
      (isClaude ? '\nIf you can, consider which hashtags are currently popular for this topic.' : ''),
    maxTokens: 3000,
  });
  return cleanKit(claude.extractJson(text));
}

/* ---------------- routes: /api/kit/:kind/:id ---------------- */
async function loadTarget(kind, id, userId) {
  if (kind === 'project') {
    const p = await one('SELECT * FROM projects WHERE id = ? AND user_id = ?', [id, userId]);
    if (!p) return null;
    const scenes = await query('SELECT narration, on_screen_text FROM scenes WHERE project_id = ? ORDER BY idx', [id]);
    return {
      table: 'projects', row: p, title: p.title, topic: p.topic,
      details: [p.caption, ...scenes.map((s) => `- ${s.on_screen_text}: ${s.narration}`), (p.research_md || '').slice(0, 2000)].filter(Boolean).join('\n'),
    };
  }
  if (kind === 'poster') {
    const p = await one('SELECT * FROM posters WHERE id = ? AND user_id = ?', [id, userId]);
    if (!p) return null;
    return {
      table: 'posters', row: p, title: p.headline, topic: p.prompt,
      details: [p.headline, p.subheadline, ...fromJson(p.points, []), p.cta, p.footer, p.caption].filter(Boolean).join('\n'),
    };
  }
  return null;
}

export async function getOrCreateKit(kind, id, userId) {
  const t = await loadTarget(kind, id, userId);
  if (!t) return null;
  const existing = fromJson(t.row.publish_kit, null);
  if (existing) return existing;
  if (!claude.aiAvailable()) return null;
  const kit = await generateKit({ kind: kind === 'poster' ? 'poster' : 'video', title: t.title, topic: t.topic, details: t.details });
  await query(`UPDATE ${t.table} SET publish_kit = ? WHERE id = ?`, [toJson(kit), id]);
  return kit;
}

export function kitRouter() {
  const r = Router();
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  const valid = (req, res) => {
    if (!['project', 'poster'].includes(req.params.kind)) { res.status(404).json({ error: 'Not found' }); return false; }
    return true;
  };

  r.get('/:kind/:id', wrap(async (req, res) => {
    if (!valid(req, res)) return;
    const t = await loadTarget(req.params.kind, Number(req.params.id), req.user.id);
    if (!t) return res.status(404).json({ error: 'Not found' });
    res.json({ kit: fromJson(t.row.publish_kit, null) });
  }));

  // (Re)generate with AI
  r.post('/:kind/:id', wrap(async (req, res) => {
    if (!valid(req, res)) return;
    const t = await loadTarget(req.params.kind, Number(req.params.id), req.user.id);
    if (!t) return res.status(404).json({ error: 'Not found' });
    if (!claude.aiAvailable()) return res.status(400).json({ error: 'Add an AI key on the API keys page to generate titles and hashtags' });
    const kit = await generateKit({ kind: req.params.kind === 'poster' ? 'poster' : 'video', title: t.title, topic: t.topic, details: t.details });
    await query(`UPDATE ${t.table} SET publish_kit = ? WHERE id = ?`, [toJson(kit), t.row.id]);
    res.json({ kit });
  }));

  // Save manual edits
  r.put('/:kind/:id', wrap(async (req, res) => {
    if (!valid(req, res)) return;
    const t = await loadTarget(req.params.kind, Number(req.params.id), req.user.id);
    if (!t) return res.status(404).json({ error: 'Not found' });
    const kit = cleanKit({ ...(req.body?.kit || {}), generatedAt: fromJson(t.row.publish_kit, {})?.generatedAt });
    await query(`UPDATE ${t.table} SET publish_kit = ? WHERE id = ?`, [toJson(kit), t.row.id]);
    res.json({ kit });
  }));

  return r;
}
