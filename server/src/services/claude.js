import fs from 'node:fs/promises';
import Anthropic from '@anthropic-ai/sdk';
import { config, FORMATS } from '../config.js';
import { ctx } from '../context.js';
import { query } from '../db.js';
import { encrypt } from '../security.js';

/** Providers retire models ("…no longer available… use models/X"). Pull the suggested replacement out of the error. */
export function suggestedModel(message, current) {
  const ids = [...String(message).matchAll(/models\/([a-z0-9][a-z0-9.\-]*[a-z0-9])/gi)].map((m) => m[1]).filter((id) => id !== current);
  return ids[0] || null;
}
const isRetiredModel = (status, msg) => status === 404 || /no longer available|not found|is not supported|does not exist|deprecated/i.test(msg);

/** Save the working model on the customer's account so the API keys page shows it and future calls use it. */
async function rememberModel(model) {
  const s = ctx();
  if (!s?.userId) return;
  s.keys.ai_model = model;
  await query('INSERT INTO user_keys (user_id, k, v_enc) VALUES (?,?,?) ON DUPLICATE KEY UPDATE v_enc = VALUES(v_enc)', [s.userId, 'ai_model', encrypt(model)]).catch(() => {});
}

const clients = new Map(); // one Anthropic client per customer key

/**
 * Which AI writes the research, scripts and motion design:
 *  - 'claude'  → ANTHROPIC_API_KEY is set (best quality, live web search)
 *  - 'openai'  → LLM_BASE_URL is set: any OpenAI-compatible API, including FREE ones
 *                (Google Gemini free tier, Groq, OpenRouter free models, or Ollama on your own PC)
 */
export function aiProvider() {
  if (config.claude.apiKey) return 'claude';
  if (config.llm.baseUrl) return 'openai';
  return null;
}
export const aiAvailable = () => Boolean(aiProvider());
export const aiLabel = () => {
  if (aiProvider() === 'claude') return `Claude (${config.claude.model})`;
  if (aiProvider() === 'openai') { try { return `${config.llm.model} via ${new URL(config.llm.baseUrl).host}`; } catch { return config.llm.model; } }
  return null;
};

/** Small helper for one-off prompts (posters, key tests). Returns plain text. */
export async function ask({ system, prompt, maxTokens = 1500 }) {
  const msg = await run({ model: config.claude.model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: prompt }] });
  return textOf(msg);
}

/** OpenAI-compatible chat call; returns a Claude-shaped message so the rest of the code is provider-agnostic. */
async function openaiRun(params) {
  const messages = [];
  if (params.system) messages.push({ role: 'system', content: params.system });
  for (const m of params.messages) messages.push({ role: m.role, content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) });
  let res, data;
  for (let attempt = 0; attempt < 2; attempt++) {
    const model = config.llm.model;
    res = await fetch(`${config.llm.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(config.llm.apiKey ? { Authorization: `Bearer ${config.llm.apiKey}` } : {}) },
      body: JSON.stringify({ model, messages, max_tokens: params.max_tokens, temperature: 0.7 }),
    });
    const raw = await res.json().catch(() => ({}));
    data = Array.isArray(raw) ? raw[0] || {} : raw; // Gemini sometimes wraps errors in a list
    if (res.ok) break;
    const m = data.error?.message || data.message || JSON.stringify(raw).slice(0, 300);
    if (isRetiredModel(res.status, m)) {
      const next = suggestedModel(m, model);
      if (next && attempt === 0) { console.warn(`[ai] model ${model} unavailable → switching to ${next}`); await rememberModel(next); continue; }
      throw new Error(`The AI model “${model}” isn't available for your key. Open API keys → AI writer and set Model to a current one${next ? ` (the provider suggests “${next}”)` : ''}.`);
    }
    if (res.status === 429) throw new Error('The AI provider\'s free-tier limit was reached — wait a minute and try again.');
    if (res.status === 401 || res.status === 403) throw new Error(`The AI provider rejected your key (${res.status}) — check it on the API keys page. ${m.slice(0, 160)}`);
    throw new Error(`AI provider error ${res.status}: ${m.slice(0, 300)}`);
  }
  const text = data.choices?.[0]?.message?.content || '';
  if (!text) throw new Error('AI provider returned an empty answer');
  return { content: [{ type: 'text', text }], stop_reason: 'end_turn' };
}

