import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { Field } from '../components.jsx';

export const STYLE_OPTIONS = [
  ['bold', 'Bold — big uppercase captions, highlight box, colour wipes'],
  ['neon', 'Neon — glowing type, flash cuts, punch-in zooms'],
  ['minimal', 'Minimal — clean lower captions, soft crossfades'],
];

export default function NewProject() {
  const nav = useNavigate();
  const [f, setF] = useState({
    topic: '', format: 'vertical', target_duration: 45, tone: 'energetic, informative', audience: '',
    style_preset: 'bold', media_provider: 'pexels', autopilot: true, auto_publish: false,
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });

  useEffect(() => {
    api.get('/api/settings').then((s) => setF((x) => ({ ...x, style_preset: s.default_style, media_provider: s.default_media_provider }))).catch(() => {});
  }, []);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try {
      const p = await api.post('/api/projects', f);
      nav(`/project/${p.id}`);
    } catch (e2) { setErr(e2.message); setBusy(false); }
  };

  return (
    <div className="page narrow">
      <header className="pagehead"><div><h1>New video</h1><p className="muted">Give it a topic. Everything else has sensible defaults.</p></div></header>
      <form className="card form" onSubmit={submit}>
        <Field label="Topic / idea" hint="Be specific — e.g. “Why Mumbai local trains never stop running, explained in 45s”">
          <textarea rows={3} value={f.topic} onChange={set('topic')} required autoFocus />
        </Field>
        <div className="cols3">
          <Field label="Format">
            <select value={f.format} onChange={set('format')}>
              <option value="vertical">9:16 — Reels / Shorts / TikTok</option>
              <option value="horizontal">16:9 — YouTube</option>
              <option value="square">1:1 — Feed</option>
            </select>
          </Field>
          <Field label="Length (seconds)">
            <input type="number" min={10} max={600} value={f.target_duration} onChange={set('target_duration')} />
          </Field>
          <Field label="Footage source">
            <select value={f.media_provider} onChange={set('media_provider')}>
              <option value="pexels">Stock footage (Pixabay / Pexels)</option>
              <option value="ai">AI-generated clips (Replicate)</option>
            </select>
          </Field>
        </div>
        <div className="cols2">
          <Field label="Tone"><input value={f.tone} onChange={set('tone')} /></Field>
          <Field label="Audience"><input value={f.audience} onChange={set('audience')} placeholder="e.g. Indian college students" /></Field>
        </div>
        <Field label="Edit style">
          <div className="styles">
            {STYLE_OPTIONS.map(([v, l]) => (
              <button type="button" key={v} className={`stylepick ${f.style_preset === v ? 'on' : ''} sp-${v}`} onClick={() => setF({ ...f, style_preset: v })}>
                <b>{v}</b><span>{l.split('—')[1]}</span>
              </button>
            ))}
          </div>
        </Field>
        <div className="checks">
          <label><input type="checkbox" checked={f.autopilot} onChange={set('autopilot')} /> Make it now, from research through to the finished video</label>
          <label><input type="checkbox" checked={f.auto_publish} onChange={set('auto_publish')} /> Auto-upload to my default Buffer channels when done</label>
        </div>
        {err && <p className="error">{err}</p>}
        <div className="actions"><button className="btn" disabled={busy}>{busy ? 'Creating…' : f.autopilot ? 'Create & start production' : 'Create project'}</button></div>
      </form>
    </div>
  );
}
