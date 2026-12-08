// Stock PHOTOS without Pixabay/Pexels:
//  • Openverse (openverse.org, run by WordPress) — no API key at all. We only ask for photos whose licence allows
//    commercial use without share-alike: CC0, Public Domain Mark, and CC BY (CC BY needs a credit, which we add).
//  • Unsplash — free developer key (starts in "demo mode": 50 requests/hour). Credit "Photo by X on Unsplash" is added,
//    and Unsplash's download-tracking endpoint is called whenever a photo is used, as their guidelines require.
// Used for poster backgrounds and, when no video source is set up, for video scenes (photo + slow zoom/pan).
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { config } from '../config.js';

const DAY = 24 * 3600 * 1000;
const UA = 'AutoReelStudio/2.0 (self-hosted content tool)';
const cache = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_BYTES = 30 * 1024 * 1024;

async function getJson(url, headers = {}, { label, maxWaitMs = 65000 } = {}) {
  const ck = `${url}|${headers.Authorization || ''}`;
  const hit = cache.get(ck);
  if (hit && Date.now() - hit.at < DAY) return hit.data;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json', ...headers } });
    if (res.status === 429) {
      const wait = (Number(res.headers.get('retry-after')) || 60) * 1000;
      if (attempt === 0 && wait <= maxWaitMs) { await sleep(wait); continue; }
      throw Object.assign(new Error(`${label} is busy (too many requests) — wait a minute and try again`), { status: 429 });
    }
    if (res.status === 401 || res.status === 403) {
      throw Object.assign(new Error(`${label} rejected the request (${res.status}) — check the key on the API keys page`), { status: 400 });
    }
    if (!res.ok) throw new Error(`${label} error ${res.status}: ${(await res.text().catch(() => '')).slice(0, 150)}`);
    const data = await res.json();
    cache.set(ck, { at: Date.now(), data });
    if (cache.size > 3000) for (const k of [...cache.keys()].slice(0, 500)) cache.delete(k);
    return data;
  }
  throw new Error(`${label} is busy — try again shortly`);
}

/* ---------------- Openverse (no key) ---------------- */
const LICENSE_NAMES = { cc0: 'CC0', pdm: 'Public Domain', by: 'CC BY' };
const OK_TYPES = new Set(['jpg', 'jpeg', 'png', 'webp']);

async function openverseSearch(query, orient, page = 1, strict = true) {
  const u = new URL('https://api.openverse.org/v1/images/');
  const params = {
    q: String(query).slice(0, 100), license: 'cc0,pdm,by', page_size: 20, page, mature: 'false',
    ...(orient === 'vertical' ? { aspect_ratio: 'tall' } : orient === 'horizontal' ? { aspect_ratio: 'wide' } : {}),
    ...(strict ? { category: 'photograph', size: 'large' } : {}),
  };
  Object.entries(params).forEach(([k, v]) => u.searchParams.set(k, String(v)));
  const data = await getJson(u.toString(), {}, { label: 'Openverse' });
  const results = (data.results || [])
    .filter((r) => r.url && (!r.filetype || OK_TYPES.has(String(r.filetype).toLowerCase())) && !/\.(gif|svg|tiff?)(\?|$)/i.test(r.url))
    .map((r) => ({
      provider: 'openverse', id: r.id, url: r.url, thumb: r.thumbnail || r.url, width: r.width, height: r.height,
      credit: `Photo: ${r.creator || 'unknown'} via Openverse (${LICENSE_NAMES[r.license] || String(r.license || '').toUpperCase()}${r.license === 'by' && r.license_version ? ` ${r.license_version}` : ''})`,
      needsCredit: r.license === 'by',
      landing: r.foreign_landing_url,
    }));
  // relax filters once if the strict search found nothing
  if (!results.length && strict) return openverseSearch(query, orient, page, false);
  return results;
}

async function openverseGet(id) {
  if (!/^[a-f0-9-]{20,40}$/i.test(String(id))) throw Object.assign(new Error('Bad photo id'), { status: 400 });
  const r = await getJson(`https://api.openverse.org/v1/images/${id}/`, {}, { label: 'Openverse' });
  return {
    provider: 'openverse', id: r.id, url: r.url, thumb: r.thumbnail, width: r.width, height: r.height,
    credit: `Photo: ${r.creator || 'unknown'} via Openverse (${LICENSE_NAMES[r.license] || String(r.license || '').toUpperCase()})`,
    needsCredit: r.license === 'by',
  };
}

