// HyperFrames integration: builds compositions, serves an in-browser preview, lints and renders to MP4.
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { config, FORMATS, MEDIA_DIR } from '../config.js';
import { randomName } from '../security.js';

const require = createRequire(import.meta.url);
const GSAP_FILE = require.resolve('gsap/dist/gsap.min.js');

/**
 * Copies GSAP next to the composition and points the HTML at it, so renders never depend on a CDN
 * being reachable from the render machine. Returns the (possibly rewritten) HTML.
 */
export async function vendorGsap(projectDir, html) {
  await fs.copyFile(GSAP_FILE, path.join(projectDir, 'gsap.min.js'));
  return html.replace(
    /src=["']https?:\/\/(?:cdn\.jsdelivr\.net\/npm\/gsap@[^/"']+\/dist|cdnjs\.cloudflare\.com\/ajax\/libs\/gsap\/[^/"']+|unpkg\.com\/gsap@[^/"']+\/dist)\/gsap\.min\.js["']/g,
    'src="gsap.min.js"',
  );
}

const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const r2 = (n) => Math.round(n * 100) / 100;

/** Adds cumulative start times to scenes. */
export function withTimings(scenes) {
  let t = 0;
  return scenes.map((s) => {
    const d = Number(s.duration) || 4;
    const out = { ...s, start: r2(t), duration: r2(d) };
    t += d;
    return out;
  });
}

function wordsHtml(text) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  // highlight the most "important" (longest) word
  let key = 0;
  words.forEach((w, i) => { if (w.replace(/\W/g, '').length > words[key].replace(/\W/g, '').length) key = i; });
  return words
    .map((w, i) => (i === key
      ? `<span class="w key"><i class="mark"></i><b>${esc(w)}</b></span>`
      : `<span class="w">${esc(w)}</span>`))
    .join(' ');
}

const PRESETS = {
  bold: (b) => `
    .caption{font-weight:900;text-transform:uppercase;letter-spacing:-.01em;color:#fff;
      text-shadow:0 6px 0 rgba(0,0,0,.35),0 0 40px rgba(0,0,0,.55)}
    .key b{color:${b.brand_secondary};text-shadow:none}
    .mark{background:${b.brand_primary};border-radius:14px}`,
  minimal: (b) => `
    .caption{font-weight:600;color:#fff;text-shadow:0 2px 24px rgba(0,0,0,.6)}
    .key b{color:${b.brand_primary}}
    .mark{background:transparent;border-bottom:8px solid ${b.brand_primary};border-radius:0}`,
  neon: (b) => `
    .caption{font-weight:800;color:#fff;text-transform:uppercase;
      text-shadow:0 0 18px ${b.brand_primary},0 0 42px ${b.brand_primary}}
    .key b{color:${b.brand_primary}}
    .mark{background:rgba(255,255,255,.08);border:3px solid ${b.brand_primary};border-radius:12px;box-shadow:0 0 30px ${b.brand_primary}}`,
};

/**
 * Deterministic, professional baseline composition: Ken Burns footage, kinetic word-by-word captions with a
 * highlighted key word, style-specific transitions, progress bar, vignette and an animated CTA end card.
 */
