import 'dotenv/config';
import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);

const SECRET = process.env.APP_SECRET || '';
if (SECRET.length < 32) {
  console.warn('⚠ APP_SECRET is missing or shorter than 32 characters. Set a long random value in server/.env ' +
    '(e.g. run: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"). ' +
    'Changing it later makes saved API keys unreadable.');
}
// Separate keys for encryption and HMAC, both derived from APP_SECRET
const ENC_KEY = crypto.createHash('sha256').update(`enc:${SECRET || 'dev-insecure-secret'}`).digest();

/* ---------- passwords (scrypt, salted) ---------- */
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(String(password), salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export async function verifyPassword(password, stored) {
  const [alg, saltHex, hashHex] = String(stored || '').split('$');
  if (alg !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = await scrypt(String(password), Buffer.from(saltHex, 'hex'), expected.length, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(expected, actual);
}

/* ---------- session tokens ---------- */
export const newToken = () => crypto.randomBytes(32).toString('base64url');
export const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
export const randomName = (bytes = 12) => crypto.randomBytes(bytes).toString('hex');

/* ---------- API key encryption (AES-256-GCM) ---------- */
export function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', ENC_KEY, iv);
  const data = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return `v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${data.toString('base64')}`;
}

export function decrypt(blob) {
  const [v, ivB, tagB, dataB] = String(blob || '').split(':');
  if (v !== 'v1') throw new Error('Unknown encryption format');
  const d = crypto.createDecipheriv('aes-256-gcm', ENC_KEY, Buffer.from(ivB, 'base64'));
  d.setAuthTag(Buffer.from(tagB, 'base64'));
  return Buffer.concat([d.update(Buffer.from(dataB, 'base64')), d.final()]).toString('utf8');
}

/* ---------- HMAC helpers (Razorpay signatures) ---------- */
export const hmacHex = (secret, payload) => crypto.createHmac('sha256', secret).update(payload).digest('hex');
export function safeEqualHex(a, b) {
  const A = Buffer.from(String(a || ''), 'utf8');
  const B = Buffer.from(String(b || ''), 'utf8');
  return A.length === B.length && crypto.timingSafeEqual(A, B);
}
