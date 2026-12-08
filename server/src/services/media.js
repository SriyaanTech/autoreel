// Video generation: stock footage (Pexels), AI text-to-video (Replicate) and voiceover (ElevenLabs).
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { config, FORMATS } from '../config.js';
import { pixabayGet } from './pixabay.js';

const exec = promisify(execFile);

export async function download(url, dest, headers = {}) {
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`Download failed ${res.status} for ${url}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(dest));
  return dest;
}

export async function probeDuration(file) {
  try {
    const { stdout } = await exec('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
    const d = parseFloat(stdout.trim());
    return Number.isFinite(d) ? d : null;
  } catch { return null; }
}

/* ---------------- Pexels stock footage ---------------- */
export async function pexelsSearch(query, format, page = 1) {
  if (!config.pexelsKey) throw new Error('No Pexels key saved');
  const fmt = FORMATS[format] || FORMATS.vertical;
  const url = new URL('https://api.pexels.com/videos/search');
  url.searchParams.set('query', query);
  url.searchParams.set('orientation', fmt.orientation);
  url.searchParams.set('per_page', '8');
  url.searchParams.set('page', String(page));
  url.searchParams.set('size', 'medium');
  const res = await fetch(url, { headers: { Authorization: config.pexelsKey } });
  if (!res.ok) throw new Error(`Pexels ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return (data.videos || []).map((v) => {
    const files = (v.video_files || []).filter((f) => f.file_type === 'video/mp4' && f.width);
    // closest to target width, prefer >= target
    files.sort((a, b) => Math.abs(a.width - fmt.width) - Math.abs(b.width - fmt.width));
    const best = files.find((f) => f.width >= fmt.width * 0.66) || files[0];
    return {
      id: v.id, duration: v.duration, image: v.image, url: best?.link,
      width: best?.width, height: best?.height, credit: `Video by ${v.user?.name} on Pexels`,
    };
  }).filter((v) => v.url);
}

/* ---------------- Pixabay stock footage (free key, instant signup) ---------------- */
export async function pixabaySearch(query, format, page = 1) {
  const fmt = FORMATS[format] || FORMATS.vertical;
  const data = await pixabayGet('/api/videos/', {
    q: String(query).slice(0, 100), per_page: 20, page, safesearch: 'true', video_type: 'film',
  }, config.pixabayKey);
  const wantPortrait = fmt.orientation === 'portrait';
  const results = (data.hits || []).map((h) => {
    // medium (~1080p) exists for every video; prefer large only for horizontal 4K-ish targets
    const v = h.videos || {};
    const file = [v.medium, v.large, v.small, v.tiny].find((f) => f?.url);
    return {
      id: h.id, duration: h.duration, image: file?.thumbnail || v.tiny?.thumbnail, url: file?.url,
      width: file?.width, height: file?.height, credit: `Video by ${h.user} on Pixabay`,
      portrait: file ? file.height > file.width : false,
    };
  }).filter((r) => r.url);
  // Pixabay has no orientation filter for video, so rank matching orientation first (the edit crops the rest)
  if (wantPortrait) results.sort((a, b) => Number(b.portrait) - Number(a.portrait));
  return results;
}

export const hasStock = () => Boolean(config.pexelsKey || config.pixabayKey);

/** Searches whichever stock provider has a key (Pexels first, then Pixabay). */
export async function stockSearch(query, format, page = 1) {
  if (config.pexelsKey) {
    try {
      const r = await pexelsSearch(query, format, page);
      if (r.length || !config.pixabayKey) return r.map((x) => ({ ...x, source: 'pexels' }));
    } catch (e) { if (!config.pixabayKey) throw e; }
  }
  if (config.pixabayKey) return (await pixabaySearch(query, format, page)).map((x) => ({ ...x, source: 'pixabay' }));
  throw new Error('No stock footage key saved — add a free Pixabay key on the API keys page');
}

