import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';

export const NETWORKS = {
  instagram: { label: 'Instagram', short: 'IG' },
  youtube: { label: 'YouTube', short: 'YT' },
  linkedin: { label: 'LinkedIn', short: 'LI' },
};

export function NetBadge({ platform, size = 'md' }) {
  const n = NETWORKS[platform] || { short: '?' };
  return <span className={`netbadge nb-${platform} nb-${size}`} aria-hidden="true">{n.short}</span>;
}

export function Avatar({ src, name, platform }) {
  const [broken, setBroken] = useState(false);
  return (
    <span className="avatar">
      {src && !broken ? <img src={src} alt="" onError={() => setBroken(true)} /> : <span className="initial">{(name || '?').slice(0, 1).toUpperCase()}</span>}
      {platform && <NetBadge platform={platform} size="xs" />}
    </span>
  );
}

function CopyBtn({ text }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="ghost xs" onClick={async () => {
      try { await navigator.clipboard.writeText(text || ''); setDone(true); setTimeout(() => setDone(false), 1400); } catch { /* clipboard blocked */ }
    }}>{done ? 'Copied' : 'Copy'}</button>
  );
}

const EMPTY_KIT = { titles: [], youtube: { title: '', description: '', tags: [] }, instagram: { caption: '', hashtags: [] }, linkedin: { text: '', hashtags: [] } };

/**
 * kind: 'project' | 'poster'
 * onPublish(body) — called with { accounts, channels, privacy, mode }; returns results (posters) or starts a job (videos)
 */
