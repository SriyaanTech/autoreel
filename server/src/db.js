import mysql from 'mysql2/promise';
import { config } from './config.js';
import { currentUserId } from './context.js';

export const pool = mysql.createPool({
  ...config.db,
  waitForConnections: true,
  connectionLimit: 10,
  charset: 'utf8mb4',
  dateStrings: true,
});

export async function query(sql, params = []) {
  const [rows] = await pool.query(sql, params);
  return rows;
}

export async function one(sql, params = []) {
  const rows = await query(sql, params);
  return rows[0] || null;
}

// LONGTEXT JSON helpers (works on both MySQL and MariaDB/XAMPP)
export const toJson = (v) => (v == null ? null : JSON.stringify(v));
export const fromJson = (v, fallback = null) => {
  if (v == null || v === '') return fallback;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch { return fallback; }
};

/** Brand kit + preferences of a user (defaults to the user of the current request/job). */
export async function getSettings(userId = currentUserId()) {
  const rows = await query('SELECT k, v FROM settings WHERE user_id = ?', [userId]);
  const s = {};
  for (const r of rows) s[r.k] = r.v;
  return {
    brand_primary: s.brand_primary || '#FFD400',
    brand_secondary: s.brand_secondary || '#111111',
    brand_font: s.brand_font || 'Inter',
    default_channels: fromJson(s.default_channels, []),
    default_social: fromJson(s.default_social, []),
    default_style: s.default_style || 'bold',
    default_media_provider: s.default_media_provider || 'pexels',
    voiceover_enabled: s.voiceover_enabled !== '0',
    ai_motion_design: s.ai_motion_design !== '0',
    cta_text: s.cta_text ?? 'Follow for more',
    brand_name: s.brand_name || '',
    has_logo: s.has_logo === '1',
  };
}

const SETTING_KEYS = ['brand_primary', 'brand_secondary', 'brand_font', 'default_channels', 'default_social', 'default_style', 'default_media_provider',
  'voiceover_enabled', 'ai_motion_design', 'cta_text', 'brand_name', 'has_logo'];

export async function saveSettings(obj, userId = currentUserId()) {
  for (const [k, raw] of Object.entries(obj)) {
    if (!SETTING_KEYS.includes(k)) continue;
    const v = typeof raw === 'object' ? JSON.stringify(raw) : typeof raw === 'boolean' ? (raw ? '1' : '0') : String(raw);
    await query('INSERT INTO settings (user_id, k, v) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE v = VALUES(v)', [userId, k, v.slice(0, 10000)]);
  }
  return getSettings(userId);
}
