import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, fileUrl, fileToDataUrl } from '../api.js';
import { Field, Status } from '../components.jsx';
import { PENDING } from './Posters.jsx';
import PublishPanel from '../components/PublishPanel.jsx';

export default function PosterEditor() {
  const { id } = useParams();
  const nav = useNavigate();
  const [p, setP] = useState(null);
  const [meta, setMeta] = useState(null);
  const [edit, setEdit] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [err, setErr] = useState('');
  const [bgQuery, setBgQuery] = useState('');
  const [v, setV] = useState(0);

  const load = useCallback(async () => {
    const d = await api.get(`/api/posters/${id}`);
    setP(d);
    setV((x) => x + 1);
    if (!dirty) {
      setEdit({ headline: d.headline || '', subheadline: d.subheadline || '', points: (d.points || []).join('\n'), cta: d.cta || '', footer: d.footer || '',
        caption: d.caption || '', hashtags: (d.hashtags || []).join(' '), template: d.template, size: d.size });
      setBgQuery(d.image_query || '');
    }
    return d;
  }, [id, dirty]);

  useEffect(() => {
    load().catch((e) => setErr(e.message));
    api.get('/api/posters/meta').then(setMeta).catch(() => {});
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!p || !PENDING.includes(p.status)) return;
    const t = setTimeout(() => load().catch(() => {}), 2000);
    return () => clearTimeout(t);
  }, [p, load]);

  if (!p || !edit) return <div className="page"><p className="muted">{err || 'Loading…'}</p></div>;
  const busy = PENDING.includes(p.status);
  const set = (k) => (e) => { setEdit({ ...edit, [k]: e.target.value }); setDirty(true); };

  const saveAndRender = async () => {
    setErr('');
    try {
      await api.put(`/api/posters/${id}`, { ...edit, points: edit.points.split('\n').map((x) => x.trim()).filter(Boolean), hashtags: edit.hashtags.split(/\s+/).filter(Boolean) });
      setDirty(false);
      await api.post(`/api/posters/${id}/render`);
      await load();
    } catch (e) { setErr(e.message); }
  };
  const newBg = async (body) => {
    setErr('');
    try { await api.post(`/api/posters/${id}/background`, body); await load(); } catch (e) { setErr(e.message); }
  };
  const upload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) return setErr('Image is too large (max 8 MB)');
    newBg({ dataUrl: await fileToDataUrl(file) });
    e.target.value = '';
  };
  const duplicate = async (template) => {
    const r = await api.post(`/api/posters/${id}/duplicate`, { template });
    nav(`/posters/${r.id}`);
  };

  return (
    <div className="page wide">
      <header className="pagehead">
        <div><h1 className="title">{p.headline || 'Poster'}</h1><p className="muted">{p.prompt}</p></div>
        <div className="headactions">
          <Status value={p.status} />
          {p.imageUrl && <a className="btn btnlink" href={fileUrl(p.imageUrl)} download={`poster-${id}.png`}>⬇ Download PNG</a>}
          <button className="ghost danger" onClick={async () => { if (confirm('Delete this poster?')) { await api.del(`/api/posters/${id}`); nav('/posters'); } }}>Delete</button>
        </div>
      </header>
      {err && <p className="error">{err}</p>}
      {p.error && <p className={p.status === 'error' ? 'error' : 'warn'}>{p.error}</p>}

      <div className="editgrid">
        <div className={`posterview sz-${p.size}`}>
          {p.imageUrl ? <img key={v} src={`${fileUrl(p.imageUrl)}?v=${v}`} alt="" className={busy ? 'dim' : ''} /> : <div className="ph" />}
          {busy && <div className="overlay"><span className="spin" />{p.status === 'writing' ? 'Writing copy…' : p.status === 'imaging' ? 'Getting the image…' : 'Rendering…'}</div>}
        </div>

        <div>
          <section className="card form">
            <div className="cardhead"><h3>Text</h3><button className="btn" disabled={busy} onClick={saveAndRender}>{dirty ? 'Save & re-render' : 'Re-render'}</button></div>
            <Field label="Headline"><input value={edit.headline} onChange={set('headline')} /></Field>
            <Field label="Subheadline"><textarea rows={2} value={edit.subheadline} onChange={set('subheadline')} /></Field>
            <Field label="Points (one per line, up to 3)"><textarea rows={3} value={edit.points} onChange={set('points')} /></Field>
            <div className="cols2">
              <Field label="Button text"><input value={edit.cta} onChange={set('cta')} /></Field>
              <Field label="Footer"><input value={edit.footer} onChange={set('footer')} /></Field>
            </div>
            <div className="cols2">
              <Field label="Design">
                <select value={edit.template} onChange={set('template')}>{meta && Object.entries(meta.templates).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
              </Field>
              <Field label="Size">
                <select value={edit.size} onChange={set('size')}>{meta && Object.entries(meta.sizes).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}</select>
              </Field>
            </div>
          </section>

          <section className="card form">
            <h3>Background</h3>
            <div className="row wrap">
              <input value={bgQuery} onChange={(e) => setBgQuery(e.target.value)} placeholder="photo search words" style={{ flex: 1, minWidth: 160 }} />
              <button className="ghost" disabled={busy} onClick={() => newBg({ source: 'stock', query: bgQuery })}>↻ New stock photo</button>
            </div>
            <div className="row wrap mt-s">
              <button className="ghost" disabled={busy} onClick={() => newBg({ source: 'ai' })}>✦ AI image</button>
              <label className="ghost btnlink filebtn">⬆ Upload photo<input type="file" accept="image/png,image/jpeg,image/webp" onChange={upload} disabled={busy} /></label>
              <button className="ghost" disabled={busy} onClick={() => newBg({ source: 'none' })}>Brand colours only</button>
            </div>
            {p.bg_credit && <p className="muted small">{p.bg_credit}</p>}
            <div className="row wrap mt-s">
              <span className="muted small">Try another design:</span>
              {meta && Object.keys(meta.templates).filter((t) => t !== p.template).map((t) => <button key={t} className="ghost xs" onClick={() => duplicate(t)}>{t}</button>)}
            </div>
          </section>

          <PublishPanel kind="poster" id={p.id} mediaKind="image" ready={Boolean(p.imageUrl) && !busy && !dirty} busy={busy}
            publications={p.publications || []} onPublish={async (body) => { const r = await api.post(`/api/posters/${id}/publish`, body); await load(); return r; }} />
        </div>
      </div>
    </div>
  );
}