export async function fetchStockClip({ query, format, minDuration, dest, skip = 0 }) {
  const results = await stockSearch(query, format);
  let pool = results.filter((r) => r.duration >= minDuration);
  if (!pool.length) pool = results;
  if (!pool.length) {
    // broaden: drop the last word of the query
    const broader = query.split(' ').slice(0, -1).join(' ');
    if (broader && broader !== query) return fetchStockClip({ query: broader, format, minDuration, dest, skip });
    throw new Error(`No stock footage found for "${query}"`);
  }
  const pick = pool[skip % pool.length];
  await download(pick.url, dest);
  return { credit: pick.credit, source: pick.source };
}

/* ---------------- Replicate AI video ---------------- */
export async function generateAiClip({ prompt, format, dest }) {
  if (!config.replicate.token) throw new Error('No Replicate token saved — add it on the API keys page');
  const aspect = format === 'horizontal' ? '16:9' : format === 'square' ? '1:1' : '9:16';
  const headers = { Authorization: `Bearer ${config.replicate.token}`, 'Content-Type': 'application/json' };
  const res = await fetch(`https://api.replicate.com/v1/models/${config.replicate.model}/predictions`, {
    method: 'POST',
    headers: { ...headers, Prefer: 'wait=60' },
    body: JSON.stringify({ input: { prompt, aspect_ratio: aspect } }),
  });
  let pred = await res.json();
  if (!res.ok) throw new Error(`Replicate: ${pred.detail || JSON.stringify(pred)}`);
  const started = Date.now();
  while (!['succeeded', 'failed', 'canceled'].includes(pred.status)) {
    if (Date.now() - started > 10 * 60 * 1000) throw new Error('Replicate generation timed out');
    await new Promise((r) => setTimeout(r, 4000));
    pred = await (await fetch(pred.urls.get, { headers })).json();
  }
  if (pred.status !== 'succeeded') throw new Error(`Replicate generation ${pred.status}: ${pred.error || ''}`);
  const out = Array.isArray(pred.output) ? pred.output[0] : pred.output;
  const url = typeof out === 'string' ? out : out?.url;
  if (!url) throw new Error('Replicate returned no video URL');
  await download(url, dest);
  return { credit: `AI generated (${config.replicate.model})`, source: 'ai' };
}

/* ---------------- Voiceover: ElevenLabs (paid) or Microsoft Edge voices (free, no key) ---------------- */
export const voiceEnabled = () => Boolean(config.eleven.key) || config.tts.edgeVoice !== 'off';
export const voiceLabel = () => (config.eleven.key ? 'ElevenLabs' : config.tts.edgeVoice !== 'off' ? `Edge TTS (${config.tts.edgeVoice})` : null);

const xmlEscape = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));

async function edgeVoice({ text, dest }) {
  const { MsEdgeTTS, OUTPUT_FORMAT } = await import('msedge-tts');
  const tts = new MsEdgeTTS();
  try {
    await tts.setMetadata(config.tts.edgeVoice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    const tmpDir = await fs.mkdtemp(dest + '-tmp');
    const { audioFilePath } = await tts.toFile(tmpDir, xmlEscape(text));
    await fs.rename(audioFilePath, dest);
    await fs.rm(tmpDir, { recursive: true, force: true });
    const st = await fs.stat(dest);
    if (!st.size) throw new Error('empty audio');
    return dest;
  } catch (e) {
    throw new Error(`Free Edge voiceover failed (${e.message}). Choose \"Off\" as the voice on the API keys page to skip voiceover.`);
  } finally {
    try { tts.close(); } catch { /* ignore */ }
  }
}

export async function synthesizeVoice({ text, dest }) {
  if (!config.eleven.key) return edgeVoice({ text, dest });
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${config.eleven.voiceId}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'xi-api-key': config.eleven.key, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
    body: JSON.stringify({ text, model_id: config.eleven.model, voice_settings: { stability: 0.45, similarity_boost: 0.8, style: 0.35 } }),
  });
  if (!res.ok) throw new Error(`ElevenLabs ${res.status}: ${await res.text()}`);
  await fs.writeFile(dest, Buffer.from(await res.arrayBuffer()));
  return dest;
}