/* ---------------- Unsplash (free key) ---------------- */
const unsplashHeaders = () => ({ Authorization: `Client-ID ${config.unsplashKey}`, 'Accept-Version': 'v1' });
const unsplashItem = (p) => ({
  provider: 'unsplash', id: p.id,
  // resize via Unsplash's image CDN (keeps the ixid tracking param, as their guidelines ask)
  url: p.urls?.raw ? `${p.urls.raw}${p.urls.raw.includes('?') ? '&' : '?'}w=2000&q=85&fm=jpg&fit=max` : p.urls?.full,
  thumb: p.urls?.small, width: p.width, height: p.height,
  credit: `Photo by ${p.user?.name || 'an Unsplash photographer'} on Unsplash`,
  needsCredit: true,
  downloadLocation: p.links?.download_location,
});

async function unsplashSearch(query, orient, page = 1) {
  const u = new URL('https://api.unsplash.com/search/photos');
  Object.entries({
    query: String(query).slice(0, 100), per_page: 20, page, content_filter: 'high',
    ...(orient === 'vertical' ? { orientation: 'portrait' } : orient === 'horizontal' ? { orientation: 'landscape' } : { orientation: 'squarish' }),
  }).forEach(([k, v]) => u.searchParams.set(k, String(v)));
  const data = await getJson(u.toString(), unsplashHeaders(), { label: 'Unsplash' });
  return (data.results || []).map(unsplashItem).filter((x) => x.url);
}

async function unsplashGet(id) {
  if (!/^[A-Za-z0-9_-]{5,20}$/.test(String(id))) throw Object.assign(new Error('Bad photo id'), { status: 400 });
  return unsplashItem(await getJson(`https://api.unsplash.com/photos/${id}`, unsplashHeaders(), { label: 'Unsplash' }));
}

/* ---------------- public API ---------------- */
export const hasUnsplash = () => Boolean(config.unsplashKey);

/**
 * Searches photos: Unsplash first (if the customer saved a key), then Openverse (always available).
 * orient: 'vertical' | 'horizontal' | 'all'
 */
export async function searchPhotos(query, orient = 'all', page = 1) {
  const errors = [];
  if (hasUnsplash()) {
    try {
      const r = await unsplashSearch(query, orient, page);
      if (r.length) return r;
    } catch (e) { errors.push(e); }
  }
  try {
    const r = await openverseSearch(query, orient, page);
    if (r.length) return r;
  } catch (e) { errors.push(e); }
  if (errors.length) throw errors[errors.length - 1];
  return [];
}

export async function getPhoto(provider, id) {
  if (provider === 'unsplash') return unsplashGet(id);
  if (provider === 'openverse') return openverseGet(id);
  throw Object.assign(new Error('Unknown photo provider'), { status: 400 });
}

/** Downloads a photo to dest (size-capped, images only) and does Unsplash download tracking. */
export async function downloadPhoto(item, dest) {
  const res = await fetch(item.url, { headers: { 'User-Agent': UA }, redirect: 'follow' });
  if (!res.ok) throw new Error(`Photo download failed (${res.status})`);
  const type = res.headers.get('content-type') || '';
  if (type && !type.startsWith('image/')) throw new Error('That result is not an image');
  if (Number(res.headers.get('content-length')) > MAX_BYTES) throw new Error('Photo is too large');
  let bytes = 0;
  const limiter = new TransformStream({
    transform(chunk, ctl) {
      bytes += chunk.byteLength;
      if (bytes > MAX_BYTES) ctl.error(new Error('Photo is too large'));
      else ctl.enqueue(chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body.pipeThrough(limiter)), createWriteStream(dest));
  if (item.provider === 'unsplash' && item.downloadLocation) {
    fetch(item.downloadLocation, { headers: { ...unsplashHeaders(), 'User-Agent': UA } }).catch(() => {});
  }
  const st = await fs.stat(dest);
  if (!st.size) throw new Error('Downloaded photo is empty');
  return dest;
}

/** Picks and downloads a photo for a video scene (when there's no stock-video source). */
export async function fetchScenePhoto({ query, format, dest, skip = 0 }) {
  const orient = format === 'horizontal' ? 'horizontal' : format === 'square' ? 'all' : 'vertical';
  let q = String(query || '').trim();
  while (q) {
    const results = await searchPhotos(q, orient);
    if (results.length) {
      const item = results[skip % results.length];
      await downloadPhoto(item, dest);
      return { credit: item.credit, source: item.provider };
    }
    const shorter = q.split(/\s+/).slice(0, -1).join(' ');
    if (shorter === q) break;
    q = shorter;
  }
  throw new Error(`No photos found for "${query}"`);
}

/* key test helpers */
export async function testUnsplash() {
  if (!hasUnsplash()) throw new Error('No Unsplash key saved');
  await unsplashSearch('city', 'all');
  return 'Unsplash key works';
}
export async function testOpenverse() {
  const r = await openverseSearch('mountain', 'all');
  return `Openverse is reachable — ${r.length} photos found for a test search (no key needed)`;
}
