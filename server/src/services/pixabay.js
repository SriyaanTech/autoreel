// One gateway for every Pixabay API call.
// Pixabay rules: max 100 requests / 60 s per key, and results must be cached for 24 h.
// This helper caches, queues calls per key, slows down near the limit, and waits + retries on HTTP 429.
import { sha256 } from '../security.js';

const DAY = 24 * 3600 * 1000;
const cache = new Map(); // `${keyHash}|${path}?${params}` → { at, data }
const limits = new Map(); // keyHash → { remaining, resetAt }
const queues = new Map(); // keyHash → promise chain (one request at a time per key)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class PixabayRateLimitError extends Error {
  constructor(waitSec) {
    super(`Pixabay's free limit (100 searches a minute) is used up — wait about ${Math.max(1, Math.ceil(waitSec))} seconds and try again.`);
    this.status = 429;
    this.waitSec = waitSec;
  }
}

/**
 * GET a Pixabay API path (e.g. '/api/' or '/api/videos/') with params.
 * maxWaitMs: how long we may wait for the limit to reset (background jobs wait; the "Test" button doesn't).
 */
export function pixabayGet(path, params, key, { maxWaitMs = 70000 } = {}) {
  if (!key) return Promise.reject(new Error('No Pixabay key saved — add a free key on the API keys page'));
  const kh = sha256(key).slice(0, 16);
  const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]).sort()).toString();
  const ck = `${kh}|${path}?${qs}`;
  const hit = cache.get(ck);
  if (hit && Date.now() - hit.at < DAY) return Promise.resolve(hit.data);

  const run = async () => {
    const again = cache.get(ck); // a queued twin may have filled it
    if (again && Date.now() - again.at < DAY) return again.data;
    for (let attempt = 0; attempt < 3; attempt++) {
      const st = limits.get(kh);
      if (st && st.remaining <= 1 && st.resetAt > Date.now()) {
        const wait = st.resetAt - Date.now() + 300;
        if (wait > maxWaitMs) throw new PixabayRateLimitError(wait / 1000);
        await sleep(wait);
      }
      const url = new URL(`https://pixabay.com${path}`);
      url.search = qs;
      url.searchParams.set('key', key);
      const res = await fetch(url);
      const remaining = Number(res.headers.get('x-ratelimit-remaining'));
      const reset = Number(res.headers.get('x-ratelimit-reset'));
      if (Number.isFinite(remaining) && Number.isFinite(reset)) limits.set(kh, { remaining, resetAt: Date.now() + reset * 1000 });

      if (res.status === 429) {
        const waitMs = (Number.isFinite(reset) && reset > 0 ? reset : 60) * 1000 + 500;
        limits.set(kh, { remaining: 0, resetAt: Date.now() + waitMs });
        if (waitMs > maxWaitMs || attempt === 2) throw new PixabayRateLimitError(waitMs / 1000);
        await sleep(waitMs);
        continue;
      }
      if (!res.ok) {
        const text = (await res.text().catch(() => '')).slice(0, 160);
        throw new Error(res.status === 400 && /key/i.test(text) ? 'Pixabay rejected the API key — check it on the API keys page' : `Pixabay ${res.status}: ${text}`);
      }
      const data = await res.json();
      cache.set(ck, { at: Date.now(), data });
      if (cache.size > 3000) for (const k of [...cache.keys()].slice(0, 500)) cache.delete(k);
      return data;
    }
    throw new PixabayRateLimitError(60);
  };

  const prev = queues.get(kh) || Promise.resolve();
  const next = prev.then(run, run);
  queues.set(kh, next.catch(() => {}));
  return next;
}
