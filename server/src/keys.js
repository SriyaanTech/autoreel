// Customer-supplied API keys ("bring your own key"). Stored encrypted per user; secrets are never sent back to the browser.
import { query } from './db.js';
import { encrypt, decrypt } from './security.js';
import { config, AI_PRESETS } from './config.js';
import { userKeys } from './context.js';
import * as claude from './services/claude.js';
import * as buffer from './services/buffer.js';
import { pixabayGet } from './services/pixabay.js';
import * as photos from './services/photos.js';

/** Every field a customer can save. `secret` fields are masked when read back. */
export const KEY_FIELDS = {
  ai_provider: { secret: false, max: 20 },
  ai_key: { secret: true, max: 300 },
  ai_model: { secret: false, max: 120 },
  ai_base_url: { secret: false, max: 300 },
  pixabay: { secret: true, max: 120 },
  pexels: { secret: true, max: 120 },
  unsplash: { secret: true, max: 120 },
  buffer: { secret: true, max: 400 },
  cloudflare_account_id: { secret: false, max: 64 },
  cloudflare_token: { secret: true, max: 200 },
  replicate: { secret: true, max: 200 },
  replicate_model: { secret: false, max: 120 },
  elevenlabs: { secret: true, max: 200 },
  eleven_voice_id: { secret: false, max: 64 },
  edge_voice: { secret: false, max: 64 },
};

export async function loadKeys(userId) {
  const rows = await query('SELECT k, v_enc FROM user_keys WHERE user_id = ?', [userId]);
  const out = {};
  for (const r of rows) {
    try { out[r.k] = decrypt(r.v_enc); }
    catch { /* APP_SECRET changed — treat as missing */ }
  }
  return out;
}

const mask = (v) => (v.length <= 8 ? '••••' : `••••${v.slice(-4)}`);

/** What the browser is allowed to see. */
export async function publicKeys(userId) {
  const k = await loadKeys(userId);
  const out = {};
  for (const [name, f] of Object.entries(KEY_FIELDS)) {
    if (!k[name]) continue;
    out[name] = f.secret ? { set: true, hint: mask(k[name]) } : k[name];
  }
  return out;
}

/**
 * Saves changes. `undefined` = unchanged, `''`/`null` = delete, string = new value.
 * Validates provider choices so a customer can't point the server at arbitrary URLs.
 */
export async function saveKeys(userId, body) {
  for (const [name, raw] of Object.entries(body || {})) {
    const f = KEY_FIELDS[name];
    if (!f || raw === undefined) continue;
    const v = raw == null ? '' : String(raw).trim();
    if (v.length > f.max) throw Object.assign(new Error(`${name} is too long`), { status: 400 });
    if (name === 'ai_provider' && v && !AI_PRESETS[v]) throw Object.assign(new Error('Unknown AI provider'), { status: 400 });
    if (name === 'ai_provider' && v === 'custom' && !config.allowCustomAiUrl) {
      throw Object.assign(new Error('Custom AI URLs are disabled on this server'), { status: 400 });
    }
    if (name === 'ai_base_url' && v) {
      if (!config.allowCustomAiUrl) throw Object.assign(new Error('Custom AI URLs are disabled on this server'), { status: 400 });
      if (!/^https?:\/\/[^\s]+$/i.test(v)) throw Object.assign(new Error('AI base URL must start with https://'), { status: 400 });
    }
    if (name === 'cloudflare_account_id' && v && !/^[a-f0-9]{32}$/i.test(v)) {
      throw Object.assign(new Error('Cloudflare Account ID should be 32 hex characters'), { status: 400 });
    }
    if (!v) await query('DELETE FROM user_keys WHERE user_id = ? AND k = ?', [userId, name]);
    else await query('INSERT INTO user_keys (user_id, k, v_enc) VALUES (?,?,?) ON DUPLICATE KEY UPDATE v_enc = VALUES(v_enc)', [userId, name, encrypt(v)]);
  }
  return publicKeys(userId);
}

/** Which features are usable with the keys the current user has saved. */
export function capabilities() {
  const k = userKeys();
  return {
    ai: claude.aiAvailable(), aiLabel: claude.aiLabel(),
    stock: true, // Openverse photos need no key
    stockVideo: Boolean(config.pixabayKey || config.pexelsKey),
    stockPhotos: photos.hasUnsplash() ? 'Unsplash + Openverse' : 'Openverse',
    buffer: Boolean(config.buffer.key),
    aiImage: Boolean((config.cloudflare.accountId && config.cloudflare.token) || (k.ai_provider === 'gemini' && config.llm.apiKey)),
    aiVideo: Boolean(config.replicate.token),
    voice: Boolean(config.eleven.key) || config.tts.edgeVoice !== 'off',
  };
}

/* ---------- "Test" buttons ---------- */
async function okFetch(url, opts, label) {
  const res = await fetch(url, opts);
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error(`${label} rejected the key (${res.status}) ${t.slice(0, 160)}`);
  }
  return res;
}

export async function testKey(service) {
  switch (service) {
    case 'ai': {
      const t = await claude.ask({ system: 'Reply with exactly: OK', prompt: 'Say OK', maxTokens: 20 });
      return `Connected — ${claude.aiLabel()} replied “${t.slice(0, 30)}”`;
    }
    case 'pixabay': {
      if (!config.pixabayKey) throw new Error('No Pixabay key saved');
      await pixabayGet('/api/', { q: 'city', per_page: 3 }, config.pixabayKey, { maxWaitMs: 0 });
      return 'Pixabay key works';
    }
    case 'pexels': {
      if (!config.pexelsKey) throw new Error('No Pexels key saved');
      await okFetch('https://api.pexels.com/v1/search?query=city&per_page=1', { headers: { Authorization: config.pexelsKey } }, 'Pexels');
      return 'Pexels key works';
    }
    case 'unsplash': return photos.testUnsplash();
    case 'openverse': return photos.testOpenverse();
    case 'buffer': {
      const ch = await buffer.listChannels();
      return `Buffer connected — ${ch.length} channel(s): ${ch.map((c) => `${c.service} ${c.name}`).join(', ').slice(0, 200) || 'none yet'}`;
    }
    case 'cloudflare': {
      const { accountId, token } = config.cloudflare;
      if (!accountId || !token) throw new Error('Save both the Cloudflare Account ID and API token');
      const r = await okFetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/tokens/verify`, { headers: { Authorization: `Bearer ${token}` } }, 'Cloudflare')
        .catch(() => okFetch('https://api.cloudflare.com/client/v4/user/tokens/verify', { headers: { Authorization: `Bearer ${token}` } }, 'Cloudflare'));
      const d = await r.json();
      return `Cloudflare token is ${d.result?.status || 'valid'}`;
    }
    case 'replicate': {
      if (!config.replicate.token) throw new Error('No Replicate token saved');
      const r = await okFetch('https://api.replicate.com/v1/account', { headers: { Authorization: `Bearer ${config.replicate.token}` } }, 'Replicate');
      const d = await r.json();
      return `Replicate connected as ${d.username || 'your account'}`;
    }
    case 'elevenlabs': {
      if (!config.eleven.key) throw new Error('No ElevenLabs key saved');
      await okFetch('https://api.elevenlabs.io/v1/user', { headers: { 'xi-api-key': config.eleven.key } }, 'ElevenLabs');
      return 'ElevenLabs key works';
    }
    default: throw Object.assign(new Error('Unknown service'), { status: 400 });
  }
}
