import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, money } from '../api.js';
import { Avatar, NetBadge } from '../components/PublishPanel.jsx';

const fmt = (d) => (d ? new Date(String(d).replace(' ', 'T')).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const ACCESS = {
  admin: 'Admin', billing_off: 'Full access', subscription: 'Paying', trial: 'On trial', trial_ended: 'Trial ended', none: 'No plan',
};
const accessLabel = (u) => (u.status === 'suspended' ? 'Suspended' : ACCESS[u.access.reason] || u.access.reason.replace(/_/g, ' '));
const accessTone = (u) => (u.status === 'suspended' ? 'bad' : u.access.active ? (u.access.reason === 'trial' ? 'warn' : 'good') : 'bad');

/* =============================== list =============================== */
export default function Admin() {
  const [users, setUsers] = useState(null);
  const [ov, setOv] = useState(null);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('all');
  const [err, setErr] = useState('');
  useEffect(() => {
    api.get('/api/admin/users').then(setUsers).catch((e) => setErr(e.message));
    api.get('/api/admin/overview').then(setOv).catch(() => {});
  }, []);

  const shown = useMemo(() => (users || []).filter((u) => {
    const text = `${u.email} ${u.name || ''}`.toLowerCase();
    if (q && !text.includes(q.toLowerCase())) return false;
    if (filter === 'paying') return u.access.reason === 'subscription';
    if (filter === 'trial') return u.access.reason === 'trial';
    if (filter === 'inactive') return !u.access.active;
    if (filter === 'suspended') return u.status === 'suspended';
    return true;
  }), [users, q, filter]);

  if (!users) return <div className="page"><p className="muted">{err || 'Loading…'}</p></div>;
  return (
    <div className="page wide">
      <header className="pagehead"><div><h1>Admin</h1><p className="muted">Everyone who has signed up, their plan, and what they've connected.</p></div></header>

      {ov && (
        <div className="kpis">
          <div className="kpi"><b>{ov.users}</b><span>accounts</span></div>
          <div className="kpi"><b>{ov.paying}</b><span>paying</span></div>
          <div className="kpi"><b>{ov.trial}</b><span>on trial</span></div>
          <div className="kpi"><b>{money(ov.revenue.last30)}</b><span>collected, last 30 days</span></div>
          <div className="kpi"><b>{ov.postsLast30}</b><span>posts published, last 30 days</span></div>
          <div className="kpi"><b>{Object.values(ov.social).reduce((a, b) => a + b, 0)}</b><span>social accounts connected</span></div>
        </div>
      )}
      {ov && !ov.billingEnabled && <p className="muted small">Billing is off (Razorpay keys not set), so every account has full access.</p>}

      <section className="card">
        <div className="toolbar">
          <input type="search" placeholder="Search name or email" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="seg">
            {[['all', 'All'], ['paying', 'Paying'], ['trial', 'Trial'], ['inactive', 'No access'], ['suspended', 'Suspended']].map(([k, l]) => (
              <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{l}</button>
            ))}
          </div>
        </div>
        <div className="tablewrap">
          <table className="table">
            <thead><tr><th>Customer</th><th>Status</th><th>Plan</th><th>Joined</th><th>Last login</th><th className="num">Videos</th><th className="num">Posters</th><th className="num">Socials</th><th className="num">Paid</th></tr></thead>
            <tbody>{shown.map((u) => (
              <tr key={u.id}>
                <td><Link to={`/admin/users/${u.id}`} className="userlink"><b>{u.name || u.email}</b><small>{u.email}</small></Link></td>
                <td><span className={`tag ${accessTone(u)}`}>{accessLabel(u)}</span>{u.is_admin && accessLabel(u) !== 'Admin' && <span className="tag">Admin</span>}</td>
                <td>{u.access.plan ? `${u.access.plan === 'yearly' ? 'Yearly' : 'Monthly'}` : '—'}</td>
                <td>{fmt(u.created_at)}</td>
                <td>{fmt(u.last_login_at)}</td>
                <td className="num">{u.videos}</td><td className="num">{u.posters}</td><td className="num">{u.social}</td>
                <td className="num">{Number(u.paid) ? money(Number(u.paid)) : '—'}</td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={9} className="muted">No accounts match.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

/* =============================== one user =============================== */
export function AdminUser() {
  const { id } = useParams();
  const nav = useNavigate();
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [note, setNote] = useState(null);
  const [temp, setTemp] = useState('');
  const load = () => api.get(`/api/admin/users/${id}`).then(setD).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (fn, okText) => {
    setNote(null);
    try { await fn(); setNote({ ok: true, text: okText }); await load(); }
    catch (e) { setNote({ ok: false, text: e.message }); }
  };
  if (!d) return <div className="page"><p className="muted">{err || 'Loading…'}</p></div>;
  const u = d.user;
  const suspended = u.status === 'suspended';

  return (
    <div className="page wide">
      <Link to="/admin" className="back">All accounts</Link>
      <header className="pagehead">
        <div>
          <h1>{u.name || u.email}</h1>
          <p className="muted">{u.email}. Joined {fmt(u.created_at)}, last login {fmt(u.last_login_at)}, {d.activeSessions} active session{d.activeSessions === 1 ? '' : 's'}.</p>
        </div>
        <div className="headactions">
          <span className={`tag ${suspended ? 'bad' : d.access.active ? 'good' : 'bad'}`}>{suspended ? 'Suspended' : ACCESS[d.access.reason] || d.access.reason}</span>
          {u.is_admin && <span className="tag">Admin</span>}
        </div>
      </header>
      {note && <div className={`notice ${note.ok ? 'good' : 'bad'}`}>{note.text}</div>}
      {temp && (
        <div className="notice good">
          Temporary password: <code className="big">{temp}</code>
          <button className="ghost xs" onClick={() => navigator.clipboard?.writeText(temp)}>Copy</button>
          <span className="muted small"> Share it privately. They can change it after logging in.</span>
        </div>
      )}

      <div className="admingrid">
        <div>
          <section className="card">
            <h3>Plan & billing</h3>
            <dl className="facts">
              <dt>Access</dt><dd>{d.access.active ? 'Can use the app' : 'Locked — needs a plan'} ({d.access.reason.replace(/_/g, ' ')})</dd>
              <dt>Trial ends</dt><dd>{fmt(u.trial_ends_at)}</dd>
              <dt>Subscription</dt><dd>{d.subscriptions[0] ? `${d.subscriptions[0].plan_key} · ${d.subscriptions[0].status} · renews/ends ${fmt(d.subscriptions[0].current_end)}` : 'None'}</dd>
              <dt>Total paid</dt><dd>{money(d.payments.reduce((a, p) => a + Number(p.amount || 0), 0))} in {d.payments.length} payment{d.payments.length === 1 ? '' : 's'}</dd>
            </dl>
            <div className="row wrap">
              <button className="ghost sm" onClick={() => act(() => api.post(`/api/admin/users/${id}/trial`, { days: 7 }), 'Added 7 trial days')}>Add 7 trial days</button>
              <button className="ghost sm" onClick={() => act(() => api.post(`/api/admin/users/${id}/trial`, { days: 30 }), 'Added 30 trial days')}>Add 30 days</button>
              <button className="ghost sm" onClick={() => act(() => api.post(`/api/admin/users/${id}/end-trial`), 'Trial ended')}>End trial</button>
            </div>
          </section>

          <section className="card">
            <h3>Connected social accounts</h3>
            {!d.social.length ? <p className="muted">None connected.</p> : (
              <ul className="acctlist">
                {d.social.map((a) => (
                  <li key={a.id} className={a.status !== 'active' ? 'expired' : ''}>
                    <Avatar src={a.avatar} name={a.name} platform={a.platform} />
                    <div className="acctname"><b>{a.name || a.username}</b><small className={a.status === 'active' ? 'muted' : 'error'}>{a.status === 'active' ? `Connected ${fmt(a.created_at)}` : a.last_error || 'Expired'}</small></div>
                    <button className="ghost sm danger" onClick={() => confirm(`Disconnect ${a.name}?`) && act(() => api.del(`/api/admin/users/${id}/social/${a.id}`), 'Account disconnected')}>Disconnect</button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card">
            <h3>Recent posts</h3>
            {!d.publications.length ? <p className="muted">Nothing published yet.</p> : (
              <div className="history">
                {d.publications.map((x, i) => (
                  <div key={i} className="hrow">
                    <span className={`dotc ${x.status}`} />
                    {['instagram', 'youtube', 'linkedin'].includes(x.service) ? <NetBadge platform={x.service} size="xs" /> : <span className="muted small">{x.service}</span>}
                    <span className="hname">{x.channel_name}</span>
                    <span className="muted small">{fmt(x.created_at)}</span>
                    {x.post_url ? <a href={x.post_url} target="_blank" rel="noreferrer">View</a> : x.error ? <span className="error small" title={x.error}>Failed</span> : null}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        <div>
          <section className="card">
            <h3>Account actions</h3>
            <div className="actionlist">
              {suspended
                ? <button className="btn" onClick={() => act(() => api.post(`/api/admin/users/${id}/activate`), 'Account reactivated')}>Reactivate account</button>
                : <button className="ghost" onClick={() => confirm('Suspend this account? They are signed out immediately and can’t log in.') && act(() => api.post(`/api/admin/users/${id}/suspend`), 'Account suspended')}>Suspend account</button>}
              <button className="ghost" onClick={async () => {
                if (!confirm('Create a new temporary password? Their current password stops working and they are signed out.')) return;
                try { const r = await api.post(`/api/admin/users/${id}/reset-password`); setTemp(r.tempPassword); setNote(null); } catch (e) { setNote({ ok: false, text: e.message }); }
              }}>Reset password</button>
              <button className="ghost" onClick={() => act(() => api.post(`/api/admin/users/${id}/admin`, { isAdmin: !u.is_admin }), u.is_admin ? 'Admin access removed' : 'Made admin')}>
                {u.is_admin ? 'Remove admin access' : 'Make admin'}
              </button>
            </div>
            <div className="dangerzone">
              <b>Delete account</b>
              <p className="muted small">Removes the account, all videos, posters, keys and connections. This can’t be undone.</p>
              <button className="ghost danger" onClick={async () => {
                const c = prompt('Type DELETE to permanently delete this account');
                if (c !== 'DELETE') return;
                try { await api.del(`/api/admin/users/${id}`, { confirm: 'delete' }); nav('/admin'); } catch (e) { setNote({ ok: false, text: e.message }); }
              }}>Delete account…</button>
            </div>
          </section>

          <section className="card">
            <h3>Content</h3>
            <p className="muted small">{d.projects.length} recent videos and {d.posters.length} recent posters</p>
            <ul className="plainlist">
              {d.projects.slice(0, 6).map((p) => <li key={`v${p.id}`}>🎬 {p.title} <span className="muted small">{p.status}</span></li>)}
              {d.posters.slice(0, 6).map((p) => <li key={`p${p.id}`}>🖼 {p.headline || 'Poster'} <span className="muted small">{p.status}</span></li>)}
            </ul>
          </section>

          {d.payments.length > 0 && (
            <section className="card">
              <h3>Payments</h3>
              <ul className="plainlist">
                {d.payments.map((p) => <li key={p.razorpay_payment_id}>{fmt(p.created_at)} — {p.amount ? money(p.amount, p.currency || 'INR') : '—'} <span className="muted small">{p.status}</span></li>)}
              </ul>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