export default function PublishPanel({ kind, id, mediaKind, ready, busy, onPublish, publications = [] }) {
  const [kit, setKit] = useState(null);
  const [kitBusy, setKitBusy] = useState(false);
  const [kitErr, setKitErr] = useState('');
  const [dirty, setDirty] = useState(false);
  const [tab, setTab] = useState(mediaKind === 'image' ? 'instagram' : 'youtube');
  const [accounts, setAccounts] = useState(null);
  const [channels, setChannels] = useState([]);
  const [selA, setSelA] = useState([]);
  const [selC, setSelC] = useState([]);
  const [privacy, setPrivacy] = useState('public');
  const [mode, setMode] = useState('addToQueue');
  const [msg, setMsg] = useState(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    api.get(`/api/kit/${kind}/${id}`).then((d) => setKit(d.kit)).catch(() => setKit(null));
    api.get('/api/social/accounts').then(setAccounts).catch(() => setAccounts([]));
    api.get('/api/buffer/channels').then(setChannels).catch(() => setChannels([]));
    api.get('/api/settings').then((s) => { setSelA(s.default_social || []); setSelC(s.default_channels || []); }).catch(() => {});
  }, [kind, id]);

  const generate = async () => {
    setKitBusy(true); setKitErr('');
    try { setKit((await api.post(`/api/kit/${kind}/${id}`)).kit); setDirty(false); }
    catch (e) { setKitErr(e.message); }
    setKitBusy(false);
  };
  const save = async () => {
    try { setKit((await api.put(`/api/kit/${kind}/${id}`, { kit })).kit); setDirty(false); }
    catch (e) { setKitErr(e.message); }
  };
  const k = kit || EMPTY_KIT;
  const edit = (net, field, value) => { setKit({ ...k, [net]: { ...k[net], [field]: value } }); setDirty(true); };
  const list = (s) => s.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);

  const usable = (accounts || []).filter((a) => a.status === 'active');
  const supports = (a) => !(mediaKind === 'image' && a.platform === 'youtube');
  const toggle = (arr, set, v) => set(arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
  const chosen = selA.filter((idv) => usable.some((a) => a.id === idv && supports(a))).length + selC.length;

  const publish = async () => {
    if (dirty) await save();
    setSending(true); setMsg(null);
    try {
      const r = await onPublish({ accounts: selA.filter((idv) => usable.some((a) => a.id === idv && supports(a))), channels: selC, privacy, mode });
      if (r?.results) {
        const ok = r.results.filter((x) => x.ok).length;
        setMsg({ ok: ok === r.results.length, text: `Published to ${ok} of ${r.results.length}`, results: r.results });
      } else setMsg({ ok: true, text: 'Publishing started — progress appears at the top of the page.' });
    } catch (e) { setMsg({ ok: false, text: e.message }); }
    setSending(false);
  };

  return (
    <div className="publish">
      {/* ---------------- Publish kit ---------------- */}
      <section className="card">
        <div className="cardhead">
          <div>
            <h3>Titles, descriptions & hashtags</h3>
            <p className="muted small">Written for each network. Edit anything; it's used when you publish.</p>
          </div>
          <div className="row">
            {dirty && <button className="ghost" onClick={save}>Save edits</button>}
            <button className="ghost" disabled={kitBusy} onClick={generate}>{kitBusy ? 'Writing…' : kit ? 'Rewrite with AI' : 'Write with AI'}</button>
          </div>
        </div>
        {kitErr && <p className="error">{kitErr}</p>}
        {!kit && !kitBusy ? (
          <div className="kit-empty">
            <p>Let the AI write a scroll-stopping title, a description and a hashtag set for YouTube, Instagram and LinkedIn.</p>
            <button className="btn" onClick={generate}>Write with AI</button>
          </div>
        ) : (
          <>
            {k.titles?.length > 0 && (
              <div className="hooks">
                <span className="muted small">Hook ideas — click to use as the YouTube title</span>
                <div className="hooklist">
                  {k.titles.map((t) => <button key={t} type="button" className="hook" onClick={() => edit('youtube', 'title', t)}>{t}</button>)}
                </div>
              </div>
            )}
            <div className="tabs" role="tablist">
              {Object.entries(NETWORKS).filter(([n]) => !(mediaKind === 'image' && n === 'youtube')).map(([n, v]) => (
                <button key={n} role="tab" aria-selected={tab === n} className={`tab ${tab === n ? 'on' : ''}`} onClick={() => setTab(n)}>
                  <NetBadge platform={n} size="xs" />{v.label}
                </button>
              ))}
            </div>
            {tab === 'youtube' && (
              <div className="kitfields">
                <div className="kf"><div className="kfhead"><span>Title <em>{k.youtube.title.length}/100</em></span><CopyBtn text={k.youtube.title} /></div>
                  <input value={k.youtube.title} maxLength={100} onChange={(e) => edit('youtube', 'title', e.target.value)} /></div>
                <div className="kf"><div className="kfhead"><span>Description</span><CopyBtn text={k.youtube.description} /></div>
                  <textarea rows={6} value={k.youtube.description} onChange={(e) => edit('youtube', 'description', e.target.value)} /></div>
                <div className="kf"><div className="kfhead"><span>Tags <em>search keywords</em></span><CopyBtn text={k.youtube.tags.join(', ')} /></div>
                  <textarea rows={2} value={k.youtube.tags.join(', ')} onChange={(e) => edit('youtube', 'tags', e.target.value.split(',').map((x) => x.trim()).filter(Boolean))} /></div>
              </div>
            )}
            {tab === 'instagram' && (
              <div className="kitfields">
                <div className="kf"><div className="kfhead"><span>Caption</span><CopyBtn text={`${k.instagram.caption}\n\n${k.instagram.hashtags.join(' ')}`} /></div>
                  <textarea rows={6} value={k.instagram.caption} onChange={(e) => edit('instagram', 'caption', e.target.value)} /></div>
                <div className="kf"><div className="kfhead"><span>Hashtags <em>{k.instagram.hashtags.length}/30</em></span><CopyBtn text={k.instagram.hashtags.join(' ')} /></div>
                  <div className="tagcloud">{k.instagram.hashtags.map((h) => (
                    <button key={h} type="button" className="tagchip" title="Remove" onClick={() => edit('instagram', 'hashtags', k.instagram.hashtags.filter((x) => x !== h))}>{h}<i>×</i></button>
                  ))}</div>
                  <input placeholder="Add hashtags, separated by spaces" onKeyDown={(e) => {
                    if (e.key !== 'Enter') return; e.preventDefault();
                    const add = list(e.currentTarget.value).map((t) => (t.startsWith('#') ? t : `#${t}`));
                    edit('instagram', 'hashtags', [...new Set([...k.instagram.hashtags, ...add])].slice(0, 30)); e.currentTarget.value = '';
                  }} /></div>
              </div>
            )}
            {tab === 'linkedin' && (
              <div className="kitfields">
                <div className="kf"><div className="kfhead"><span>Post</span><CopyBtn text={`${k.linkedin.text}\n\n${k.linkedin.hashtags.join(' ')}`} /></div>
                  <textarea rows={7} value={k.linkedin.text} onChange={(e) => edit('linkedin', 'text', e.target.value)} /></div>
                <div className="kf"><div className="kfhead"><span>Hashtags <em>3–5 work best</em></span><CopyBtn text={k.linkedin.hashtags.join(' ')} /></div>
                  <input value={k.linkedin.hashtags.join(' ')} onChange={(e) => edit('linkedin', 'hashtags', list(e.target.value).map((t) => (t.startsWith('#') ? t : `#${t}`)))} /></div>
              </div>
            )}
          </>
        )}
      </section>

      {/* ---------------- Destinations ---------------- */}
      <section className="card">
        <div className="cardhead">
          <div><h3>Publish to</h3><p className="muted small">Posts go straight to your connected accounts.</p></div>
          <Link className="ghost btnlink sm" to="/social">Manage accounts</Link>
        </div>
        {accounts === null ? <p className="muted">Loading accounts…</p> : usable.length === 0 && !channels.length ? (
          <div className="kit-empty">
            <p>No accounts connected yet. Connect Instagram, YouTube or LinkedIn once, then publish from here in one click.</p>
            <Link className="btn btnlink" to="/social">Connect accounts</Link>
          </div>
        ) : (
          <div className="dests">
            {usable.map((a) => {
              const ok = supports(a);
              return (
                <label key={a.id} className={`dest ${selA.includes(a.id) && ok ? 'on' : ''} ${ok ? '' : 'off'}`} title={ok ? '' : 'YouTube only accepts videos'}>
                  <input type="checkbox" disabled={!ok} checked={selA.includes(a.id) && ok} onChange={() => toggle(selA, setSelA, a.id)} />
                  <Avatar src={a.avatar} name={a.name} platform={a.platform} />
                  <span className="destname"><b>{a.name || a.username}</b><small>{ok ? NETWORKS[a.platform]?.label : 'Videos only'}</small></span>
                </label>
              );
            })}
            {(accounts || []).filter((a) => a.status !== 'active').map((a) => (
              <Link key={a.id} to="/social" className="dest off expired">
                <Avatar src={a.avatar} name={a.name} platform={a.platform} />
                <span className="destname"><b>{a.name}</b><small>Login expired — reconnect</small></span>
              </Link>
            ))}
            {channels.map((c) => (
              <label key={c.id} className={`dest ${selC.includes(c.id) ? 'on' : ''}`}>
                <input type="checkbox" checked={selC.includes(c.id)} onChange={() => toggle(selC, setSelC, c.id)} />
                <span className="avatar"><span className="initial">B</span></span>
                <span className="destname"><b>{c.name}</b><small>{c.service} via Buffer</small></span>
              </label>
            ))}
          </div>
        )}
        <div className="pubbar">
          {mediaKind === 'video' && selA.some((idv) => usable.find((a) => a.id === idv)?.platform === 'youtube') && (
            <label className="inline">YouTube visibility
              <select value={privacy} onChange={(e) => setPrivacy(e.target.value)}>
                <option value="public">Public</option><option value="unlisted">Unlisted</option><option value="private">Private</option>
              </select>
            </label>
          )}
          {selC.length > 0 && (
            <label className="inline">Buffer
              <select value={mode} onChange={(e) => setMode(e.target.value)}>
                <option value="addToQueue">Add to queue</option><option value="shareNow">Post now</option>
              </select>
            </label>
          )}
          <button className="btn rec" disabled={!ready || busy || sending || !chosen} onClick={publish}>
            {sending ? 'Publishing…' : chosen ? `Publish to ${chosen} account${chosen === 1 ? '' : 's'}` : 'Choose accounts'}
          </button>
        </div>
        {!ready && <p className="warn small">{mediaKind === 'video' ? 'Render the video first.' : 'Wait for the poster to finish rendering.'}</p>}
        {msg && (
          <div className={`pubresult ${msg.ok ? 'good' : 'bad'}`}>
            <b>{msg.text}</b>
            {msg.results?.map((r) => (
              <div key={r.channel}>{r.ok ? '✓' : '✕'} {r.channel}{r.url ? <> — <a href={r.url} target="_blank" rel="noreferrer">view post</a></> : ''}{r.error ? ` — ${r.error}` : ''}</div>
            ))}
          </div>
        )}
      </section>

      {publications.length > 0 && (
        <section className="card">
          <h3>Published</h3>
          <div className="history">
            {publications.map((x) => (
              <div key={x.id} className="hrow">
                <span className={`dotc ${x.status}`} />
                {NETWORKS[x.service] ? <NetBadge platform={x.service} size="xs" /> : <span className="muted small">{x.service}</span>}
                <span className="hname">{x.channel_name}</span>
                <span className="muted small">{new Date(String(x.created_at).replace(' ', 'T')).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</span>
                {x.post_url ? <a href={x.post_url} target="_blank" rel="noreferrer">View post</a> : x.error ? <span className="error small" title={x.error}>Failed</span> : null}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
