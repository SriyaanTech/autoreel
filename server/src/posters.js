// Poster generator: AI writes the copy → background from stock photos or an AI image model →
// branded HTML template → PNG via `hyperframes snapshot` (same headless-Chrome engine as the videos).
import { Router } from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config, POSTERS_DIR, MEDIA_DIR, USERS_DIR } from './config.js';
import { query, one, toJson, fromJson, getSettings } from './db.js';
import { randomName } from './security.js';
import { userKeys } from './context.js';
import * as claude from './services/claude.js';
import * as hf from './services/hyperframes.js';
import * as buffer from './services/buffer.js';
import { download } from './services/media.js';
import { pixabayGet } from './services/pixabay.js';
import * as photos from './services/photos.js';
import { publishToAccounts, textsFromKit } from './social.js';
import { getOrCreateKit } from './kit.js';
import { withRenderLock } from './pipeline.js';

export const SIZES = {
  post: { w: 1080, h: 1350, label: 'Instagram / Facebook post (4:5)', orient: 'vertical', aspect: '4:5' },
  square: { w: 1080, h: 1080, label: 'Square post (1:1)', orient: 'all', aspect: '1:1' },
  story: { w: 1080, h: 1920, label: 'Story / Reel cover (9:16)', orient: 'vertical', aspect: '9:16' },
  landscape: { w: 1920, h: 1080, label: 'YouTube thumbnail / X / LinkedIn (16:9)', orient: 'horizontal', aspect: '16:9' },
  a4: { w: 1240, h: 1754, label: 'A4 print flyer', orient: 'vertical', aspect: '3:4' },
};
export const TEMPLATES = {
  bold: 'Bold — full-bleed photo, huge headline, highlight bar',
  split: 'Split — photo on top, solid brand panel below',
  minimal: 'Minimal — light, framed photo, elegant type',
  gradient: 'Gradient — brand colours, works without a photo',
};
const SNAPSHOT_CMD = process.env.HYPERFRAMES_SNAPSHOT_CMD || 'npx -y hyperframes snapshot . --at 0.5 --no-end --keep --output "{out}"';

export const posterDir = (id) => path.join(POSTERS_DIR, String(id));
const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export async function getPoster(id, userId) {
  const p = await one('SELECT * FROM posters WHERE id = ? AND user_id = ?', [id, userId]);
  if (!p) return null;
  p.points = fromJson(p.points, []);
  p.hashtags = fromJson(p.hashtags, []);
  p.imageUrl = p.image_file ? `/media/${p.image_file}` : null;
  return p;
}
const setStatus = (id, status, error = null) => query('UPDATE posters SET status = ?, error = ? WHERE id = ?', [status, error, id]);

/* ------------------------------ 1. copy ------------------------------ */
async function writeCopy({ prompt, size }) {
  const text = await claude.ask({
    system: 'You are a senior advertising copywriter and art director. You write short, punchy poster copy. Output JSON only.',
    prompt:
      `Create poster copy for: "${prompt}".\nFormat: ${SIZES[size].label}.\n` +
      'Return ONLY JSON:\n{\n  "headline": "max 7 words, the hook",\n  "subheadline": "max 16 words",\n' +
      '  "points": ["up to 3 very short benefit/detail lines, max 5 words each (can be empty)"],\n' +
      '  "cta": "max 4 words call to action",\n  "footer": "short line for date/place/website if the request mentions one, else empty",\n' +
      '  "image_query": "2-4 word stock photo search with concrete nouns",\n' +
      '  "image_prompt": "one-sentence photographic scene for an AI image model; NO text or letters in the image",\n' +
      '  "caption": "social media caption <= 250 chars with a call to action",\n  "hashtags": ["#tag"]\n}\n' +
      'Keep any facts, names, dates, prices or places from the request exactly as given. Never invent prices or dates.',
    maxTokens: 1200,
  });
  const d = claude.extractJson(text);
  return {
    headline: String(d.headline || prompt).slice(0, 120),
    subheadline: String(d.subheadline || '').slice(0, 300),
    points: (Array.isArray(d.points) ? d.points : []).map((x) => String(x).slice(0, 80)).filter(Boolean).slice(0, 3),
    cta: String(d.cta || '').slice(0, 60),
    footer: String(d.footer || '').slice(0, 120),
    image_query: String(d.image_query || prompt).slice(0, 120),
    image_prompt: String(d.image_prompt || prompt).slice(0, 800),
    caption: String(d.caption || '').slice(0, 1000),
    hashtags: (Array.isArray(d.hashtags) ? d.hashtags : []).map((h) => (String(h).startsWith('#') ? String(h) : `#${h}`)).slice(0, 15),
  };
}

