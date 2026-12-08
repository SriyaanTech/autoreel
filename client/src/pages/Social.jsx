import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Avatar, NetBadge, NETWORKS } from '../components/PublishPanel.jsx';

const ABOUT = {
  instagram: {
    posts: 'Reels and image posts',
    needs: 'A Professional (Business or Creator) Instagram account. Switch in the Instagram app: Settings → Account type and tools.',
  },
  youtube: {
    posts: 'Videos and Shorts (vertical videos under 3 minutes)',
    needs: 'A Google account with a YouTube channel.',
  },
  linkedin: {
    posts: 'Videos and image posts on your profile',
    needs: 'Any LinkedIn account. LinkedIn asks you to log in again about every 60 days.',
  },
};

export default function Social() {
  const { user, refresh } = useAuth();
  const loc = useLocation();
  const nav = useNavigate();
  const [providers, setProviders] = useState(null);
  const [accounts, setAccounts] = useState(null);
  const [note, setNote] = useState(null);

  const load = () => {
    api.get('/api/social/providers').then(setProviders).catch(() => setProviders({}));
    api.get('/api/social/accounts').then(setAccounts).catch(() => setAccounts([]));
  };
  useEffect(() => {
    load();
    const q = new URLSearchParams(loc.search);
    if (q.get('connected')) { setNote({ ok: true, text: `${NETWORKS[q.get('connected')]?.label || 'Account'} connected. You can publish to it from any video or poster.` }); refresh(); }
    if (q.get('error')) setNote({ ok: false, text: q.get('error') });
    if (q.toString()) nav('/social', { replace: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const connect = (platform) => { window.location.href = `/api/social/connect/${platform}`; };
  const disconnect = async (a) => {
    if (!confirm(`Disconnect ${a.name} (${a.label})? Scheduled Autopilot posts won't go to it any more.`)) return;
    await api.del(`/api/social/accounts/${a.id}`);
    load(); refresh();
  };

  return (
    <div className="page narrow">
      <header className="pagehead">
        <div>
          <h1>Social accounts</h1>
          <p className="muted">Connect once, then publish videos and posters straight from AutoReel. You log in on each network's own page — we never see your password.</p>
        </div>
      </header>
      {note && <div className={`notice ${note.ok ? 'good' : 'bad'}`}>{note.text}</div>}

      <div className="netlist">
        {providers && Object.keys(NETWORKS).map((platform) => {
          const pv = providers[platform] || {};
          const mine = (accounts || []).filter((a) => a.platform === platform);
          return (
            <section key={platform} className={`netcard net-${platform}`}>
              <header>
                <NetBadge platform={platform} size="lg" />
                <div className="netinfo">
                  <h3>{NETWORKS[platform].label}</h3>
                  <p className="muted small">{ABOUT[platform].posts}</p>
                </div>
                {pv.configured
                  ? <button className={mine.length ? 'ghost' : 'btn'} onClick={() => connect(platform)}>{mine.length ? 'Add another' : 'Connect'}</button>
                  : <span className="muted small">Not available yet</span>}
              </header>

              {mine.length > 0 && (
                <ul className="acctlist">
                  {mine.map((a) => (
                    <li key={a.id} className={a.status !== 'active' ? 'expired' : ''}>
                      <Avatar src={a.avatar} name={a.name} />
                      <div className="acctname">
                        <b>{a.name || a.username}</b>
                        <small className={a.status === 'active' ? 'muted' : 'error'}>
                          {a.status === 'active' ? (a.username ? `@${a.username.replace(/^@/, '')}` : 'Connected') : 'Login expired — reconnect to keep posting'}
                        </small>
                      </div>
                      {a.status !== 'active' && <button className="btn sm" onClick={() => connect(platform)}>Reconnect</button>}
                      <button className="ghost sm danger" onClick={() => disconnect(a)}>Disconnect</button>
                    </li>
                  ))}
                </ul>
              )}
              {!mine.length && <p className="needs">{ABOUT[platform].needs}</p>}
              {!pv.configured && user?.is_admin && (
                <p className="adminnote">
                  Admin: add this network's developer-app keys to <code>server/.env</code> (see README → “Direct posting”).
                  {pv.redirectUri && <> Redirect URL to register: <code>{pv.redirectUri}</code></>}
                </p>
              )}
              {pv.configured && user?.is_admin && pv.redirectUri && <p className="adminnote">Redirect URL registered with {NETWORKS[platform].label}: <code>{pv.redirectUri}</code></p>}
            </section>
          );
        })}
      </div>
    </div>
  );
}
