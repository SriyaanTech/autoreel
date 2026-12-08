// Direct posting to Instagram, YouTube and LinkedIn (no Buffer needed).
// YOU (the owner) register one developer app per network and put its credentials in .env;
// customers click "Connect", log in on the network's own page, and the app stores an encrypted token for them.
import { Router } from 'express';
import fs from 'node:fs/promises';
import { config } from './config.js';
import { query, one, toJson, fromJson } from './db.js';
import { encrypt, decrypt, newToken } from './security.js';

const env = (k, d = '') => process.env[k] || d;
const LINKEDIN_VERSION = env('LINKEDIN_VERSION', '202611');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** For automated tests only: SOCIAL_MOCK_BASE=http://127.0.0.1:5090 sends every network call to a mock server. */
function U(url) {
  const mock = process.env.SOCIAL_MOCK_BASE;
  if (!mock) return url;
  const u = new URL(url);
  return `${mock}/${u.host}${u.pathname}${u.search}`;
}
const redirectUri = (platform) => `${config.publicBaseUrl}/api/social/callback/${platform}`;

class SocialError extends Error {
  constructor(msg, { reconnect = false, status = 400 } = {}) { super(msg); this.reconnect = reconnect; this.status = status; }
}

async function call(url, opts = {}, label = 'Request') {
  const res = await fetch(U(url), opts);
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  if (!res.ok) {
    const msg = data.error?.message || data.error_description || data.message || (typeof data.error === 'string' ? data.error : '') || text.slice(0, 200);
    throw new SocialError(`${label} failed (${res.status}): ${msg}`, { reconnect: res.status === 401 });
  }
  return { data, res };
}
const form = (obj) => new URLSearchParams(Object.entries(obj).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]));

/* ====================================================================================
   Providers
   ==================================================================================== */