/* --------------------------- 2. background --------------------------- */
async function stockPhoto(queryText, size, pick = 0) {
  const s = SIZES[size];
  if (config.pixabayKey) {
    // errors (bad key, rate limit) are thrown so the poster shows the real reason; only "no results" broadens the search
    const data = await pixabayGet('/api/', {
      q: queryText.slice(0, 100), image_type: 'photo', orientation: s.orient, safesearch: 'true', per_page: 20, min_width: 1000,
    }, config.pixabayKey);
    const hits = data.hits || [];
    if (hits.length) {
      const h = hits[pick % hits.length];
      return { url: h.largeImageURL || h.webformatURL, credit: `Photo by ${h.user} on Pixabay` };
    }
  }
  if (config.pexelsKey) {
    const orient = s.orient === 'vertical' ? 'portrait' : s.orient === 'horizontal' ? 'landscape' : 'square';
    const res = await fetch(`https://api.pexels.com/v1/search?query=${encodeURIComponent(queryText)}&orientation=${orient}&per_page=15`, { headers: { Authorization: config.pexelsKey } });
    if (res.ok) {
      const photos = (await res.json()).photos || [];
      if (photos.length) {
        const p = photos[pick % photos.length];
        return { url: p.src?.large2x || p.src?.original, credit: `Photo by ${p.photographer} on Pexels` };
      }
    }
  }
  // free fallbacks: Unsplash (if the customer saved a key) then Openverse (no key needed)
  const found = await photos.searchPhotos(queryText, s.orient, 1);
  if (found.length) { const item = found[pick % found.length]; return { url: item.url, credit: item.credit, item }; }
  const words = queryText.split(/\s+/);
  if (words.length > 1) return stockPhoto(words.slice(0, -1).join(' '), size, pick);
  return null;
}

async function cloudflareImage(prompt, dest) {
  const { accountId, token, imageModel } = config.cloudflare;
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${imageModel}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: prompt.slice(0, 2000), steps: 6 }),
  });
  const d = await res.json().catch(() => ({}));
  const b64 = d.result?.image || d.image;
  if (!res.ok || !b64) throw new Error(`Cloudflare AI image failed: ${d.errors?.[0]?.message || res.status}`);
  await fs.writeFile(dest, Buffer.from(b64, 'base64'));
  return { credit: 'AI image (Cloudflare Workers AI · FLUX)' };
}

