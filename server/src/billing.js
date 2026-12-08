// Subscriptions via Razorpay (works in India: cards, UPI Autopay, e-mandate). Monthly + yearly plans.
// Flow: POST /subscribe → Razorpay Checkout in the browser → POST /verify (signature) → webhooks keep status in sync.
import { Router } from 'express';
import { config } from './config.js';
import { query, one } from './db.js';
import { hmacHex, safeEqualHex } from './security.js';

const RZP = process.env.RAZORPAY_API_BASE || 'https://api.razorpay.com/v1'; // override only for testing
const ACCESS_STATUSES = new Set(['authenticated', 'active', 'pending']); // pending = Razorpay is retrying a failed charge
const GRACE_MS = 2 * 24 * 3600 * 1000;

async function rzp(method, path, body) {
  const { keyId, keySecret } = config.razorpay;
  if (!keyId || !keySecret) throw new Error('Razorpay is not configured on this server');
  const res = await fetch(RZP + path, {
    method,
    headers: { Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`Razorpay: ${data.error?.description || res.status}`), { status: 502 });
  return data;
}
export const razorpayRequest = rzp;

/* ---------------- plans (prices come from your Razorpay dashboard, cached) ---------------- */
let planCache = { at: 0, data: null };
export async function getPlans() {
  if (!config.razorpay.enabled) return { enabled: false, plans: [] };
  if (planCache.data && Date.now() - planCache.at < 10 * 60 * 1000) return planCache.data;
  const plans = [];
  for (const key of ['monthly', 'yearly']) {
    const id = config.razorpay.plans[key];
    if (!id) continue;
    try {
      const p = await rzp('GET', `/plans/${id}`);
      plans.push({ key, id, name: p.item?.name, amount: p.item?.amount, currency: p.item?.currency, period: p.period, interval: p.interval, description: p.item?.description });
    } catch (e) {
      console.error(`[billing] could not load ${key} plan ${id}:`, e.message);
    }
  }
  planCache = { at: Date.now(), data: { enabled: true, keyId: config.razorpay.keyId, plans } };
  return planCache.data;
}

/* ---------------- access rules ---------------- */
const ts = (unix) => (unix ? new Date(unix * 1000) : null);

export async function latestSubscription(userId) {
  return one(`SELECT * FROM subscriptions WHERE user_id = ? AND status <> 'created'
    ORDER BY FIELD(status,'pending','authenticated','active') DESC, updated_at DESC LIMIT 1`, [userId]);
}

/** Can this user use the app right now, and why. */
export async function accessFor(user) {
  const now = Date.now();
  const trialEnds = user.trial_ends_at ? new Date(user.trial_ends_at.replace(' ', 'T')) : null;
  const sub = await latestSubscription(user.id);
  const base = { trialEndsAt: trialEnds, subscription: sub ? {
    plan: sub.plan_key, status: sub.status, currentEnd: sub.current_end, cancelAtCycleEnd: Boolean(sub.cancel_at_cycle_end),
  } : null };

  if (user.is_admin) return { ...base, active: true, reason: 'admin' };
  if (!config.razorpay.enabled) return { ...base, active: true, reason: 'billing_off' };
  if (sub) {
    const end = sub.current_end ? new Date(sub.current_end.replace(' ', 'T')).getTime() : null;
    if (ACCESS_STATUSES.has(sub.status) && (!end || end + GRACE_MS > now)) return { ...base, active: true, reason: 'subscription' };
    if (sub.status === 'cancelled' && end && end > now) return { ...base, active: true, reason: 'subscription' };
  }
  if (trialEnds && trialEnds.getTime() > now) return { ...base, active: true, reason: 'trial' };
  return { ...base, active: false, reason: sub ? `subscription_${sub.status}` : trialEnds ? 'trial_ended' : 'none' };
}

/* ---------------- syncing ---------------- */
async function applyEntity(e, event) {
  if (!e?.id) return;
  await query(`UPDATE subscriptions SET status = ?, current_end = ?, short_url = COALESCE(?, short_url), last_event = COALESCE(?, last_event)
    WHERE razorpay_subscription_id = ?`, [e.status, ts(e.current_end), e.short_url || null, event || null, e.id]);
}

export async function syncSubscription(subId) {
  const e = await rzp('GET', `/subscriptions/${subId}`);
  await applyEntity(e, 'sync');
  return e;
}

async function recordPayment(userId, p, subId) {
  if (!p?.id) return;
  await query(`INSERT INTO payments (user_id, razorpay_payment_id, razorpay_subscription_id, amount, currency, status)
    VALUES (?,?,?,?,?,?) ON DUPLICATE KEY UPDATE status = VALUES(status)`, [userId, p.id, subId || null, p.amount || null, p.currency || null, p.status || null]);
}

/* ---------------- routes ---------------- */
export function billingRouter({ requireAuth }) {
  const r = Router();
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  // Public: prices for the landing page
  r.get('/plans', wrap(async (_req, res) => res.json({ ...(await getPlans()), trialDays: config.trialDays })));

  r.get('/status', requireAuth, wrap(async (req, res) => {
    const access = await accessFor(req.user);
    const payments = await query('SELECT razorpay_payment_id, amount, currency, status, created_at FROM payments WHERE user_id = ? ORDER BY id DESC LIMIT 24', [req.user.id]);
    res.json({ access, payments, enabled: config.razorpay.enabled });
  }));

  // Step 1: create a Razorpay subscription; the browser opens Checkout with the returned id
  r.post('/subscribe', requireAuth, wrap(async (req, res) => {
    const planKey = req.body?.plan === 'yearly' ? 'yearly' : 'monthly';
    const planId = config.razorpay.plans[planKey];
    if (!config.razorpay.enabled || !planId) return res.status(400).json({ error: `The ${planKey} plan is not available` });
    const access = await accessFor(req.user);
    if (access.reason === 'subscription') {
      // also blocks re-subscribing while a cancelled plan still runs, so nobody is charged twice for the same period
      return res.status(409).json({ error: 'You already have a subscription running — you can subscribe again once it ends' });
    }
    const sub = await rzp('POST', '/subscriptions', {
      plan_id: planId,
      total_count: config.razorpay.totalCount[planKey],
      customer_notify: true,
      notes: { user_id: String(req.user.id), email: req.user.email },
    });
    await query('INSERT INTO subscriptions (user_id, razorpay_subscription_id, plan_key, plan_id, status, short_url) VALUES (?,?,?,?,?,?)',
      [req.user.id, sub.id, planKey, planId, sub.status || 'created', sub.short_url || null]);
    res.json({ subscriptionId: sub.id, keyId: config.razorpay.keyId, name: config.appName,
      prefill: { email: req.user.email, name: req.user.name || '' }, shortUrl: sub.short_url });
  }));

  // Step 2: Checkout success handler → verify the signature server-side, then sync status from Razorpay
  r.post('/verify', requireAuth, wrap(async (req, res) => {
    const { razorpay_payment_id: payId, razorpay_subscription_id: subId, razorpay_signature: sig } = req.body || {};
    const row = await one('SELECT * FROM subscriptions WHERE razorpay_subscription_id = ? AND user_id = ?', [subId, req.user.id]);
    if (!row || !payId || !sig) return res.status(400).json({ error: 'Unknown subscription' });
    // Razorpay: hmac_sha256(payment_id + "|" + subscription_id, key_secret) — using OUR stored subscription id
    const expected = hmacHex(config.razorpay.keySecret, `${payId}|${row.razorpay_subscription_id}`);
    if (!safeEqualHex(expected, sig)) return res.status(400).json({ error: 'Payment signature mismatch' });
    await recordPayment(req.user.id, { id: payId, status: 'captured' }, row.razorpay_subscription_id);
    const e = await syncSubscription(row.razorpay_subscription_id).catch(() => null);
    if (!e) await query("UPDATE subscriptions SET status = 'authenticated' WHERE id = ?", [row.id]);
    res.json({ ok: true, access: await accessFor(req.user) });
  }));

  r.post('/cancel', requireAuth, wrap(async (req, res) => {
    const sub = await one(`SELECT * FROM subscriptions WHERE user_id = ? AND status IN ('authenticated','active','pending','halted')
      ORDER BY id DESC LIMIT 1`, [req.user.id]);
    if (!sub) return res.status(404).json({ error: 'No active subscription' });
    const atEnd = req.body?.immediately ? 0 : 1;
    const e = await rzp('POST', `/subscriptions/${sub.razorpay_subscription_id}/cancel`, { cancel_at_cycle_end: atEnd });
    await query('UPDATE subscriptions SET cancel_at_cycle_end = ? WHERE id = ?', [atEnd, sub.id]);
    await applyEntity(e, 'cancel');
    res.json({ ok: true, access: await accessFor(req.user) });
  }));

  r.post('/sync', requireAuth, wrap(async (req, res) => {
    const subs = await query("SELECT razorpay_subscription_id FROM subscriptions WHERE user_id = ? AND status NOT IN ('expired','completed') ORDER BY id DESC LIMIT 3", [req.user.id]);
    for (const s of subs) await syncSubscription(s.razorpay_subscription_id).catch(() => {});
    res.json({ access: await accessFor(req.user) });
  }));

  return r;
}

/**
 * Webhook endpoint — mount with express.raw() BEFORE express.json(), because the signature
 * is an HMAC-SHA256 of the exact raw body (header: X-Razorpay-Signature, secret: RAZORPAY_WEBHOOK_SECRET).
 */
export async function webhookHandler(req, res) {
  try {
    const secret = config.razorpay.webhookSecret;
    if (!secret) return res.status(503).json({ error: 'Webhook secret not configured' });
    const raw = req.body instanceof Buffer ? req.body : Buffer.from('');
    const sig = req.get('x-razorpay-signature');
    if (!sig || !safeEqualHex(hmacHex(secret, raw), sig)) return res.status(400).json({ error: 'Bad signature' });

    const evt = JSON.parse(raw.toString('utf8'));
    const eventId = req.get('x-razorpay-event-id');
    if (eventId) {
      const r = await query('INSERT IGNORE INTO webhook_events (event_id, event) VALUES (?, ?)', [eventId, evt.event]);
      if (!r.affectedRows) return res.json({ ok: true, duplicate: true });
    }

    const subEntity = evt.payload?.subscription?.entity;
    if (subEntity?.id) {
      const row = await one('SELECT * FROM subscriptions WHERE razorpay_subscription_id = ?', [subEntity.id]);
      if (row) {
        await applyEntity(subEntity, evt.event);
        const pay = evt.payload?.payment?.entity;
        if (pay && (evt.event === 'subscription.charged' || evt.event === 'subscription.authenticated' || evt.event === 'subscription.activated')) {
          await recordPayment(row.user_id, pay, subEntity.id);
        }
      } else {
        console.warn(`[billing] webhook for unknown subscription ${subEntity.id} (${evt.event})`);
      }
    }
    res.json({ ok: true });
  } catch (e) {
    console.error('[billing] webhook error', e);
    res.status(500).json({ error: 'Webhook processing failed' });
  }
}
