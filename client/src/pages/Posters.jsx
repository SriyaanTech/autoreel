import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, fileUrl } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Empty, Field, Status } from '../components.jsx';

export const PENDING = ['queued', 'writing', 'imaging', 'rendering'];

export default function Posters() {
  const nav = useNavigate();
  const { capabilities } = useAuth();
  const [meta, setMeta] = useState(null);
  const [list, setList] = useState(null);
  const [f, setF] = useState({ prompt: '', size: 'post', templates: ['bold', 'split', 'gradient'], bg_source: 'stock', manualOn: false,
    manual: { headline: '', subheadline: '', points: '', cta: '', footer: '' } });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const load = () => api.get('/api/posters').then(setList).catch((e) => { setErr(e.message); setList([]); });
  useEffect(() => { api.get('/api/posters/meta').then(setMeta).catch(() => {}); load(); }, []);
  useEffect(() => {
    if (!list?.some((p) => PENDING.includes(p.status))) return;
    const t = setTimeout(load, 2500);
    return () => clearTimeout(t);
  }, [list]);

  const toggleT = (t) => setF({ ...f, templates: f.templates.includes(t) ? f.templates.filter((x) => x !== t) : [...f.templates, t].slice(-4) });
  const setM = (k) => (e) => setF({ ...f, manual: { ...f.manual, [k]: e.target.value } });

  const create = async (e) => {
    e.preventDefault(); setBusy(true); setErr('');
    try {
      const body = { prompt: f.prompt, size: f.size, templates: f.templates, bg_source: f.bg_source };
      if (f.manualOn) body.manual = { ...f.manual, points: f.manual.points.split('\n').map((x) => x.trim()).filter(Boolean), headline: f.manual.headline || f.prompt };
      const r = await api.post('/api/posters', body);
      await load();
      if (r.ids.length === 1) nav(`/posters/${r.ids[0]}`);
    } catch (e2) { setErr(e2.message); }
    setBusy(false);
  };

  return (
    <div className="page wide">
      <header className="pagehead"><div><h1>Posters</h1><p className="muted">Sale posts, event flyers, thumbnails and stories — AI copy, a photo, your brand, as a ready-to-post PNG.</p></div></header>

      <div className="postergrid">
        <form className="card form" onSubmit={create}>
          <h3>New poster</h3>
          <Field label="What's it for?" hint="Include the facts: offer, dates, place, price, website — they're kept exactly.">
            <textarea rows={4} value={f.prompt} onChange={(e) => setF({ ...f, prompt: e.target.value })} required
              placeholder="Diwali sale at Chai Corner, flat 40% off all blends, Nov 1–7, chaicorner.in" />
          </Field>
          <Field label="Size">
            <select value={f.size} onChange={(e) => setF({ ...f, size: e.target.value })}>
              {meta && Object.entries(meta.sizes).map(([k, s]) => <option key={k} value={k}>{s.label} — {s.w}×{s.h}</option>)}
            </select>
          </Field>
          <Field label="Designs (pick up to 4 — one poster each)">
            <div className="tpls">
              {meta && Object.entries(meta.templates).map(([k, label]) => (
                <button type="button" key={k} className={`tpl t-${k} ${f.templates.includes(k) ? 'on' : ''}`} onClick={() => toggleT(k)}>
                  <i /><b>{k}</b><span>{label.split('—')[1]}</span>
                </button>
              ))}
            </div>
          </Field>
          <Field label="Background">
            <div className="radios">
              <label><input type="radio" checked={f.bg_source === 'stock'} onChange={() => setF({ ...f, bg_source: 'stock' })} /> Stock photo <small className="muted">({capabilities?.stockPhotos || 'Openverse'}{capabilities?.stockVideo ? ' + Pixabay/Pexels' : ''})</small></label>
              <label><input type="radio" checked={f.bg_source === 'ai'} onChange={() => setF({ ...f, bg_source: 'ai' })} /> AI-generated image {!capabilities?.aiImage && <small className="warn">(add a Cloudflare key)</small>}</label>
              <label><input type="radio" checked={f.bg_source === 'none'} onChange={() => setF({ ...f, bg_source: 'none' })} /> Brand colours only</label>
            </div>
          </Field>
          <label className="checkline"><input type="checkbox" checked={f.manualOn} onChange={(e) => setF({ ...f, manualOn: e.target.checked })} /> Write the text myself (no AI)</label>
          {f.manualOn && (
            <div className="manual">
              <Field label="Headline"><input value={f.manual.headline} onChange={setM('headline')} /></Field>
              <Field label="Subheadline"><input value={f.manual.subheadline} onChange={setM('subheadline')} /></Field>
              <Field label="Points (one per line, up to 3)"><textarea rows={3} value={f.manual.points} onChange={setM('points')} /></Field>
              <div className="cols2">
                <Field label="Button text"><input value={f.manual.cta} onChange={setM('cta')} /></Field>
                <Field label="Footer (date / web / phone)"><input value={f.manual.footer} onChange={setM('footer')} /></Field>
              </div>
            </div>
          )}
          {err && <p className="error">{err}</p>}
          <button className="btn full" disabled={busy || !f.templates.length}>{busy ? 'Starting…' : `Create ${f.templates.length} poster${f.templates.length === 1 ? '' : 's'}`}</button>
        </form>

        <div>
          {list === null ? <p className="muted">Loading…</p> : list.length === 0 ? (
            <Empty title="No posters yet"><p>Describe one on the left — you'll get a design per template to choose from.</p></Empty>
          ) : (
            <div className="pgallery">
              {list.map((p) => (
                <Link key={p.id} to={`/posters/${p.id}`} className={`pthumb sz-${p.size}`}>
                  {p.imageUrl ? <img src={fileUrl(p.imageUrl)} alt={p.headline || ''} /> : <div className="ph">{PENDING.includes(p.status) ? <span className="spin" /> : '—'}</div>}
                  <div className="pmeta"><span>{p.headline || p.prompt}</span><Status value={p.status} /></div>
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
