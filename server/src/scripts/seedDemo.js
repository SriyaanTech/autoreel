// Creates (or resets) two demo accounts so you can log in straight away.
// Usage: npm run seed:demo        — DELETE or change these before going live!
import 'dotenv/config';
import { query, pool } from '../db.js';
import { hashPassword } from '../security.js';

const DEMO = [
  { email: 'admin@demo.com', password: 'Admin@12345', name: 'Demo Admin', admin: 1, trialDays: 0 },
  { email: 'demo@demo.com', password: 'Demo@12345', name: 'Demo Customer', admin: 0, trialDays: 30 },
];

for (const u of DEMO) {
  const hash = await hashPassword(u.password);
  const trial = u.trialDays ? new Date(Date.now() + u.trialDays * 86400000) : null;
  await query(`INSERT INTO users (email, name, password_hash, is_admin, trial_ends_at) VALUES (?,?,?,?,?)
    ON DUPLICATE KEY UPDATE name = VALUES(name), password_hash = VALUES(password_hash), is_admin = VALUES(is_admin), trial_ends_at = VALUES(trial_ends_at)`,
  [u.email, u.name, hash, u.admin, trial]);
  console.log(`✔ ${u.admin ? 'Admin   ' : 'Customer'}  ${u.email}  /  ${u.password}`);
}
await pool.end();
