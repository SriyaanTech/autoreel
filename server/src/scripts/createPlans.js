// Creates your monthly + yearly subscription plans in Razorpay and prints the IDs to paste into .env.
// Usage:  npm run billing:plans -- --monthly 499 --yearly 4999 [--currency INR] [--name "AutoReel Studio"]
// Prices are in rupees (or main currency unit). Run once in TEST mode keys, once in LIVE mode keys.
import 'dotenv/config';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? [...a, [v.slice(2), arr[i + 1]]] : a), []));
const keyId = process.env.RAZORPAY_KEY_ID;
const secret = process.env.RAZORPAY_KEY_SECRET;
if (!keyId || !secret) { console.error('Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in server/.env first.'); process.exit(1); }
const currency = (args.currency || 'INR').toUpperCase();
const name = args.name || process.env.APP_NAME || 'AutoReel Studio';
const auth = `Basic ${Buffer.from(`${keyId}:${secret}`).toString('base64')}`;

async function create(period, price) {
  const res = await fetch('https://api.razorpay.com/v1/plans', {
    method: 'POST',
    headers: { Authorization: auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      period, interval: 1,
      item: { name: `${name} — ${period === 'monthly' ? 'Monthly' : 'Yearly'}`, amount: Math.round(Number(price) * 100), currency,
        description: `${name} ${period} subscription` },
    }),
  });
  const d = await res.json();
  if (!res.ok) throw new Error(d.error?.description || res.status);
  return d.id;
}

const out = [];
if (args.monthly) out.push(`RAZORPAY_PLAN_MONTHLY=${await create('monthly', args.monthly)}`);
if (args.yearly) out.push(`RAZORPAY_PLAN_YEARLY=${await create('yearly', args.yearly)}`);
if (!out.length) { console.error('Pass --monthly <price> and/or --yearly <price>'); process.exit(1); }
console.log(`\n✔ Plans created (${keyId.startsWith('rzp_test') ? 'TEST' : 'LIVE'} mode). Add these lines to server/.env:\n\n${out.join('\n')}\n`);
