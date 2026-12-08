import { useEffect, useState } from 'react';
import { api, money } from '../api.js';
import { useAuth, daysLeft } from '../auth.jsx';
import { Empty } from '../components.jsx';

function loadCheckout() {
  return new Promise((resolve, reject) => {
    if (window.Razorpay) return resolve();
    const s = document.createElement('script');
    s.src = 'https://checkout.razorpay.com/v1/checkout.js';
    s.onload = resolve;
    s.onerror = () => reject(new Error('Could not load Razorpay Checkout — check your connection or ad-blocker'));
    document.body.appendChild(s);
  });
}

const fmtDate = (d) => (d ? new Date(String(d).replace(' ', 'T')).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const STATUS_TEXT = {
  active: 'Active', authenticated: 'Active (first payment received)', pending: 'Payment retrying — update your payment method if it keeps failing',
  halted: 'Payments failed — subscription paused', cancelled: 'Cancelled', completed: 'Completed', expired: 'Expired', created: 'Awaiting payment',
};

export default function Billing() {
  const { refresh, user } = useAuth();
  const [status, setStatus] = useState(null);
  const [plans, setPlans] = useState(null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [note, setNote] = useState('');

  const load = async () => {
    const [s, p] = await Promise.all([api.get('/api/billing/status'), api.get('/api/billing/plans')]);
    setStatus(s); setPlans(p);
  };
  useEffect(() => { load().catch((e) => setErr(e.message)); }, []);

  const subscribe = async (planKey) => {
    setBusy(planKey); setErr(''); setNote('');
    try {
      await loadCheckout();
      const s = await api.post('/api/billing/subscribe', { plan: planKey });
      const rzp = new window.Razorpay({
        key: s.keyId,
        subscription_id: s.subscriptionId,
        name: s.name,
        description: planKey === 'yearly' ? 'Yearly plan' : 'Monthly plan',
        prefill: s.prefill,
        theme: { color: '#FFD400' },
        handler: async (resp) => {
          try {
            await api.post('/api/billing/verify', resp);
            setNote('Payment successful — welcome aboard! 🎉');
            await refresh(); await load();
          } catch (e) { setErr(e.message); }
          setBusy('');
        },
        modal: { ondismiss: () => setBusy('') },
      });
      rzp.on('payment.failed', (r) => { setErr(r.error?.description || 'Payment failed'); setBusy(''); });
      rzp.open();
    } catch (e) { setErr(e.message); setBusy(''); }
  };

  const cancel = async () => {
    if (!confirm('Cancel your subscription? You keep access until the end of the current billing period.')) return;
    setBusy('cancel');
    try { await api.post('/api/billing/cancel', {}); setNote('Subscription will end at the end of this billing period.'); await refresh(); await load(); }
    catch (e) { setErr(e.message); }
    setBusy('');
  };

  if (!status || !plans) return <div className="page"><p className="muted">{err || 'Loading…'}</p></div>;
  const a = status.access;
  const sub = a.subscription;
  const hasLiveSub = sub && ['active', 'authenticated', 'pending'].includes(sub.status) && !sub.cancelAtCycleEnd;

  return (
    <div className="page narrow">
      <header className="pagehead"><div><h1>Billing</h1><p className="muted">Secure payments by Razorpay — cards, UPI Autopay and netbanking.</p></div></header>
      {err && <p className="error">{err}</p>}
      {note && <p className="okmsg">{note}</p>}

      <section className="card">
        <h3>Your plan</h3>
        {a.reason === 'admin' ? <p>You're an <b>admin</b> — full access, no subscription needed.</p>
          : a.reason === 'billing_off' ? <p>Billing isn't configured on this server yet, so every account has full access.</p>
          : sub && a.reason === 'subscription' ? (
            <div className="planstat">
              <div><small>Plan</small><b>{sub.plan === 'yearly' ? 'Yearly' : 'Monthly'}</b></div>
              <div><small>Status</small><b>{STATUS_TEXT[sub.status] || sub.status}</b></div>
              <div><small>{sub.cancelAtCycleEnd || sub.status === 'cancelled' ? 'Access until' : 'Renews on'}</small><b>{fmtDate(sub.currentEnd)}</b></div>
            </div>
          ) : a.reason === 'trial' ? <p>Free trial — <b>{daysLeft(a.trialEndsAt)} days left</b> (ends {fmtDate(a.trialEndsAt)}). Subscribe any time; you won't lose your work.</p>
          : <p className="warn">{sub ? STATUS_TEXT[sub.status] || 'Your subscription is not active.' : a.reason === 'trial_ended' ? 'Your free trial has ended.' : 'Choose a plan to get started.'}{sub || a.reason === 'trial_ended' ? ' Choose a plan below to continue.' : ''}</p>}
        {sub && a.reason === 'subscription' && !hasLiveSub && <p className="muted">You can subscribe again after {fmtDate(sub.currentEnd)}.</p>}
        {hasLiveSub && <div className="actions"><button className="ghost danger" disabled={busy === 'cancel'} onClick={cancel}>Cancel subscription</button></div>}
      </section>

      {plans.enabled && a.reason !== 'subscription' && a.reason !== 'admin' && (
        <div className="plans">
          {plans.plans.map((p) => (
            <div key={p.key} className={`plan ${p.key === 'yearly' ? 'best' : ''}`}>
              <h3>{p.key === 'yearly' ? 'Yearly' : 'Monthly'}</h3>
              <div className="price">{money(p.amount, p.currency)}<small>/{p.key === 'yearly' ? 'year' : 'month'}</small></div>
              <p className="muted">{p.description || (p.key === 'yearly' ? 'Best value — billed once a year.' : 'Billed monthly. Cancel any time.')}</p>
              <button className="btn" disabled={Boolean(busy)} onClick={() => subscribe(p.key)}>{busy === p.key ? 'Opening checkout…' : 'Subscribe'}</button>
            </div>
          ))}
          {!plans.plans.length && <Empty title="No plans configured"><p>Set RAZORPAY_PLAN_MONTHLY / RAZORPAY_PLAN_YEARLY on the server.</p></Empty>}
        </div>
      )}

      {status.payments.length > 0 && (
        <section className="card">
          <h3>Payment history</h3>
          <table className="table">
            <thead><tr><th>Date</th><th>Payment</th><th>Amount</th><th>Status</th></tr></thead>
            <tbody>{status.payments.map((p) => (
              <tr key={p.razorpay_payment_id}><td>{fmtDate(p.created_at)}</td><td><code>{p.razorpay_payment_id}</code></td>
                <td>{p.amount ? money(p.amount, p.currency || 'INR') : '—'}</td><td>{p.status}</td></tr>
            ))}</tbody>
          </table>
        </section>
      )}
      <p className="muted small">Signed in as {user.email}. Need an invoice or a refund? Reply to your Razorpay payment email.</p>
    </div>
  );
}