/* ---------- Free research: Wikipedia (no key needed) ---------- */
const WIKI_UA = 'AutoReelStudio/1.0 (self-hosted video tool)';
async function wikiResearch(topic) {
  const lang = config.llm.wikiLang || 'en';
  const api = `https://${lang}.wikipedia.org/w/api.php`;
  const s = new URL(api);
  Object.entries({ action: 'query', list: 'search', srsearch: topic, srlimit: '4', format: 'json', origin: '*' }).forEach(([k, v]) => s.searchParams.set(k, v));
  const sr = await (await fetch(s, { headers: { 'User-Agent': WIKI_UA } })).json();
  const pages = sr.query?.search || [];
  if (!pages.length) return { context: '', sources: [] };
  const e = new URL(api);
  Object.entries({ action: 'query', prop: 'extracts', explaintext: '1', exlimit: '4', pageids: pages.map((p) => p.pageid).join('|'), format: 'json', origin: '*' }).forEach(([k, v]) => e.searchParams.set(k, v));
  const ex = await (await fetch(e, { headers: { 'User-Agent': WIKI_UA } })).json();
  const sources = [];
  const context = pages.map((p) => {
    const page = ex.query?.pages?.[p.pageid];
    const url = `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, '_'))}`;
    sources.push({ title: `${p.title} — Wikipedia`, url });
    return `### ${p.title}\n${(page?.extract || '').slice(0, 6000)}`;
  }).join('\n\n');
  return { context, sources };
}

function getClient() {
  const key = config.claude.apiKey;
  if (!key) throw new Error('No Claude API key saved — add it on the API keys page');
  if (!clients.has(key)) { if (clients.size > 200) clients.clear(); clients.set(key, new Anthropic({ apiKey: key })); }
  return clients.get(key);
}

const textOf = (msg) => msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();

export function extractJson(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('The AI did not return JSON — try again');
  return JSON.parse(body.slice(start, end + 1));
}

/** Runs a message, continuing automatically if the server-side tool loop pauses. */
async function run(params, maxContinuations = 4) {
  if (aiProvider() === 'openai') return openaiRun(params);
  if (!aiProvider()) throw new Error('No AI key saved — add a Gemini (free), Groq, OpenRouter or Claude key on the API keys page');
  const c = getClient();
  const messages = [...params.messages];
  const allContent = [];
  let msg;
  for (let i = 0; i <= maxContinuations; i++) {
    msg = await c.messages.create({ ...params, messages });
    allContent.push(...msg.content);
    if (msg.stop_reason !== 'pause_turn') break;
    messages.push({ role: 'assistant', content: msg.content });
  }
  return { ...msg, content: allContent };
}

/** Deep research on the web using Claude's server-side web search tool. */
export async function research({ topic, audience, tone }) {
  const free = aiProvider() !== 'claude';
  // Free providers have no built-in web search, so we hand them Wikipedia articles as the source material
  const wiki = free ? await wikiResearch(topic).catch(() => ({ context: '', sources: [] })) : null;
  const msg = await run({
    model: config.claude.model,
    max_tokens: 6000,
    ...(free ? {} : { tools: [{ type: config.claude.webSearchTool, name: 'web_search', max_uses: config.claude.webSearchMaxUses }] }),
    system:
      'You are a senior research producer for short-form video. Research thoroughly using web search, ' +
      'prefer recent and primary sources, verify numbers across sources, and never invent facts.',
    messages: [{
      role: 'user',
      content:
        `Research this video topic: "${topic}".\n` +
        `Audience: ${audience || 'general social media audience'}. Tone: ${tone || 'engaging'}.\n\n` +
        'Return a research brief in Markdown with these sections:\n' +
        '## Key facts (bullets, each with a specific number/date where possible)\n' +
        '## Surprising angles / hooks (5 options)\n' +
        '## What competitors already say (and the gap we can fill)\n' +
        '## Common misconceptions\n' +
        '## Visual ideas (b-roll that would illustrate this)\n' +
        'Keep it tight and factual.' +
        (free ? `\n\nUse ONLY these reference articles for facts and numbers (say so if something is not covered):\n\n${wiki.context || '(no reference articles found — rely on well-established general knowledge and flag uncertainty)'}` : ''),
    }],
  });

  const sources = free ? [...wiki.sources] : [];
  const seen = new Set();
  for (const block of msg.content) {
    if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) {
      for (const r of block.content) {
        if (r.url && !seen.has(r.url)) { seen.add(r.url); sources.push({ title: r.title, url: r.url }); }
      }
    }
    if (block.type === 'text' && Array.isArray(block.citations)) {
      for (const cte of block.citations) {
        if (cte.url && !seen.has(cte.url)) { seen.add(cte.url); sources.push({ title: cte.title, url: cte.url }); }
      }
    }
  }
  return { markdown: textOf(msg), sources };
}