export function buildTemplate({ project, scenes, brand }) {
  const fmt = FORMATS[project.format] || FORMATS.vertical;
  const timed = withTimings(scenes);
  const total = r2(timed.reduce((a, s) => a + s.duration, 0));
  const W = fmt.width, H = fmt.height;
  const fontSize = Math.round(Math.min(W, H) * (project.style_preset === 'minimal' ? 0.07 : 0.085));
  const preset = (PRESETS[project.style_preset] || PRESETS.bold)(brand);
  const style = project.style_preset in PRESETS ? project.style_preset : 'bold';
  const font = brand.brand_font || 'Inter';
  const last = timed[timed.length - 1];

  const clips = timed.map((s, i) => {
    const isImg = /\.(jpe?g|png|webp)$/i.test(s.media_file || '');
    const bg = isImg
      ? `<img id="v${i}" class="clip bg" src="assets/${esc(s.media_file)}" alt=""
        data-start="${s.start}" data-duration="${s.duration}" data-track-index="0">`
      : s.media_file
      ? `<video id="v${i}" class="clip bg" src="assets/${esc(s.media_file)}" muted playsinline
        data-start="${s.start}" data-duration="${s.duration}" data-track-index="0"></video>`
      : `<div id="v${i}" class="clip bg grad" data-start="${s.start}" data-duration="${s.duration}" data-track-index="0"></div>`;
    const txt = `<div id="t${i}" class="clip caption" data-start="${s.start}" data-duration="${s.duration}" data-track-index="1">${wordsHtml(s.on_screen_text)}</div>`;
    const vo = s.voice_file
      ? `<audio id="a${i}" class="clip" src="assets/${esc(s.voice_file)}" data-start="${s.start}" data-duration="${s.duration}" data-track-index="2" data-volume="1"></audio>`
      : '';
    return `    <!-- scene ${i + 1} -->\n    ${bg}\n    ${txt}\n    ${vo}`;
  }).join('\n');

  // Shared layers (#wipe/#flash) are tweened repeatedly: only the earliest fromTo may render immediately,
  // otherwise seeking before it would show the wrong resting state (HyperFrames lint rule).
  const ir = (i) => (i > 1 ? ', immediateRender: false' : '');
  const anims = timed.map((s, i) => {
    const lines = [];
    if (style === 'neon' && i > 0) {
      // punch-in that settles into the push-in (one tween so scale never conflicts)
      lines.push(`tl.fromTo("#v${i}", { scale: 1.3 }, { scale: 1.02, duration: ${s.duration}, ease: "expo.out" }, ${s.start});`);
    } else if (/\.(jpe?g|png|webp)$/i.test(s.media_file || '')) {
      // still photo: Ken Burns zoom + gentle pan, alternating direction each scene
      const dir = i % 2 ? -1 : 1;
      lines.push(`tl.fromTo("#v${i}", { scale: 1.06, xPercent: ${-2 * dir} }, { scale: 1.2, xPercent: ${2 * dir}, duration: ${s.duration}, ease: "none" }, ${s.start});`);
    } else {
      lines.push(`tl.fromTo("#v${i}", { scale: 1.0 }, { scale: 1.14, duration: ${s.duration}, ease: "none" }, ${s.start});`);
    }
    lines.push(`tl.from("#t${i} .w", { y: 80, opacity: 0, scale: 0.7, rotation: -4, duration: 0.45, stagger: 0.07, ease: "back.out(2.2)" }, ${r2(s.start + 0.15)});`);
    lines.push(`tl.fromTo("#t${i} .mark", { scaleX: 0 }, { scaleX: 1, duration: 0.35, ease: "power3.out" }, ${r2(s.start + 0.35)});`);
    lines.push(`tl.to("#t${i} .key", { scale: 1.08, duration: 0.18, yoyo: true, repeat: 1, ease: "power2.out" }, ${r2(s.start + 0.7)});`);
    if (s.duration > 1) lines.push(`tl.to("#t${i}", { opacity: 0, y: -40, duration: 0.25, ease: "power2.in" }, ${r2(s.start + s.duration - 0.3)});`);
    if (i > 0) {
      if (style === 'bold') {
        lines.push(`tl.fromTo("#wipe", { xPercent: -101 }, { xPercent: 101, duration: 0.55, ease: "power4.inOut"${ir(i)} }, ${r2(s.start - 0.28)});`);
        lines.push(`tl.fromTo("#v${i}", { filter: "brightness(1.5) saturate(1.3)" }, { filter: "brightness(1) saturate(1)", duration: 0.5 }, ${s.start});`);
      } else if (style === 'neon') {
        lines.push(`tl.fromTo("#flash", { opacity: 0.85 }, { opacity: 0, duration: 0.35, ease: "power2.out"${ir(i)} }, ${s.start});`);
      } else {
        lines.push(`tl.fromTo("#v${i}", { opacity: 0 }, { opacity: 1, duration: 0.4, ease: "power1.out" }, ${s.start});`);
      }
    }
    return lines.join('\n      ');
  }).join('\n      ');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${esc(project.title)}</title>
  <link href="https://fonts.googleapis.com/css2?family=${encodeURIComponent(font)}:wght@400;600;800;900&display=swap" rel="stylesheet" />
  <style>
    html,body{margin:0;background:#000}
    #stage{position:relative;width:${W}px;height:${H}px;overflow:hidden;background:${brand.brand_secondary};font-family:"${font}",system-ui,sans-serif}
    .bg{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;transform-origin:50% 50%}
    .grad{background:radial-gradient(circle at 30% 20%,${brand.brand_primary}55,transparent 60%),linear-gradient(160deg,${brand.brand_secondary},#000)}
    .vignette{position:absolute;inset:0;pointer-events:none;background:radial-gradient(ellipse at center,transparent 45%,rgba(0,0,0,.65) 100%),linear-gradient(to top,rgba(0,0,0,.55),transparent 45%)}
    .caption{position:absolute;left:${Math.round(W * 0.07)}px;right:${Math.round(W * 0.07)}px;
      display:flex;flex-wrap:wrap;align-content:center;
      ${style === 'minimal' ? `bottom:${Math.round(H * 0.16)}px;justify-content:flex-start` : `top:${Math.round(H * 0.12)}px;bottom:${Math.round(H * 0.12)}px;justify-content:center`};
      font-size:${fontSize}px;line-height:1.08}
    .w{display:inline-block;position:relative;margin:0 .12em}
    .key{padding:0 .12em}
    .key b{position:relative;z-index:1}
    .mark{position:absolute;inset:-.02em -.04em;z-index:0;transform-origin:0 50%}
    ${preset}
    #wipe{position:absolute;top:0;bottom:0;left:0;width:100%;background:${brand.brand_primary};z-index:20}
    #flash{position:absolute;inset:0;background:#fff;opacity:0;z-index:20;pointer-events:none}
    #progress{position:absolute;left:0;bottom:0;height:${Math.max(8, Math.round(H * 0.006))}px;width:100%;background:${brand.brand_primary};transform-origin:0 50%;z-index:15}
    #cta{position:absolute;left:0;right:0;margin:0 auto;width:fit-content;bottom:${Math.round(H * 0.08)}px;z-index:16;
      background:${brand.brand_primary};color:${brand.brand_secondary};font-weight:900;font-size:${Math.round(fontSize * 0.55)}px;
      padding:.45em 1.1em;border-radius:999px;white-space:nowrap;box-shadow:0 12px 40px rgba(0,0,0,.4)}
  </style>
</head>
<body>
  <div id="stage" data-composition-id="main" data-start="0" data-width="${W}" data-height="${H}" data-fps="30" data-duration="${total}">
${clips}
    <div class="vignette"></div>
    <div id="cta" class="clip" data-start="${last.start}" data-duration="${last.duration}" data-track-index="3">${esc(brand.cta_text || 'Follow for more')} →</div>
    <div id="progress"></div>
    ${style === 'bold' && timed.length > 1 ? '<div id="wipe"></div>' : ''}
    <div id="flash"></div>
  </div>

  <script src="gsap.min.js"></script>
  <script>
    const tl = gsap.timeline({ paused: true });
      tl.fromTo("#progress", { scaleX: 0 }, { scaleX: 1, duration: ${total}, ease: "none" }, 0);
      ${anims}
      tl.from("#cta", { y: 160, opacity: 0, scale: 0.8, duration: 0.6, ease: "back.out(1.8)" }, ${r2(last.start + 0.4)});
      tl.to("#cta", { scale: 1.06, duration: 0.3, yoyo: true, repeat: 1, ease: "sine.inOut" }, ${r2(last.start + 1.2)});
    window.__timelines = window.__timelines || {};
    window.__timelines["main"] = tl;
  </script>
</body>
</html>
`;
}

/* ---------- Browser preview: a light runtime that mimics HyperFrames timing so you can scrub in the UI ---------- */
const PREVIEW_RUNTIME = `
<style>
  #__hfbar{position:fixed;left:0;right:0;bottom:0;height:44px;display:flex;gap:10px;align-items:center;padding:0 12px;
    background:#0b0b0fcc;backdrop-filter:blur(6px);color:#fff;font:13px system-ui;z-index:99999}
  #__hfbar button{background:#fff;color:#000;border:0;border-radius:6px;padding:6px 12px;font-weight:700;cursor:pointer}
  #__hfbar input{flex:1}
  body{overflow:hidden}
</style>
<div id="__hfbar"><button id="__hfplay">▶ Play</button><input id="__hfscrub" type="range" min="0" step="0.01" value="0"/><span id="__hftime">0.0s</span></div>
<script>
(function(){
  const root = document.querySelector('[data-composition-id]');
  if(!root) return;
  const W = +root.dataset.width || root.offsetWidth, H = +root.dataset.height || root.offsetHeight;
  const clips = [...document.querySelectorAll('[data-start]')].filter(e => e !== root);
  const byId = Object.fromEntries(clips.filter(c=>c.id).map(c=>[c.id,c]));
  function startOf(el, depth=0){
    const v = el.dataset.start; if(!isNaN(parseFloat(v)) && /^[\\d.\\s]+$/.test(v)) return parseFloat(v);
    const m = String(v).match(/^([\\w-]+)\\s*(?:\\+\\s*([\\d.]+))?$/);
    if(m && byId[m[1]] && depth < 20){ const r = byId[m[1]]; return startOf(r, depth+1) + durOf(r) + (parseFloat(m[2])||0); }
    return 0;
  }
  function durOf(el){ const d = parseFloat(el.dataset.duration); if(!isNaN(d)) return d; return (el.duration && isFinite(el.duration)) ? el.duration : 5; }
  let total = parseFloat(root.dataset.duration) || Math.max(...clips.map(c=>startOf(c)+durOf(c)), 1);
  const scrub = document.getElementById('__hfscrub'); scrub.max = total;
  function fit(){ const s = Math.min(innerWidth/W, (innerHeight-44)/H); root.style.transformOrigin='0 0';
    root.style.transform='scale('+s+')'; root.style.position='absolute'; root.style.left=((innerWidth-W*s)/2)+'px'; root.style.top='0px'; }
  addEventListener('resize', fit); fit();
  let playing=false, t=0, last=performance.now();
  const tl = () => window.__timelines && (window.__timelines.main || Object.values(window.__timelines)[0]);
  function apply(){
    clips.forEach(el => {
      const s = startOf(el), d = durOf(el), on = t >= s && t < s + d;
      el.style.visibility = on ? '' : 'hidden';
      if(el.tagName==='VIDEO' || el.tagName==='AUDIO'){
        if(on){ const want = t - s + (parseFloat(el.dataset.mediaStart)||0);
          if(!playing || Math.abs(el.currentTime - want) > 0.3) { try{ el.currentTime = want; }catch(e){} }
          if(el.dataset.volume) el.volume = Math.min(1, +el.dataset.volume);
          if(playing && el.paused) el.play().catch(()=>{}); if(!playing && !el.paused) el.pause();
        } else if(!el.paused) el.pause();
      }
    });
    const T = tl(); if(T) T.seek(t, false);
    scrub.value = t; document.getElementById('__hftime').textContent = t.toFixed(1)+'s / '+total.toFixed(1)+'s';
  }
  function loop(now){ if(playing){ t += (now-last)/1000; if(t >= total) t = 0; } last = now; apply(); requestAnimationFrame(loop); }
  document.getElementById('__hfplay').onclick = (e) => { playing = !playing; e.target.textContent = playing ? '❚❚ Pause' : '▶ Play'; last = performance.now(); };
  scrub.oninput = () => { t = +scrub.value; };
  addEventListener('load', () => requestAnimationFrame(loop));
  if (document.readyState === 'complete') requestAnimationFrame(loop);
})();
</script>`;

export function injectPreview(html) {
  return html.includes('</body>') ? html.replace('</body>', `${PREVIEW_RUNTIME}\n</body>`) : html + PREVIEW_RUNTIME;
}

/* ---------- CLI ---------- */
export function runShell(cmd, cwd, onLog, timeoutMs = 30 * 60 * 1000) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, { cwd, shell: true, env: process.env });
    let out = '';
    const push = (d) => { const s = d.toString(); out += s; onLog?.(s); };
    child.stdout.on('data', push);
    child.stderr.on('data', push);
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Command timed out')); }, timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(Object.assign(new Error(`Command failed (exit ${code}): ${cmd}\n${out.slice(-3000)}`), { output: out }));
    });
  });
}

export async function lint(projectDir) {
  try { return { ok: true, output: await runShell(config.hyperframes.lintCmd, projectDir, null, 5 * 60 * 1000) }; }
  catch (e) { return { ok: false, output: e.output || e.message }; }
}

async function newestMp4(dir) {
  let best = null;
  async function walk(d) {
    for (const ent of await fs.readdir(d, { withFileTypes: true })) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) { if (ent.name !== 'assets' && ent.name !== 'node_modules') await walk(p); }
      else if (ent.name.endsWith('.mp4')) {
        const st = await fs.stat(p);
        if (!best || st.mtimeMs > best.mtime) best = { p, mtime: st.mtimeMs };
      }
    }
  }
  await walk(dir);
  return best?.p;
}

/** Renders the composition in projectDir to MP4, then copies it into the public media folder. */
export async function render(projectDir, projectId, onLog) {
  await fs.mkdir(path.join(projectDir, 'renders'), { recursive: true });
  const outRel = path.join('renders', `render-${Date.now()}.mp4`);
  const outAbs = path.join(projectDir, outRel);
  const started = Date.now();
  await runShell(config.hyperframes.renderCmd.replaceAll('{out}', outRel), projectDir, onLog);

  let produced = outAbs;
  try { await fs.access(outAbs); } catch {
    const found = await newestMp4(projectDir);
    if (!found || (await fs.stat(found)).mtimeMs < started) throw new Error('Render finished but no MP4 was found. Check HYPERFRAMES_RENDER_CMD.');
    produced = found;
  }
  await fs.mkdir(MEDIA_DIR, { recursive: true });
  // unguessable name: /media is public (Buffer must download it) so names must not be enumerable
  const fileName = `v${projectId}-${randomName()}.mp4`;
  await fs.copyFile(produced, path.join(MEDIA_DIR, fileName));

  // thumbnail
  let thumb = null;
  try {
    thumb = fileName.replace('.mp4', '.jpg');
    await runShell(`ffmpeg -y -ss 1 -i "${path.join(MEDIA_DIR, fileName)}" -frames:v 1 -q:v 3 "${path.join(MEDIA_DIR, thumb)}"`, MEDIA_DIR, null, 60000);
  } catch { thumb = null; }
  return { fileName, thumb };
}