let imageModelOverride = null; // set when Google retires the configured image model and names a replacement
async function geminiImage(prompt, size, dest, retried = false) {
  const key = config.llm.apiKey;
  const model = imageModelOverride || config.geminiImageModel;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const body = (withAspect) => JSON.stringify({
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: { responseModalities: ['TEXT', 'IMAGE'], ...(withAspect ? { imageConfig: { aspectRatio: SIZES[size].aspect } } : {}) },
  });
  const call = (withAspect) => fetch(url, { method: 'POST', headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' }, body: body(withAspect) });
  let res = await call(true);
  if (res.status === 400) res = await call(false); // older models don't accept imageConfig
  const raw = await res.json().catch(() => ({}));
  const d = Array.isArray(raw) ? raw[0] || {} : raw;
  if (!res.ok && !retried && res.status === 404) {
    const next = claude.suggestedModel(d.error?.message, model);
    if (next) { imageModelOverride = next; return geminiImage(prompt, size, dest, true); }
  }
  if (!res.ok) throw new Error(`Gemini image failed: ${d.error?.message || res.status}${res.status === 429 ? ' (quota — image generation may need a paid Gemini plan)' : ''}`);
  const part = (d.candidates?.[0]?.content?.parts || []).find((p) => p.inlineData?.data || p.inline_data?.data);
  const data = part?.inlineData?.data || part?.inline_data?.data;
  if (!data) throw new Error('Gemini returned no image');
  await fs.writeFile(dest, Buffer.from(data, 'base64'));
  return { credit: `AI image (Google ${model})` };
}

/** Puts a background image into the poster folder. source: stock | ai | none */
async function makeBackground(poster, source, log = () => {}, pick = poster.id % 7) {
  const dir = posterDir(poster.id);
  await fs.mkdir(dir, { recursive: true });
  if (source === 'none') return { file: null, credit: null };
  const file = `bg-${randomName(6)}.jpg`;
  const dest = path.join(dir, file);

  if (source === 'ai') {
    const prompt = `${poster.image_prompt || poster.prompt}. Professional advertising photograph, dramatic lighting, high detail, ` +
      'clean negative space for a headline, absolutely no text, no letters, no logos, no watermark.';
    const k = userKeys();
    const tries = [];
    if (config.cloudflare.accountId && config.cloudflare.token) tries.push(() => cloudflareImage(prompt, dest));
    if (k.ai_provider === 'gemini' && config.llm.apiKey) tries.push(() => geminiImage(prompt, poster.size, dest));
    for (const t of tries) {
      try { const r = await t(); return { file, credit: r.credit }; }
      catch (e) { log(e.message); }
    }
    log(tries.length ? 'AI image failed — using a stock photo instead' : 'No AI image key saved — using a stock photo instead');
  }
  let photo = null;
  try { photo = await stockPhoto(poster.image_query || poster.prompt, poster.size, pick); }
  catch (e) { log(e.message); }
  if (!photo) {
    log('No stock photo found this time — used brand colours (try other search words and click “New stock photo”)');
    return { file: null, credit: null };
  }
  if (photo.item) await photos.downloadPhoto(photo.item, dest); else await download(photo.url, dest);
  return { file, credit: photo.credit };
}

/* ---------------------------- 3. template ---------------------------- */
function headlineSize(text, W, factor = 1) {
  const n = String(text || '').length;
  const r = n <= 10 ? 0.14 : n <= 18 ? 0.115 : n <= 28 ? 0.095 : n <= 40 ? 0.08 : 0.065;
  return Math.round(W * r * factor);
}

export function buildPosterHtml(p, brand, { hasLogo }) {
  const { w: W, h: H } = SIZES[p.size] || SIZES.post;
  const P = brand.brand_primary || '#FFD400';
  const S = brand.brand_secondary || '#111111';
  const font = brand.brand_font || 'Inter';
  const short = Math.min(W, H);
  const pad = Math.round(short * 0.075);
  const landscape = W > H;
  const hs = headlineSize(p.headline, landscape ? W * 0.62 : W);
  const sub = Math.round(short * 0.036);
  const bg = p.bg_file ? `url('${esc(p.bg_file)}')` : 'none';
  const points = (p.points || []).filter(Boolean);
  const logo = hasLogo ? '<img class="logo" src="logo.png" alt="">' : (brand.brand_name ? `<div class="brandname">${esc(brand.brand_name)}</div>` : '');
  const t = p.template in TEMPLATES ? p.template : 'bold';
  const top = pad + (logo ? Math.round(short * 0.13) : 0); // keep text clear of the logo

  const common = `
    *{box-sizing:border-box;margin:0;padding:0}
    html,body{background:#000}
    #stage{position:relative;width:${W}px;height:${H}px;overflow:hidden;font-family:"${font}",system-ui,sans-serif;color:#fff;-webkit-font-smoothing:antialiased}
    .bgimg{position:absolute;inset:0;background:${bg} center/cover no-repeat}
    .logo{max-height:${Math.round(short * 0.075)}px;max-width:${Math.round(W * 0.35)}px;object-fit:contain}
    .brandname{font-weight:800;font-size:${Math.round(short * 0.032)}px;letter-spacing:.08em;text-transform:uppercase}
    .h{font-weight:900;line-height:.98;letter-spacing:-.02em;font-size:${hs}px}
    .sub{font-size:${sub}px;line-height:1.3;font-weight:500;opacity:.92;max-width:92%}
    .pts{display:flex;flex-wrap:wrap;gap:${Math.round(short * 0.014)}px}
    .pt{font-size:${Math.round(sub * 0.82)}px;font-weight:700;padding:.45em .9em;border-radius:999px}
    .cta{display:inline-block;font-weight:900;font-size:${Math.round(sub * 1.05)}px;padding:.6em 1.4em;border-radius:999px;letter-spacing:.01em}
    .foot{font-size:${Math.round(sub * 0.8)}px;font-weight:600;opacity:.85;letter-spacing:.04em}
    .inner{display:flex;flex-direction:column;gap:${Math.round(short * 0.026)}px;width:100%}
    .credit{position:absolute;right:${Math.round(pad / 2)}px;bottom:${Math.round(pad / 3)}px;font-size:${Math.max(11, Math.round(short * 0.011))}px;opacity:.55;color:inherit}`;

  const ptsHtml = (cls = '') => (points.length ? `<div class="pts">${points.map((x) => `<span class="pt ${cls}">${esc(x)}</span>`).join('')}</div>` : '');
  const ctaHtml = p.cta ? `<div><span class="cta">${esc(p.cta)}</span></div>` : '';
  const footHtml = p.footer ? `<div class="foot">${esc(p.footer)}</div>` : '';
  const credit = p.bg_credit ? `<div class="credit">${esc(p.bg_credit)}</div>` : '';

  let css = '', body = '';
  if (t === 'bold') {
    css = `
      .shade{position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,.35) 0%,rgba(0,0,0,0) 28%,rgba(0,0,0,.25) 45%,rgba(0,0,0,.88) 100%)}
      ${p.bg_file ? '' : `.bgimg{background:radial-gradient(circle at 80% 10%,${P}66,transparent 55%),linear-gradient(160deg,${S},#000)}`}
      .top{position:absolute;left:${pad}px;right:${pad}px;top:${pad}px;display:flex;justify-content:space-between;align-items:center}
      .bottom{position:absolute;left:${pad}px;right:${pad}px;top:${pad + Math.round(short * 0.14)}px;bottom:${pad}px;display:flex;flex-direction:column;justify-content:flex-end}
      .bar{width:${Math.round(short * 0.12)}px;height:${Math.round(short * 0.014)}px;background:${P};border-radius:99px}
      .h{text-transform:uppercase;text-shadow:0 4px 30px rgba(0,0,0,.35)}
      .h .k{color:${P}}
      .pt{background:rgba(255,255,255,.14);border:1px solid rgba(255,255,255,.28);backdrop-filter:blur(6px)}
      .cta{background:${P};color:${S};box-shadow:0 14px 40px rgba(0,0,0,.35)}`;
    body = `<div class="bgimg"></div><div class="shade"></div>
      <div class="top">${logo}<div></div></div>
      <div class="bottom box"><div class="inner"><div class="bar"></div><h1 class="h fit">${highlightLastWord(p.headline)}</h1>
        ${p.subheadline ? `<p class="sub">${esc(p.subheadline)}</p>` : ''}${ptsHtml()}${ctaHtml}${footHtml}</div></div>`;
  } else if (t === 'split') {
    const imgFrac = landscape ? 0.5 : 0.56;
    css = `
      #stage{background:${S}}
      .bgimg{${landscape ? `right:auto;width:${Math.round(W * imgFrac)}px` : `bottom:auto;height:${Math.round(H * imgFrac)}px`}}
      ${p.bg_file ? '' : `.bgimg{background:linear-gradient(135deg,${P},${S})}`}
      .panel{position:absolute;${landscape ? `top:0;bottom:0;right:0;width:${Math.round(W * (1 - imgFrac))}px` : `left:0;right:0;bottom:0;height:${Math.round(H * (1 - imgFrac))}px`};
        padding:${pad + Math.round(short * 0.025)}px ${pad}px ${pad}px;display:flex;flex-direction:column;justify-content:center;background:${S}}
      .tab{position:absolute;${landscape ? `left:${Math.round(W * imgFrac) - Math.round(short * 0.02)}px;top:${pad}px;width:${Math.round(short * 0.04)}px;height:${Math.round(short * 0.2)}px`
        : `top:${Math.round(H * imgFrac) - Math.round(short * 0.02)}px;left:${pad}px;height:${Math.round(short * 0.04)}px;width:${Math.round(short * 0.2)}px`};background:${P};border-radius:6px}
      .h{color:#fff}.h .k{color:${P}}
      .pt{background:${P}22;color:#fff;border:1px solid ${P}66}
      .cta{background:${P};color:${S}}
      .logowrap{position:absolute;top:${pad}px;left:${pad}px;padding:.5em .8em;border-radius:12px;background:rgba(0,0,0,.35)}`;
    body = `<div class="bgimg"></div>${logo ? `<div class="logowrap">${logo}</div>` : ''}<div class="panel box"><div class="inner">
      <h1 class="h fit">${highlightLastWord(p.headline)}</h1>${p.subheadline ? `<p class="sub">${esc(p.subheadline)}</p>` : ''}
      ${ptsHtml()}${ctaHtml}${footHtml}</div></div><div class="tab"></div>`;
  } else if (t === 'minimal') {
    const frameH = landscape ? H - pad * 2 : Math.round(H * 0.5);
    css = `
      #stage{background:#f5f3ee;color:#16151a}
      .frame{position:absolute;${landscape ? `top:${pad}px;bottom:${pad}px;right:${pad}px;width:${Math.round(W * 0.46)}px` : `top:${pad}px;left:${pad}px;right:${pad}px;height:${frameH}px`};
        border-radius:${Math.round(short * 0.03)}px;overflow:hidden;background:${p.bg_file ? bg : `linear-gradient(135deg,${P},${S})`} center/cover no-repeat}
      .copy{position:absolute;${landscape ? `top:${top}px;bottom:${pad}px;left:${pad}px;width:${Math.round(W * 0.42)}px` : `left:${pad}px;right:${pad}px;bottom:${pad}px;top:${frameH + pad * 2}px`};
        display:flex;flex-direction:column;justify-content:center}
      .h{font-weight:800;letter-spacing:-.03em;color:#16151a}.h .k{color:${S === '#111111' ? P : S};}
      .line{width:${Math.round(short * 0.08)}px;height:4px;background:${P}}
      .sub{color:#4a4852}.pt{background:#fff;color:#16151a;border:1px solid #e2ded5}
      .cta{background:transparent;color:#16151a;border:3px solid #16151a}
      .brandname{color:#16151a}.credit{color:#16151a}
      .lg{position:absolute;${landscape ? `left:${pad}px;top:${pad}px` : `right:${pad + 16}px;top:${pad + 16}px;padding:.4em .7em;background:rgba(255,255,255,.85);border-radius:10px`}}`;
    body = `<div class="frame"></div>${logo ? `<div class="lg">${logo}</div>` : ''}<div class="copy box"><div class="inner"><div class="line"></div>
      <h1 class="h fit">${highlightLastWord(p.headline)}</h1>${p.subheadline ? `<p class="sub">${esc(p.subheadline)}</p>` : ''}
      ${ptsHtml()}${ctaHtml}${footHtml}</div></div>`;
  } else {
    const circle = Math.round(short * 0.46);
    css = `
      #stage{background:${S}}
      .g1{position:absolute;width:${Math.round(short * 1.1)}px;height:${Math.round(short * 1.1)}px;border-radius:50%;background:radial-gradient(circle,${P}cc,transparent 65%);top:-${Math.round(short * 0.35)}px;right:-${Math.round(short * 0.35)}px}
      .g2{position:absolute;width:${Math.round(short * 0.9)}px;height:${Math.round(short * 0.9)}px;border-radius:50%;background:radial-gradient(circle,${P}55,transparent 65%);bottom:-${Math.round(short * 0.3)}px;left:-${Math.round(short * 0.3)}px}
      .grain{position:absolute;inset:0;background:repeating-linear-gradient(45deg,rgba(255,255,255,.025) 0 2px,transparent 2px 6px)}
      .photo{position:absolute;width:${circle}px;height:${circle}px;border-radius:50%;${landscape ? `right:${pad * 2}px;top:${Math.round((H - circle) / 2)}px` : `right:${pad}px;top:${pad * 2}px`};
        background:${bg} center/cover no-repeat;border:${Math.round(short * 0.012)}px solid ${P};box-shadow:0 30px 80px rgba(0,0,0,.45)}
      .copy{position:absolute;left:${pad}px;${landscape ? `top:${top}px;bottom:${pad}px;width:${Math.round(W * 0.52)}px;justify-content:center` : `right:${pad}px;bottom:${pad}px;top:${p.bg_file ? pad * 3 + circle : top}px;justify-content:flex-end`};
        display:flex;flex-direction:column}
      .h .k{background:${P};color:${S};padding:0 .12em;border-radius:.08em}
      .pt{border:2px solid ${P};color:#fff}
      .cta{background:#fff;color:${S}}
      .lg{position:absolute;left:${pad}px;top:${pad}px}`;
    body = `<div class="g1"></div><div class="g2"></div><div class="grain"></div>${p.bg_file ? '<div class="photo"></div>' : ''}
      ${logo ? `<div class="lg">${logo}</div>` : ''}<div class="copy box"><div class="inner"><h1 class="h fit">${highlightLastWord(p.headline)}</h1>
      ${p.subheadline ? `<p class="sub">${esc(p.subheadline)}</p>` : ''}${ptsHtml()}${ctaHtml}${footHtml}</div></div>`;
  }

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(p.headline)}</title>
<link href="https://fonts.googleapis.com/css2?family=${encodeURIComponent(font)}:wght@500;700;800;900&display=swap" rel="stylesheet">
<style>${common}${css}</style></head>
<body>
<div id="stage" data-composition-id="main" data-start="0" data-width="${W}" data-height="${H}" data-fps="30" data-duration="1">
  ${body}
  ${credit}
</div>
<script src="gsap.min.js"></script>
<script>
  // Make the whole text block fit its area: shrink headline → subheadline → drop chips (deterministic, before capture)
  function fit(){ document.querySelectorAll('.box').forEach(function(box){
    var inner = box.querySelector('.inner'); if (!inner) return;
    var cs = getComputedStyle(box), max = box.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    var h = inner.querySelector('.fit'), sub = inner.querySelector('.sub'), pts = inner.querySelector('.pts'), g = 0;
    var hs = parseFloat(getComputedStyle(h).fontSize), ss = sub ? parseFloat(getComputedStyle(sub).fontSize) : 0;
    var minH = ${Math.round(short * 0.05)}, minS = ${Math.round(short * 0.024)};
    while (h.scrollWidth > inner.clientWidth + 2 && hs > 24 && g++ < 300) { hs -= 2; h.style.fontSize = hs + 'px'; }
    while (inner.offsetHeight > max && g++ < 600) {
      if (hs > minH) { hs -= 2; h.style.fontSize = hs + 'px'; }
      else if (sub && ss > minS) { ss -= 1; sub.style.fontSize = ss + 'px'; }
      else if (pts && pts.style.display !== 'none') { pts.style.display = 'none'; }
      else break;
    }
  }); }
  fit(); if (document.fonts && document.fonts.ready) document.fonts.ready.then(fit);
  window.__timelines = window.__timelines || {};
  window.__timelines["main"] = gsap.timeline({ paused: true });
</script>
</body></html>`;
}

function highlightLastWord(text) {
  const words = String(text || '').trim().split(/\s+/);
  if (words.length < 2) return esc(text);
  const last = words.pop();
  return `${esc(words.join(' '))} <span class="k">${esc(last)}</span>`;
}

/* ------------------------------ 4. render ------------------------------ */
async function renderPoster(id, userId) {
  const p = await getPoster(id, userId);
  const brand = await getSettings(userId);
  const dir = posterDir(id);
  await fs.mkdir(dir, { recursive: true });
  let hasLogo = false;
  if (brand.has_logo) {
    try { await fs.copyFile(path.join(USERS_DIR, String(userId), 'logo.png'), path.join(dir, 'logo.png')); hasLogo = true; } catch { /* no logo */ }
  }
  const html = await hf.vendorGsap(dir, buildPosterHtml(p, brand, { hasLogo }));
  await fs.writeFile(path.join(dir, 'index.html'), html);

  const outDir = path.join(dir, 'snap');
  await fs.rm(outDir, { recursive: true, force: true });
  await withRenderLock(() => hf.runShell(SNAPSHOT_CMD.replaceAll('{out}', 'snap'), dir, null, 5 * 60 * 1000));
  const files = (await fs.readdir(outDir).catch(() => [])).filter((f) => f.endsWith('.png'));
  if (!files.length) throw new Error('Snapshot produced no PNG — check HYPERFRAMES_SNAPSHOT_CMD');
  const name = `p${id}-${randomName()}.png`;
  await fs.mkdir(MEDIA_DIR, { recursive: true });
  await fs.copyFile(path.join(outDir, files[0]), path.join(MEDIA_DIR, name));
  // Instagram only accepts JPEG, so keep a high-quality JPEG twin next to the PNG
  await hf.runShell(`ffmpeg -y -loglevel error -i "${name}" -q:v 2 "${name.replace(/\.png$/, '.jpg')}"`, MEDIA_DIR, null, 60000).catch(() => {});
  if (p.image_file) {
    await fs.rm(path.join(MEDIA_DIR, p.image_file), { force: true });
    await fs.rm(path.join(MEDIA_DIR, p.image_file.replace(/\.png$/, '.jpg')), { force: true });
  }
  await query('UPDATE posters SET image_file = ? WHERE id = ?', [name, id]);
}

/** Runs poster work in the background (inherits the request's user/key context). */
function background(ids, fn) {
  (async () => {
    for (const id of ids) {
      // keep any fallback notes (e.g. "AI image failed — used a stock photo") visible as a warning
      try { await fn(id); await query("UPDATE posters SET status = 'ready' WHERE id = ?", [id]); }
      catch (e) { console.error(`[poster ${id}]`, e.message); await setStatus(id, 'error', e.message.slice(0, 2000)).catch(() => {}); }
    }
  })();
}

const DATA_URL = /^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=]+)$/;
function decodeImage(dataUrl, maxBytes = 8 * 1024 * 1024) {
  const m = DATA_URL.exec(String(dataUrl || ''));
  if (!m) throw Object.assign(new Error('Upload a PNG, JPG or WEBP image'), { status: 400 });
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > maxBytes) throw Object.assign(new Error('Image is too large (max 8 MB)'), { status: 400 });
  const ext = buf[0] === 0x89 && buf[1] === 0x50 ? 'png' : buf[0] === 0xff && buf[1] === 0xd8 ? 'jpg' : buf.slice(8, 12).toString() === 'WEBP' ? 'webp' : null;
  if (!ext) throw Object.assign(new Error('That file is not a valid image'), { status: 400 });
  return { buf, ext };
}
export { decodeImage };

/* ------------------------------- routes ------------------------------- */
export function postersRouter({ requireActive }) {
  const r = Router();
  r.use(requireActive);
  const uid = (req) => req.user.id;

  r.get('/meta', (_req, res) => res.json({ sizes: SIZES, templates: TEMPLATES }));

  r.get('/', wrap(async (req, res) => {
    const rows = await query('SELECT id, prompt, size, template, headline, status, error, image_file, created_at FROM posters WHERE user_id = ? ORDER BY id DESC LIMIT 200', [uid(req)]);
    res.json(rows.map((p) => ({ ...p, imageUrl: p.image_file ? `/media/${p.image_file}` : null })));
  }));

  // Create 1–4 variations (one per template) from one prompt
  r.post('/', wrap(async (req, res) => {
    const b = req.body || {};
    const prompt = String(b.prompt || '').trim().slice(0, 2000);
    if (!prompt) return res.status(400).json({ error: 'Describe the poster you want' });
    const size = SIZES[b.size] ? b.size : 'post';
    const templates = (Array.isArray(b.templates) ? b.templates : [b.template]).filter((t) => TEMPLATES[t]).slice(0, 4);
    if (!templates.length) templates.push('bold');
    const bgSource = ['stock', 'ai', 'none'].includes(b.bg_source) ? b.bg_source : 'stock';
    const manual = b.manual && typeof b.manual === 'object' ? b.manual : null;
    if (!manual && !claude.aiAvailable()) return res.status(400).json({ error: 'Add an AI key on the API keys page, or choose “Write the text myself”' });

    const ids = [];
    for (const t of templates) {
      const r2 = await query('INSERT INTO posters (user_id, prompt, size, template, bg_source, status) VALUES (?,?,?,?,?, "writing")', [uid(req), prompt, size, t, bgSource]);
      ids.push(r2.insertId);
    }
    const userId = uid(req);
    (async () => {
      let copy;
      try {
        copy = manual ? {
          headline: String(manual.headline || prompt).slice(0, 120), subheadline: String(manual.subheadline || '').slice(0, 300),
          points: (manual.points || []).map(String).filter(Boolean).slice(0, 3), cta: String(manual.cta || '').slice(0, 60),
          footer: String(manual.footer || '').slice(0, 120), image_query: String(manual.image_query || prompt).slice(0, 120),
          image_prompt: prompt, caption: '', hashtags: [],
        } : await writeCopy({ prompt, size });
      } catch (e) {
        for (const id of ids) await setStatus(id, 'error', `Writing the copy failed: ${e.message}`);
        return;
      }
      for (const id of ids) {
        await query(`UPDATE posters SET headline=?, subheadline=?, points=?, cta=?, footer=?, image_query=?, image_prompt=?, caption=?, hashtags=?, status='imaging' WHERE id=?`,
          [copy.headline, copy.subheadline, toJson(copy.points), copy.cta, copy.footer, copy.image_query, copy.image_prompt, copy.caption, toJson(copy.hashtags), id]);
      }
      background(ids, async (id) => {
        const p = await getPoster(id, userId);
        const notes = [];
        const bg = await makeBackground(p, bgSource, (m) => notes.push(m));
        await query("UPDATE posters SET bg_file = ?, bg_credit = ?, status = 'rendering', error = ? WHERE id = ?", [bg.file, bg.credit, notes.join(' · ') || null, id]);
        await renderPoster(id, userId);
      });
    })();
    res.status(202).json({ ids });
  }));

  r.get('/:id', wrap(async (req, res) => {
    const p = await getPoster(Number(req.params.id), uid(req));
    if (!p) return res.status(404).json({ error: 'Poster not found' });
    p.publications = await query('SELECT * FROM publications WHERE poster_id = ? ORDER BY id DESC', [p.id]);
    res.json(p);
  }));

  r.put('/:id', wrap(async (req, res) => {
    const p = await getPoster(Number(req.params.id), uid(req));
    if (!p) return res.status(404).json({ error: 'Poster not found' });
    const b = req.body || {};
    const vals = {
      headline: b.headline ?? p.headline, subheadline: b.subheadline ?? p.subheadline, cta: b.cta ?? p.cta, footer: b.footer ?? p.footer,
      template: TEMPLATES[b.template] ? b.template : p.template, size: SIZES[b.size] ? b.size : p.size, caption: b.caption ?? p.caption,
    };
    const pts = Array.isArray(b.points) ? b.points.map(String).filter(Boolean).slice(0, 3) : p.points;
    const tags = Array.isArray(b.hashtags) ? b.hashtags.map(String).slice(0, 20) : p.hashtags;
    await query('UPDATE posters SET headline=?, subheadline=?, cta=?, footer=?, template=?, size=?, caption=?, points=?, hashtags=? WHERE id=?',
      [String(vals.headline || '').slice(0, 120), String(vals.subheadline || '').slice(0, 300), String(vals.cta || '').slice(0, 60), String(vals.footer || '').slice(0, 120),
        vals.template, vals.size, String(vals.caption || '').slice(0, 1000), toJson(pts), toJson(tags), p.id]);
    res.json(await getPoster(p.id, uid(req)));
  }));

  r.post('/:id/render', wrap(async (req, res) => {
    const p = await getPoster(Number(req.params.id), uid(req));
    if (!p) return res.status(404).json({ error: 'Poster not found' });
    await setStatus(p.id, 'rendering');
    const userId = uid(req);
    background([p.id], (id) => renderPoster(id, userId));
    res.status(202).json({ ok: true });
  }));

  // New background: { source: 'stock'|'ai'|'none', query?, prompt? } or { dataUrl } for an uploaded photo
  r.post('/:id/background', wrap(async (req, res) => {
    const p = await getPoster(Number(req.params.id), uid(req));
    if (!p) return res.status(404).json({ error: 'Poster not found' });
    const b = req.body || {};
    const userId = uid(req);
    if (b.dataUrl) {
      const { buf, ext } = decodeImage(b.dataUrl);
      const file = `bg-${randomName(6)}.${ext}`;
      await fs.mkdir(posterDir(p.id), { recursive: true });
      await fs.writeFile(path.join(posterDir(p.id), file), buf);
      await query("UPDATE posters SET bg_file = ?, bg_credit = NULL, bg_source = 'upload', status = 'rendering', error = NULL WHERE id = ?", [file, p.id]);
      background([p.id], (id) => renderPoster(id, userId));
      return res.status(202).json({ ok: true });
    }
    const source = ['stock', 'ai', 'none'].includes(b.source) ? b.source : 'stock';
    if (b.query) await query('UPDATE posters SET image_query = ? WHERE id = ?', [String(b.query).slice(0, 120), p.id]);
    if (b.prompt) await query('UPDATE posters SET image_prompt = ? WHERE id = ?', [String(b.prompt).slice(0, 800), p.id]);
    await query("UPDATE posters SET bg_source = ?, status = 'imaging', error = NULL WHERE id = ?", [source, p.id]);
    background([p.id], async (id) => {
      const fresh = await getPoster(id, userId);
      const notes = [];
      // a different stock pick on every retry
      const bg = await makeBackground(fresh, source, (m) => notes.push(m), Math.floor(Date.now() / 1000)).catch((e) => { notes.push(e.message); return { file: null, credit: null }; });
      await query("UPDATE posters SET bg_file = ?, bg_credit = ?, status = 'rendering', error = ? WHERE id = ?", [bg.file, bg.credit, notes.join(' · ') || null, id]);
      await renderPoster(id, userId);
    });
    res.status(202).json({ ok: true });
  }));

  r.post('/:id/duplicate', wrap(async (req, res) => {
    const p = await getPoster(Number(req.params.id), uid(req));
    if (!p) return res.status(404).json({ error: 'Poster not found' });
    const template = TEMPLATES[req.body?.template] ? req.body.template : p.template;
    const size = SIZES[req.body?.size] ? req.body.size : p.size;
    const r2 = await query(`INSERT INTO posters (user_id, prompt, size, template, bg_source, headline, subheadline, points, cta, footer, image_query, image_prompt, bg_file, bg_credit, caption, hashtags, status)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'rendering')`,
    [uid(req), p.prompt, size, template, p.bg_source, p.headline, p.subheadline, toJson(p.points), p.cta, p.footer, p.image_query, p.image_prompt, p.bg_file, p.bg_credit, p.caption, toJson(p.hashtags)]);
    const nid = r2.insertId;
    if (p.bg_file) {
      await fs.mkdir(posterDir(nid), { recursive: true });
      await fs.copyFile(path.join(posterDir(p.id), p.bg_file), path.join(posterDir(nid), p.bg_file)).catch(() => {});
    }
    const userId = uid(req);
    background([nid], (id) => renderPoster(id, userId));
    res.status(202).json({ id: nid });
  }));

  r.delete('/:id', wrap(async (req, res) => {
    const p = await getPoster(Number(req.params.id), uid(req));
    if (!p) return res.status(404).json({ error: 'Poster not found' });
    await query('DELETE FROM posters WHERE id = ?', [p.id]);
    await fs.rm(posterDir(p.id), { recursive: true, force: true });
    if (p.image_file) await fs.rm(path.join(MEDIA_DIR, p.image_file), { force: true });
    res.json({ ok: true });
  }));

  // Publish directly to connected accounts (Instagram / LinkedIn) and/or Buffer channels
  r.post('/:id/publish', wrap(async (req, res) => {
    const p = await getPoster(Number(req.params.id), uid(req));
    if (!p?.image_file) return res.status(400).json({ error: 'Render the poster first' });
    const brand = await getSettings(uid(req));
    const pickedBuffer = Array.isArray(req.body?.channels) ? req.body.channels : [];
    const pickedSocial = Array.isArray(req.body?.accounts) ? req.body.accounts : [];
    const useDefaults = !pickedBuffer.length && !pickedSocial.length;
    const bufferTargets = useDefaults ? brand.default_channels || [] : pickedBuffer;
    const socialTargets = useDefaults ? brand.default_social || [] : pickedSocial;
    if (!bufferTargets.length && !socialTargets.length) return res.status(400).json({ error: 'Choose at least one account to publish to' });
    const mode = ['addToQueue', 'shareNow', 'customScheduled'].includes(req.body?.mode) ? req.body.mode : 'addToQueue';
    const imageUrl = `${config.publicBaseUrl}/media/${p.image_file}`;
    const jpgName = p.image_file.replace(/\.png$/, '.jpg');
    const hasJpg = await fs.access(path.join(MEDIA_DIR, jpgName)).then(() => true, () => false);
    const credits = p.bg_credit && /CC BY|Unsplash/.test(p.bg_credit) ? `📷 ${p.bg_credit}` : '';
    const results = [];

    if (socialTargets.length) {
      const kit = await getOrCreateKit('poster', p.id, uid(req)).catch(() => null);
      const item = {
        kind: 'image', file: path.join(MEDIA_DIR, p.image_file), url: imageUrl, title: p.headline || 'Poster',
        jpgFile: hasJpg ? path.join(MEDIA_DIR, jpgName) : null, jpgUrl: hasJpg ? `${config.publicBaseUrl}/media/${jpgName}` : null,
        text: textsFromKit(kit, { title: p.headline, caption: p.caption, hashtags: p.hashtags, credits }),
      };
      for (const r2 of await publishToAccounts(uid(req), socialTargets, item, { posterId: p.id })) {
        results.push({ channel: `${r2.platform} · ${r2.name}`, ok: r2.ok, error: r2.error, url: r2.url });
      }
    }
    if (bufferTargets.length) {
      const all = await buffer.listChannels();
      const text = [p.caption, (p.hashtags || []).join(' '), credits].filter(Boolean).join('\n\n') || p.headline;
      for (const channelId of bufferTargets) {
        const ch = all.find((c) => c.id === channelId) || { id: channelId };
        try {
          const post = await buffer.createImagePost({ channelId, text, imageUrl, mode, dueAt: req.body?.dueAt });
          await query('INSERT INTO publications (poster_id, channel_id, channel_name, service, buffer_post_id, mode, status) VALUES (?,?,?,?,?,?, "sent")',
            [p.id, channelId, ch.name || null, ch.service || null, post.id, mode]);
          results.push({ channel: `Buffer · ${ch.name || channelId}`, ok: true });
        } catch (e) {
          await query('INSERT INTO publications (poster_id, channel_id, channel_name, service, mode, status, error) VALUES (?,?,?,?,?, "failed", ?)',
            [p.id, channelId, ch.name || null, ch.service || null, mode, e.message]);
          results.push({ channel: `Buffer · ${ch.name || channelId}`, ok: false, error: e.message });
        }
      }
    }
    res.json({ results });
  }));


  return r;
}

/** Fit-to-window preview of a poster's HTML (for the editor iframe). */
export function posterPreview(html) {
  const inject = `<style>body{margin:0;overflow:hidden;background:#0c0c0f}</style><script>
  (function(){var r=document.querySelector('[data-composition-id]');if(!r)return;var W=+r.dataset.width,H=+r.dataset.height;
  function f(){var s=Math.min(innerWidth/W,innerHeight/H);r.style.transformOrigin='0 0';r.style.transform='scale('+s+')';r.style.position='absolute';
  r.style.left=((innerWidth-W*s)/2)+'px';r.style.top=((innerHeight-H*s)/2)+'px';}addEventListener('resize',f);f();})();</script>`;
  return html.replace('</body>', `${inject}</body>`);
}