const PROVIDERS = {
  /* ---------------- Instagram (Instagram API with Instagram Login) ---------------- */
  instagram: {
    label: 'Instagram',
    configured: () => Boolean(env('INSTAGRAM_APP_ID') && env('INSTAGRAM_APP_SECRET')),
    supports: { video: true, image: true },
    needsPublicUrl: true,
    authUrl: (state) => `https://www.instagram.com/oauth/authorize?${form({
      client_id: env('INSTAGRAM_APP_ID'), redirect_uri: redirectUri('instagram'), response_type: 'code', state,
      scope: 'instagram_business_basic,instagram_business_content_publish',
    })}`,
    async exchange(code) {
      const { data: d } = await call('https://api.instagram.com/oauth/access_token', {
        method: 'POST', body: form({ client_id: env('INSTAGRAM_APP_ID'), client_secret: env('INSTAGRAM_APP_SECRET'), grant_type: 'authorization_code', redirect_uri: redirectUri('instagram'), code: String(code).replace(/#_$/, '') }),
      }, 'Instagram login');
      const short = d.data?.[0] || d;
      const { data: long } = await call(`https://graph.instagram.com/access_token?${form({ grant_type: 'ig_exchange_token', client_secret: env('INSTAGRAM_APP_SECRET'), access_token: short.access_token })}`, {}, 'Instagram token');
      const { data: me } = await call(`https://graph.instagram.com/me?${form({ fields: 'user_id,username,name,profile_picture_url,account_type', access_token: long.access_token })}`, {}, 'Instagram profile');
      if (me.account_type && !/BUSINESS|MEDIA_CREATOR|CREATOR/i.test(me.account_type)) {
        throw new SocialError('This Instagram account is a personal account. Switch it to a Professional (Business or Creator) account in the Instagram app, then connect again.');
      }
      return [{
        account_id: String(me.user_id || me.id || short.user_id), name: me.name || me.username, username: me.username, avatar: me.profile_picture_url,
        access: long.access_token, expiresIn: long.expires_in || 5184000,
      }];
    },
    async refresh(acc) {
      // long-lived tokens can be refreshed once they're 24h old; each refresh adds 60 days
      const { data } = await call(`https://graph.instagram.com/refresh_access_token?${form({ grant_type: 'ig_refresh_token', access_token: acc.access })}`, {}, 'Instagram refresh');
      return { access: data.access_token, expiresIn: data.expires_in || 5184000 };
    },
    async publish(acc, item, log) {
      const base = `https://graph.instagram.com/${acc.account_id}`;
      const caption = item.text.instagram;
      const params = item.kind === 'video'
        ? { media_type: 'REELS', video_url: item.url, caption, share_to_feed: 'true', access_token: acc.access }
        : { image_url: item.jpgUrl || item.url, caption, access_token: acc.access };
      const { data: c } = await call(`${base}/media`, { method: 'POST', body: form(params) }, 'Instagram upload');
      // Instagram downloads and processes the file — wait until the container is FINISHED
      const deadline = Date.now() + (item.kind === 'video' ? 8 : 2) * 60 * 1000;
      for (;;) {
        const { data: st } = await call(`https://graph.instagram.com/${c.id}?${form({ fields: 'status_code,status', access_token: acc.access })}`, {}, 'Instagram status');
        if (st.status_code === 'FINISHED' || st.status_code === 'PUBLISHED') break;
        if (st.status_code === 'ERROR' || st.status_code === 'EXPIRED') throw new SocialError(`Instagram couldn't process the file: ${st.status || st.status_code}`);
        if (Date.now() > deadline) throw new SocialError('Instagram is still processing the video — try publishing again in a few minutes');
        log?.('  Instagram is processing…');
        await sleep(item.kind === 'video' ? 8000 : 3000);
      }
      const { data: pub } = await call(`${base}/media_publish`, { method: 'POST', body: form({ creation_id: c.id, access_token: acc.access }) }, 'Instagram publish');
      let url = null;
      try { url = (await call(`https://graph.instagram.com/${pub.id}?${form({ fields: 'permalink', access_token: acc.access })}`, {}, 'Instagram link')).data.permalink; } catch { /* optional */ }
      return { id: pub.id, url };
    },
  },

  /* ---------------- YouTube (Google OAuth + resumable upload) ---------------- */
  youtube: {
    label: 'YouTube',
    configured: () => Boolean(env('GOOGLE_CLIENT_ID') && env('GOOGLE_CLIENT_SECRET')),
    supports: { video: true, image: false },
    needsPublicUrl: false,
    authUrl: (state) => `https://accounts.google.com/o/oauth2/v2/auth?${form({
      client_id: env('GOOGLE_CLIENT_ID'), redirect_uri: redirectUri('youtube'), response_type: 'code', state,
      scope: 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly',
      access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true',
    })}`,
    async exchange(code) {
      const { data: t } = await call('https://oauth2.googleapis.com/token', {
        method: 'POST', body: form({ code, client_id: env('GOOGLE_CLIENT_ID'), client_secret: env('GOOGLE_CLIENT_SECRET'), redirect_uri: redirectUri('youtube'), grant_type: 'authorization_code' }),
      }, 'Google login');
      const { data: ch } = await call('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', { headers: { Authorization: `Bearer ${t.access_token}` } }, 'YouTube channel');
      if (!ch.items?.length) throw new SocialError('This Google account has no YouTube channel yet. Create one at youtube.com, then connect again.');
      return ch.items.map((c) => ({
        account_id: c.id, name: c.snippet?.title, username: c.snippet?.customUrl, avatar: c.snippet?.thumbnails?.default?.url,
        access: t.access_token, refresh: t.refresh_token, expiresIn: t.expires_in || 3600,
      }));
    },
    async refresh(acc) {
      if (!acc.refresh) throw new SocialError('YouTube login expired — reconnect the account', { reconnect: true });
      const { data } = await call('https://oauth2.googleapis.com/token', {
        method: 'POST', body: form({ client_id: env('GOOGLE_CLIENT_ID'), client_secret: env('GOOGLE_CLIENT_SECRET'), refresh_token: acc.refresh, grant_type: 'refresh_token' }),
      }, 'YouTube refresh');
      return { access: data.access_token, expiresIn: data.expires_in || 3600 };
    },
    async publish(acc, item) {
      if (item.kind !== 'video') throw new SocialError('YouTube only accepts videos — posters are skipped');
      const buf = await fs.readFile(item.file);
      const yt = item.text.youtube;
      const meta = {
        snippet: { title: yt.title, description: yt.description, tags: yt.tags, categoryId: '22' },
        status: { privacyStatus: item.privacy || 'public', selfDeclaredMadeForKids: false },
      };
      const init = await fetch(U('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${acc.access}`, 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'video/mp4', 'X-Upload-Content-Length': String(buf.length) },
        body: JSON.stringify(meta),
      });
      if (!init.ok) {
        const t = await init.text();
        throw new SocialError(`YouTube upload failed (${init.status}): ${(() => { try { return JSON.parse(t).error.message; } catch { return t.slice(0, 200); } })()}`, { reconnect: init.status === 401 });
      }
      const location = init.headers.get('location');
      const put = await fetch(U(location), { method: 'PUT', headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(buf.length) }, body: buf });
      const d = await put.json().catch(() => ({}));
      if (!put.ok || !d.id) throw new SocialError(`YouTube upload failed (${put.status}): ${d.error?.message || 'no video id returned'}`);
      return { id: d.id, url: item.isShort ? `https://youtube.com/shorts/${d.id}` : `https://www.youtube.com/watch?v=${d.id}` };
    },
  },

  /* ---------------- LinkedIn (member profile posts) ---------------- */
  linkedin: {
    label: 'LinkedIn',
    configured: () => Boolean(env('LINKEDIN_CLIENT_ID') && env('LINKEDIN_CLIENT_SECRET')),
    supports: { video: true, image: true },
    needsPublicUrl: false,
    authUrl: (state) => `https://www.linkedin.com/oauth/v2/authorization?${form({
      response_type: 'code', client_id: env('LINKEDIN_CLIENT_ID'), redirect_uri: redirectUri('linkedin'), state,
      scope: 'openid profile w_member_social',
    })}`,
    async exchange(code) {
      const { data: t } = await call('https://www.linkedin.com/oauth/v2/accessToken', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form({ grant_type: 'authorization_code', code, redirect_uri: redirectUri('linkedin'), client_id: env('LINKEDIN_CLIENT_ID'), client_secret: env('LINKEDIN_CLIENT_SECRET') }),
      }, 'LinkedIn login');
      const { data: me } = await call('https://api.linkedin.com/v2/userinfo', { headers: { Authorization: `Bearer ${t.access_token}` } }, 'LinkedIn profile');
      return [{
        account_id: me.sub, name: me.name || [me.given_name, me.family_name].filter(Boolean).join(' '), avatar: me.picture,
        access: t.access_token, refresh: t.refresh_token, expiresIn: t.expires_in || 5184000,
      }];
    },
    async refresh(acc) {
      if (!acc.refresh) throw new SocialError('LinkedIn login expired (LinkedIn logins last about 60 days) — reconnect the account', { reconnect: true });
      const { data } = await call('https://www.linkedin.com/oauth/v2/accessToken', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form({ grant_type: 'refresh_token', refresh_token: acc.refresh, client_id: env('LINKEDIN_CLIENT_ID'), client_secret: env('LINKEDIN_CLIENT_SECRET') }),
      }, 'LinkedIn refresh');
      return { access: data.access_token, refresh: data.refresh_token || acc.refresh, expiresIn: data.expires_in || 5184000 };
    },
    async publish(acc, item, log) {
      const owner = `urn:li:person:${acc.account_id}`;
      const H = { Authorization: `Bearer ${acc.access}`, 'LinkedIn-Version': LINKEDIN_VERSION, 'X-Restli-Protocol-Version': '2.0.0', 'Content-Type': 'application/json' };
      let mediaUrn;
      if (item.kind === 'video') {
        const buf = await fs.readFile(item.file);
        const { data: init } = await call('https://api.linkedin.com/rest/videos?action=initializeUpload', {
          method: 'POST', headers: H, body: JSON.stringify({ initializeUploadRequest: { owner, fileSizeBytes: buf.length, uploadCaptions: false, uploadThumbnail: false } }),
        }, 'LinkedIn video upload');
        const v = init.value;
        const etags = [];
        for (const part of v.uploadInstructions) {
          const res = await fetch(U(part.uploadUrl), { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: buf.subarray(part.firstByte, part.lastByte + 1) });
          if (!res.ok) throw new SocialError(`LinkedIn video upload failed (${res.status})`);
          etags.push(String(res.headers.get('etag') || '').replace(/"/g, ''));
        }
        await call('https://api.linkedin.com/rest/videos?action=finalizeUpload', {
          method: 'POST', headers: H, body: JSON.stringify({ finalizeUploadRequest: { video: v.video, uploadToken: v.uploadToken || '', uploadedPartIds: etags } }),
        }, 'LinkedIn video finalize');
        // wait until LinkedIn has processed the video
        for (let i = 0; i < 40; i++) {
          const { data: st } = await call(`https://api.linkedin.com/rest/videos/${encodeURIComponent(v.video)}`, { headers: H }, 'LinkedIn video status');
          if (st.status === 'AVAILABLE') break;
          if (st.status === 'PROCESSING_FAILED') throw new SocialError('LinkedIn could not process the video');
          log?.('  LinkedIn is processing…');
          await sleep(5000);
        }
        mediaUrn = v.video;
      } else {
        const buf = await fs.readFile(item.jpgFile || item.file);
        const { data: init } = await call('https://api.linkedin.com/rest/images?action=initializeUpload', {
          method: 'POST', headers: H, body: JSON.stringify({ initializeUploadRequest: { owner } }),
        }, 'LinkedIn image upload');
        const up = await fetch(U(init.value.uploadUrl), { method: 'PUT', headers: { Authorization: `Bearer ${acc.access}` }, body: buf });
        if (!up.ok) throw new SocialError(`LinkedIn image upload failed (${up.status})`);
        mediaUrn = init.value.image;
      }
      const { res } = await call('https://api.linkedin.com/rest/posts', {
        method: 'POST', headers: H,
        body: JSON.stringify({
          author: owner, commentary: linkedinText(item.text.linkedin), visibility: 'PUBLIC',
          distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
          content: { media: { id: mediaUrn, ...(item.kind === 'video' ? { title: item.title.slice(0, 200) } : {}) } },
          lifecycleState: 'PUBLISHED', isReshareDisabledByAuthor: false,
        }),
      }, 'LinkedIn post');
      const id = res.headers.get('x-restli-id');
      return { id, url: id ? `https://www.linkedin.com/feed/update/${id}/` : null };
    },
  },
};

// LinkedIn "little text" format: escape reserved characters, but turn #words into real hashtags
function linkedinText(text) {
  return String(text || '').split(/(#[\p{L}\p{N}_]+)/u).map((part) => (
    /^#[\p{L}\p{N}_]+$/u.test(part)
      ? `{hashtag|\\#|${part.slice(1)}}`
      : part.replace(/[\\|{}@[\]()<>#*_~]/g, (c) => `\\${c}`)
  )).join('');
}

export const PLATFORMS = Object.keys(PROVIDERS);

/* ====================================================================================
   Accounts + tokens
   ==================================================================================== */
const expiresAt = (sec) => (sec ? new Date(Date.now() + Number(sec) * 1000) : null);

function decodeAccount(row) {
  return { ...row, access: decrypt(row.access_enc), refresh: row.refresh_enc ? decrypt(row.refresh_enc) : null, meta: fromJson(row.meta, {}) };
}
export const publicAccount = (r) => ({
  id: r.id, platform: r.platform, name: r.name, username: r.username, avatar: r.avatar, status: r.status,
  last_error: r.last_error, expires_at: r.expires_at, created_at: r.created_at, label: PROVIDERS[r.platform]?.label || r.platform,
});

async function saveAccounts(userId, platform, list) {
  for (const a of list) {
    await query(`INSERT INTO social_accounts (user_id, platform, account_id, name, username, avatar, access_enc, refresh_enc, expires_at, token_created_at, status, last_error)
      VALUES (?,?,?,?,?,?,?,?,?, NOW(), 'active', NULL)
      ON DUPLICATE KEY UPDATE name=VALUES(name), username=VALUES(username), avatar=VALUES(avatar), access_enc=VALUES(access_enc),
        refresh_enc=COALESCE(VALUES(refresh_enc), refresh_enc), expires_at=VALUES(expires_at), token_created_at=NOW(), status='active', last_error=NULL`,
    [userId, platform, a.account_id, a.name?.slice(0, 255) || null, a.username?.slice(0, 255) || null, a.avatar?.slice(0, 1000) || null,
      encrypt(a.access), a.refresh ? encrypt(a.refresh) : null, expiresAt(a.expiresIn)]);
  }
}

/** Returns a usable token, refreshing it first if it's close to expiry. Marks the account "expired" if that fails. */
async function freshAccount(row) {
  const acc = decodeAccount(row);
  const exp = row.expires_at ? new Date(String(row.expires_at).replace(' ', 'T')).getTime() : null;
  const p = PROVIDERS[row.platform];
  const soon = row.platform === 'instagram' ? 7 * 86400e3 : 5 * 60e3; // Instagram: refresh a week early; others: 5 minutes
  const age = row.token_created_at ? Date.now() - new Date(String(row.token_created_at).replace(' ', 'T')).getTime() : Infinity;
  if (exp && exp - Date.now() < soon && !(row.platform === 'instagram' && age < 86400e3)) {
    try {
      const t = await p.refresh(acc);
      acc.access = t.access;
      if (t.refresh) acc.refresh = t.refresh;
      await query('UPDATE social_accounts SET access_enc = ?, refresh_enc = ?, expires_at = ?, token_created_at = NOW(), status = "active", last_error = NULL WHERE id = ?',
        [encrypt(acc.access), acc.refresh ? encrypt(acc.refresh) : null, expiresAt(t.expiresIn), row.id]);
    } catch (e) {
      if (exp < Date.now()) {
        await query('UPDATE social_accounts SET status = "expired", last_error = ? WHERE id = ?', [e.message.slice(0, 1000), row.id]);
        throw new SocialError(`${p.label} login for ${row.name} has expired — reconnect it on the Social accounts page`, { reconnect: true });
      }
    }
  }
  return acc;
}

/* ====================================================================================
   Publishing (used by videos, posters and Autopilot)
   ==================================================================================== */
/**
 * item: { kind: 'video'|'image', file, url, jpgFile?, jpgUrl?, title, isShort, privacy?, text: { instagram, youtube:{title,description,tags}, linkedin } }
 * link: { projectId? , posterId? }
 */
export async function publishToAccounts(userId, accountIds, item, link = {}, log = () => {}) {
  const ids = [...new Set((accountIds || []).map(Number).filter(Boolean))];
  if (!ids.length) return [];
  const rows = await query(`SELECT * FROM social_accounts WHERE user_id = ? AND id IN (${ids.map(() => '?').join(',')})`, [userId, ...ids]);
  const results = [];
  for (const row of rows) {
    const p = PROVIDERS[row.platform];
    const who = `${p?.label || row.platform} · ${row.name || row.username || row.account_id}`;
    log(`→ ${who}`);
    let out;
    try {
      if (!p) throw new SocialError('Unsupported network');
      if (!p.supports[item.kind]) throw new SocialError(`${p.label} doesn't support ${item.kind === 'image' ? 'image posts' : 'videos'} — skipped`);
      if (p.needsPublicUrl && /localhost|127\.0\.0\.1/.test(item.url)) {
        throw new SocialError(`${p.label} downloads the file from your server, so the site must be online at a public https address (PUBLIC_BASE_URL)`);
      }
      const acc = await freshAccount(row);
      const r = await p.publish(acc, item, log);
      out = { ok: true, ...r };
      log(`  ✔ posted ${r.url || r.id || ''}`);
    } catch (e) {
      out = { ok: false, error: e.message };
      if (e.reconnect) await query('UPDATE social_accounts SET status = "expired", last_error = ? WHERE id = ?', [e.message.slice(0, 1000), row.id]);
      log(`  ✖ ${e.message}`);
    }
    await query(`INSERT INTO publications (project_id, poster_id, channel_id, channel_name, service, buffer_post_id, post_url, mode, status, error)
      VALUES (?,?,?,?,?,?,?, 'direct', ?, ?)`,
    [link.projectId || null, link.posterId || null, `social:${row.id}`, row.name || row.username, row.platform, out.id || null, out.url || null,
      out.ok ? 'sent' : 'failed', out.ok ? null : out.error.slice(0, 2000)]);
    results.push({ accountId: row.id, platform: row.platform, name: row.name, ...out });
  }
  return results;
}

/** Builds per-network texts from a publish kit (or falls back to caption + hashtags). */
export function textsFromKit(kit, { title, caption, hashtags = [], credits = '' }) {
  const extra = credits ? `\n\n${credits}` : '';
  const k = kit || {};
  const tags = (hashtags || []).join(' ');
  const igTags = (k.instagram?.hashtags?.length ? k.instagram.hashtags : hashtags).join(' ');
  const liTags = (k.linkedin?.hashtags?.length ? k.linkedin.hashtags : (hashtags || []).slice(0, 5)).join(' ');
  return {
    instagram: [k.instagram?.caption || caption || title, igTags].filter(Boolean).join('\n\n').concat(extra).slice(0, 2200),
    youtube: {
      title: (k.youtube?.title || title || 'New video').slice(0, 100),
      description: [k.youtube?.description || caption || '', !k.youtube?.description ? tags : ''].filter(Boolean).join('\n\n').concat(extra).slice(0, 5000),
      tags: k.youtube?.tags || (hashtags || []).map((h) => h.replace(/^#/, '')),
    },
    linkedin: [k.linkedin?.text || caption || title, liTags].filter(Boolean).join('\n\n').concat(extra).slice(0, 3000),
  };
}

/* ====================================================================================
   Routes: /api/social
   ==================================================================================== */
export function socialRouter({ requireAuth }) {
  const r = Router();

  // which networks this server can connect to (owner has configured the developer app)
  r.get('/providers', requireAuth, (req, res) => {
    res.json(Object.fromEntries(Object.entries(PROVIDERS).map(([k, p]) => [k, {
      label: p.label, configured: p.configured(), supports: p.supports, needsPublicUrl: p.needsPublicUrl,
      ...(req.user.is_admin ? { redirectUri: redirectUri(k) } : {}),
    }])));
  });

  r.get('/accounts', requireAuth, wrap(async (req, res) => {
    const rows = await query('SELECT * FROM social_accounts WHERE user_id = ? ORDER BY platform, name', [req.user.id]);
    res.json(rows.map(publicAccount));
  }));

  r.delete('/accounts/:id', requireAuth, wrap(async (req, res) => {
    await query('DELETE FROM social_accounts WHERE id = ? AND user_id = ?', [Number(req.params.id), req.user.id]);
    res.json({ ok: true });
  }));

  // Step 1: browser goes here → we redirect to the network's login page
  r.get('/connect/:platform', requireAuth, wrap(async (req, res) => {
    const p = PROVIDERS[req.params.platform];
    if (!p) return res.status(404).json({ error: 'Unknown network' });
    if (!p.configured()) return res.redirect(`${config.clientOrigin}/social?error=${encodeURIComponent(`${p.label} isn't set up on this server yet`)}`);
    const state = newToken();
    await query('INSERT INTO oauth_states (state, user_id, platform, expires_at) VALUES (?,?,?, DATE_ADD(NOW(), INTERVAL 15 MINUTE))', [state, req.user.id, req.params.platform]);
    res.redirect(p.authUrl(state));
  }));

  // Step 2: the network sends the person back here with ?code=&state=
  r.get('/callback/:platform', wrap(async (req, res) => {
    const platform = req.params.platform;
    const back = (q) => res.redirect(`${config.clientOrigin}/social?${q}`);
    const p = PROVIDERS[platform];
    const state = String(req.query.state || '');
    const st = state ? await one('SELECT * FROM oauth_states WHERE state = ? AND platform = ? AND expires_at > NOW()', [state, platform]) : null;
    if (state) await query('DELETE FROM oauth_states WHERE state = ?', [state]);
    if (!p || !st) return back(`error=${encodeURIComponent('The connection request expired — please try again')}`);
    if (req.query.error) return back(`error=${encodeURIComponent(String(req.query.error_description || req.query.error_reason || req.query.error).slice(0, 200))}`);
    try {
      const list = await p.exchange(String(req.query.code || ''));
      await saveAccounts(st.user_id, platform, list);
      back(`connected=${platform}&count=${list.length}`);
    } catch (e) {
      console.warn(`[social] ${platform} connect failed:`, e.message);
      back(`error=${encodeURIComponent(e.message.slice(0, 300))}`);
    }
  }));

  return r;
}