/** Writes a scene-by-scene script as structured JSON. */
export async function writeScript({ project, researchMd }) {
  const fmt = FORMATS[project.format] || FORMATS.vertical;
  const msg = await run({
    model: config.claude.model,
    max_tokens: 5000,
    system:
      'You are a viral short-form video scriptwriter. You write punchy hooks in the first 2 seconds, ' +
      'one idea per scene, conversational narration, and on-screen text of max 6 words. Output JSON only.',
    messages: [{
      role: 'user',
      content:
        `Topic: ${project.topic}\nFormat: ${fmt.label} (${fmt.width}x${fmt.height})\n` +
        `Target length: ~${project.target_duration} seconds\nTone: ${project.tone}\n` +
        `Audience: ${project.audience || 'general'}\n\nResearch brief:\n${researchMd || '(none — use general knowledge, stay factual)'}\n\n` +
        'Return ONLY this JSON shape:\n' +
        '{\n  "title": "video title (<70 chars)",\n  "hook": "first line",\n' +
        '  "scenes": [\n    {\n      "narration": "what the voiceover says (approx 2.5 words per second of duration)",\n' +
        '      "on_screen_text": "max 6 words, punchy",\n' +
        '      "visual_query": "2-4 word stock footage search (concrete nouns, e.g. \\"city traffic night\\")",\n' +
        '      "visual_prompt": "one-sentence cinematic description for an AI video model",\n' +
        '      "duration": 4.5\n    }\n  ],\n' +
        '  "caption": "social caption with a call to action (<= 300 chars)",\n' +
        '  "hashtags": ["#tag1", "#tag2"]\n}\n' +
        `Use 5-10 scenes whose durations sum to about ${project.target_duration}s. Last scene is a call to action.`,
    }],
  });
  const data = extractJson(textOf(msg));
  if (!Array.isArray(data.scenes) || !data.scenes.length) throw new Error('Script has no scenes');
  return data;
}

let skillCache;
async function loadHyperframesSkill() {
  if (skillCache !== undefined) return skillCache;
  try { skillCache = await fs.readFile(config.hyperframes.skillPath, 'utf8'); }
  catch { skillCache = ''; }
  return skillCache;
}

/**
 * Asks Claude to act as a motion designer and produce a full HyperFrames composition (index.html)
 * from the scene timeline. The baseline template is passed in so Claude keeps the timing + assets intact.
 */
export async function designComposition({ project, scenes, baselineHtml, brand, instructions }) {
  const fmt = FORMATS[project.format] || FORMATS.vertical;
  const skill = await loadHyperframesSkill();
  const timeline = scenes.map((s) => ({
    idx: s.idx, start: s.start, duration: Number(s.duration), on_screen_text: s.on_screen_text,
    narration: s.narration, media: s.media_file ? `assets/${s.media_file}` : null,
    mediaType: /\.(jpe?g|png|webp)$/i.test(s.media_file || '') ? 'photo (animate with zoom/pan)' : s.media_file ? 'video' : null,
    voice: s.voice_file ? `assets/${s.voice_file}` : null,
  }));

  const msg = await run({
    model: config.claude.model,
    max_tokens: 16000,
    system:
      'You are a world-class motion designer who writes HyperFrames compositions (HTML + CSS + GSAP) that ' +
      'render to MP4. Rules: a single root element with data-composition-id="main", data-start="0", ' +
      `data-width="${fmt.width}", data-height="${fmt.height}", data-fps="30" and data-duration equal to the total length; ` +
      'every timed clip has class="clip", data-start, data-duration and data-track-index; clips on the same track must not overlap; ' +
      'animations live in ONE paused GSAP timeline registered as window.__timelines["main"]; all tweens use absolute ' +
      'positions in seconds; never use Math.random, Date, setTimeout or requestAnimationFrame (rendering must be deterministic); ' +
      'no infinite repeats; load GSAP with <script src="gsap.min.js"></script> (a local copy sits next to the file; GSAP plugins may come from https://cdn.jsdelivr.net/npm/gsap@3/dist/); keep every asset path exactly as given. ' +
      'Output ONLY the full HTML document, no commentary.' +
      (skill ? `\n\nFollow this HyperFrames skill guide strictly:\n<skill>\n${skill.slice(0, aiProvider() === 'claude' ? 60000 : Number(config.llm.skillChars))}\n</skill>` : ''),
    messages: [{
      role: 'user',
      content:
        `Make this video look PROFESSIONALLY edited: kinetic typography synced to scene starts, word-by-word reveals, ` +
        `highlight boxes in brand colour, smooth scene transitions (wipes, zoom-punches, light flashes), slow Ken Burns ` +
        `push-ins on footage, a progress bar, animated lower-thirds, and an end-card CTA. Keep text inside safe margins ` +
        `(${Math.round(fmt.width * 0.07)}px sides, ${Math.round(fmt.height * 0.12)}px top/bottom).\n\n` +
        `Style preset: ${project.style_preset}. Brand primary ${brand.brand_primary}, secondary ${brand.brand_secondary}, font "${brand.brand_font}" (Google Fonts allowed). ` +
        `CTA text: "${brand.cta_text}".\n` +
        (instructions ? `Extra direction from the editor: ${instructions}\n` : '') +
        `\nScene timeline (seconds):\n${JSON.stringify(timeline, null, 2)}\n\n` +
        `Here is a working baseline composition with correct timing and assets. Improve the motion design but keep ` +
        `every <video>/<img>/<audio> clip, its src, data-start and data-duration (photos need Ken Burns motion):\n\n${baselineHtml}`,
    }],
  });
  let html = textOf(msg).replace(/^```(?:html)?\s*/i, '').replace(/```\s*$/, '').trim();
  if (!/data-composition-id/.test(html) || !/__timelines/.test(html)) {
    throw new Error('Claude returned an invalid HyperFrames composition');
  }
  return html;
}
