import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, fileUrl } from '../api.js';
import { Empty, Field, JobBar, Markdown, Status, useProjectJobs } from '../components.jsx';
import { STYLE_OPTIONS } from './NewProject.jsx';
import PublishPanel from '../components/PublishPanel.jsx';

const STEPS = [
  ['research', 'Research'], ['script', 'Script'], ['media', 'Generate'],
  ['compose', 'Edit'], ['render', 'Render'], ['publish', 'Publish'],
];
const DONE_AT = {
  research: ['researched', 'scripting', 'scripted', 'generating', 'media_ready', 'editing', 'edited', 'rendering', 'rendered', 'published'],
  script: ['scripted', 'generating', 'media_ready', 'editing', 'edited', 'rendering', 'rendered', 'published'],
  media: ['media_ready', 'editing', 'edited', 'rendering', 'rendered', 'published'],
  compose: ['edited', 'rendering', 'rendered', 'published'],
  render: ['rendered', 'published'],
  publish: ['published'],
};

export default function Project() {
  const { id } = useParams();
  const nav = useNavigate();
  const [p, setP] = useState(null);
  const [tab, setTab] = useState('research');
  const [err, setErr] = useState('');
  const [previewKey, setPreviewKey] = useState(0);

  const load = useCallback(() => api.get(`/api/projects/${id}`).then(setP).catch((e) => setErr(e.message)), [id]);
  useEffect(() => { load(); }, [load]);

  const { active, latest, reload } = useProjectJobs(id, (_job, partial) => {
    load();
    if (!partial) setPreviewKey((k) => k + 1);
  });

  const run = async (action, body = {}) => {
    setErr('');
    try { await api.post(`/api/projects/${id}/${action}`, body); await reload(); }
    catch (e) { setErr(e.message); }
  };

  if (!p) return <div className="page"><p className="muted">{err || 'Loading…'}</p></div>;
  const busy = Boolean(active);

  return (
    <div className="page wide">
      <header className="pagehead">
        <div>
          <h1 className="title">{p.title}</h1>
          <p className="muted">{p.topic}</p>
        </div>
        <div className="headactions">
          <Status value={p.status} />
          <button className="btn" disabled={busy} onClick={() => run('autopilot', { publish: p.auto_publish })}>⚡ Autopilot</button>
          <button className="ghost danger" disabled={busy} onClick={async () => {
            if (!confirm('Delete this project and its files?')) return;
            await api.del(`/api/projects/${id}`); nav('/');
          }}>Delete</button>
        </div>
      </header>

      <div className="stepper">
        {STEPS.map(([k, label], i) => (
          <button key={k} className={`step ${tab === k ? 'on' : ''} ${DONE_AT[k].includes(p.status) ? 'done' : ''} ${active?.type === k ? 'live' : ''}`} onClick={() => setTab(k)}>
            <i>{DONE_AT[k].includes(p.status) ? '✓' : i + 1}</i>{label}
          </button>
        ))}
      </div>

      <JobBar job={active} latest={latest} />
      {err && <p className="error">{err}</p>}

      {tab === 'research' && <ResearchTab p={p} busy={busy} run={run} reload={load} />}
      {tab === 'script' && <ScriptTab p={p} busy={busy} run={run} reload={load} />}
      {tab === 'media' && <MediaTab p={p} busy={busy} run={run} reload={load} />}
      {tab === 'compose' && <EditTab p={p} busy={busy} run={run} previewKey={previewKey} bump={() => setPreviewKey((k) => k + 1)} />}
      {tab === 'render' && <RenderTab p={p} busy={busy} run={run} />}
      {tab === 'publish' && <PublishTab p={p} busy={busy} run={run} reload={load} />}
    </div>
  );
}

/* ------------------------------- Research ------------------------------- */
function ResearchTab({ p, busy, run, reload }) {
  const [edit, setEdit] = useState(false);
  const [md, setMd] = useState(p.research_md || '');
  useEffect(() => setMd(p.research_md || ''), [p.research_md]);
  return (
    <section className="card">
      <div className="cardhead">
        <h3>Research brief</h3>
        <div className="row">
          {p.research_md && <button className="ghost" onClick={async () => {
            if (edit) { await api.put(`/api/projects/${p.id}`, { research_md: md }); reload(); }
            setEdit(!edit);
          }}>{edit ? 'Save' : 'Edit'}</button>}
          <button className="btn" disabled={busy} onClick={() => run('research')}>{p.research_md ? 'Re-research' : 'Research with AI'}</button>
        </div>
      </div>
      {!p.research_md ? (
        <Empty title="No research yet"><p>The AI gathers facts (web search with Claude, Wikipedia with free AI),, hooks, gaps competitors miss and b-roll ideas.</p></Empty>
      ) : edit ? <textarea className="code" rows={24} value={md} onChange={(e) => setMd(e.target.value)} /> : (
        <div className="split">
          <Markdown text={p.research_md} />
          <aside className="sources">
            <h4>Sources ({p.sources?.length || 0})</h4>
            {p.sources?.map((s) => <a key={s.url} href={s.url} target="_blank" rel="noreferrer">{s.title || s.url}</a>)}
          </aside>
        </div>
      )}
    </section>
  );
}

/* -------------------------------- Script -------------------------------- */
function ScriptTab({ p, busy, run, reload }) {
  const [scenes, setScenes] = useState(p.scenes);
  const [caption, setCaption] = useState(p.caption || '');
  const [tags, setTags] = useState((p.hashtags || []).join(' '));
  const [dirty, setDirty] = useState(false);
  useEffect(() => { if (!dirty) { setScenes(p.scenes); setCaption(p.caption || ''); setTags((p.hashtags || []).join(' ')); } }, [p, dirty]);

  const upd = (i, k, v) => { setDirty(true); setScenes(scenes.map((s, j) => (j === i ? { ...s, [k]: v } : s))); };
  const move = (i, d) => { const a = [...scenes]; const [x] = a.splice(i, 1); a.splice(i + d, 0, x); setScenes(a); setDirty(true); };
  const total = scenes.reduce((a, s) => a + Number(s.duration || 0), 0);

  const save = async () => {
    await api.put(`/api/projects/${p.id}/scenes`, { scenes });
    await api.put(`/api/projects/${p.id}`, { caption, hashtags: tags.split(/\s+/).filter(Boolean) });
    setDirty(false); reload();
  };

  return (
    <section className="card">
      <div className="cardhead">
        <h3>Script <small className="muted">{scenes.length} scenes · {total.toFixed(1)}s</small></h3>
        <div className="row">
          {dirty && <button className="btn" onClick={save}>Save changes</button>}
          <button className={dirty ? 'ghost' : 'btn'} disabled={busy} onClick={() => run('script')}>{scenes.length ? 'Rewrite with AI' : 'Write script with AI'}</button>
        </div>
      </div>
      {!scenes.length ? (
        <Empty title="No script yet">
          <p>Run research first for a fact-checked script, or write it straight away.</p>
          <button className="ghost" onClick={() => { setScenes([{ narration: '', on_screen_text: '', visual_query: '', duration: 4 }]); setDirty(true); }}>✎ Write it myself</button>
        </Empty>
      ) : (
        <>
          <div className="scenes">
            {scenes.map((s, i) => (
              <div key={s.id || `n${i}`} className="scene">
                <div className="sidx"><b>{i + 1}</b><small>{s.start != null ? `${Number(s.start).toFixed(1)}s` : ''}</small>
                  <button className="ghost xs" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
                  <button className="ghost xs" disabled={i === scenes.length - 1} onClick={() => move(i, 1)}>↓</button>
                </div>
                <div className="sfields">
                  <Field label="Voiceover"><textarea rows={2} value={s.narration || ''} onChange={(e) => upd(i, 'narration', e.target.value)} /></Field>
                  <div className="cols3">
                    <Field label="On-screen text"><input value={s.on_screen_text || ''} onChange={(e) => upd(i, 'on_screen_text', e.target.value)} /></Field>
                    <Field label="Footage search"><input value={s.visual_query || ''} onChange={(e) => upd(i, 'visual_query', e.target.value)} /></Field>
                    <Field label="Seconds"><input type="number" step="0.1" min="0.5" value={s.duration} onChange={(e) => upd(i, 'duration', e.target.value)} /></Field>
                  </div>
                </div>
                <button className="ghost xs danger" onClick={() => { setScenes(scenes.filter((_, j) => j !== i)); setDirty(true); }}>✕</button>
              </div>
            ))}
          </div>
          <button className="ghost" onClick={() => { setScenes([...scenes, { narration: '', on_screen_text: '', visual_query: '', duration: 4 }]); setDirty(true); }}>＋ Add scene</button>
          <div className="cols2 mt">
            <Field label="Caption"><textarea rows={3} value={caption} onChange={(e) => { setCaption(e.target.value); setDirty(true); }} /></Field>
            <Field label="Hashtags"><textarea rows={3} value={tags} onChange={(e) => { setTags(e.target.value); setDirty(true); }} /></Field>
          </div>
        </>
      )}
    </section>
  );
}

/* --------------------------------- Media -------------------------------- */
function MediaTab({ p, busy, run, reload }) {
  const [picker, setPicker] = useState(null);
  const hasMedia = p.scenes.some((s) => s.media_file);
  return (
    <section className="card">
      <div className="cardhead">
        <h3>Footage & voiceover</h3>
        <div className="row">
          <select value={p.media_provider} onChange={async (e) => { await api.put(`/api/projects/${p.id}`, { media_provider: e.target.value }); reload(); }}>
            <option value="pexels">Stock videos / photos</option><option value="ai">AI video (Replicate)</option>
          </select>
          <button className="btn" disabled={busy || !p.scenes.length} onClick={() => run('media')}>{hasMedia ? 'Regenerate all' : 'Generate media'}</button>
        </div>
      </div>
      {!p.scenes.length ? <Empty title="Write the script first" /> : (
        <div className={`mediagrid f-${p.format}`}>
          {p.scenes.map((s, i) => (
            <div key={s.id} className="mcard">
              <div className="mthumb">
                {/\.(jpe?g|png|webp)$/i.test(s.media_file || '')
                  ? <img src={fileUrl(`/files/${p.id}/assets/${s.media_file}`)} alt="" />
                  : s.media_file ? <video src={fileUrl(`/files/${p.id}/assets/${s.media_file}`)} muted loop playsInline preload="metadata"
                    onMouseEnter={(e) => e.target.play()} onMouseLeave={(e) => e.target.pause()} /> : <span>No clip</span>}
                <em>{i + 1}</em>
              </div>
              <p className="mtext">{s.on_screen_text}</p>
              <small className="muted">{s.media_credit || s.visual_query}</small>
              {s.voice_file && <audio controls src={fileUrl(`/files/${p.id}/assets/${s.voice_file}`)} />}
              <div className="row">
                <button className="ghost xs" disabled={busy} onClick={() => run('media', { sceneIds: [s.id], reshuffle: true })}>↻ New clip</button>
                <button className="ghost xs" onClick={() => setPicker(s)}>Browse…</button>
              </div>
            </div>
          ))}
        </div>
      )}
      {picker && <StockPicker p={p} scene={picker} onClose={() => setPicker(null)} onPicked={() => { setPicker(null); reload(); }} />}
    </section>
  );
}

function StockPicker({ p, scene, onClose, onPicked }) {
  const [q, setQ] = useState(scene.visual_query || '');
  const [results, setResults] = useState(null);
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(null);
  const [kind, setKind] = useState('');
  const search = async (e, k = kind) => {
    e?.preventDefault(); setErr(''); setResults(null);
    try { setResults(await api.get(`/api/stock/search?q=${encodeURIComponent(q)}&format=${p.format}${k ? `&kind=${k}` : ''}`)); }
    catch (e2) { setErr(e2.message); setResults([]); }
  };
  useEffect(() => { search(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="modal" onClick={onClose}>
      <div className="modalbox" onClick={(e) => e.stopPropagation()}>
        <form className="row" onSubmit={search}>
          <input value={q} onChange={(e) => setQ(e.target.value)} />
          <select value={kind} onChange={(e) => { setKind(e.target.value); search(null, e.target.value); }} style={{ width: 'auto' }}>
            <option value="">Videos (if a video key is set)</option><option value="photo">Photos</option>
          </select>
          <button className="btn">Search</button><button type="button" className="ghost" onClick={onClose}>Close</button>
        </form>
        {err && <p className="error">{err}</p>}
        <div className={`pickgrid f-${p.format}`}>
          {results === null ? <p className="muted">Searching…</p> : results.map((r) => (
            <button key={r.id} className="pick" disabled={saving} onClick={async () => {
              setSaving(r.id);
              const body = r.type === 'photo' ? { provider: r.provider, id: r.id } : { url: r.url, credit: r.credit };
              try { await api.post(`/api/projects/${p.id}/scenes/${scene.id}/media`, body); onPicked(); }
              catch (e2) { setErr(e2.message); setSaving(null); }
            }}>
              <img src={r.image} alt="" /><small>{saving === r.id ? 'Downloading…' : r.type === 'photo' ? `📷 ${r.provider}` : `${r.duration}s`}</small>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/* --------------------------------- Edit --------------------------------- */
function EditTab({ p, busy, run, previewKey, bump }) {
  const [instructions, setInstructions] = useState('');
  const [style, setStyle] = useState(p.style_preset);
  const [code, setCode] = useState(null);
  const [showCode, setShowCode] = useState(false);
  const [lint, setLint] = useState(null);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    if (showCode) api.get(`/api/projects/${p.id}/composition`).then((d) => setCode(d.html || ''));
  }, [showCode, p.id, previewKey]);

  const compose = async (forceTemplate) => {
    if (style !== p.style_preset) await api.put(`/api/projects/${p.id}`, { style_preset: style });
    run('compose', { instructions, forceTemplate });
  };

  return (
    <section className="card">
      <div className="cardhead">
        <h3>Edit · motion graphics <small className="muted">powered by HyperFrames</small></h3>
        <div className="row">
          <button className="ghost" disabled={busy || !p.scenes.length} onClick={() => compose(true)}>Template edit</button>
          <button className="btn" disabled={busy || !p.scenes.length} onClick={() => compose(false)}>✦ AI motion design</button>
        </div>
      </div>
      <div className="editgrid">
        <div>
          <Field label="Style">
            <select value={style} onChange={(e) => setStyle(e.target.value)}>
              {STYLE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </Field>
          <Field label="Direction for the AI motion designer" hint="e.g. “Add an animated stat counter in scene 3, use glitch transitions, make the hook shake”">
            <textarea rows={5} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
          </Field>
          <div className="row wrap">
            <button className="ghost" onClick={() => setShowCode(!showCode)}>{showCode ? 'Hide code' : '</> Edit composition HTML'}</button>
            <button className="ghost" disabled={!p.hasComposition} onClick={async () => { setLint({ output: 'Linting…' }); setLint(await api.post(`/api/projects/${p.id}/lint`)); }}>Lint</button>
            <a className="ghost btnlink" href={fileUrl(`/files/${p.id}/preview`)} target="_blank" rel="noreferrer">Open preview ↗</a>
          </div>
          {lint && <pre className={`log ${lint.ok === false ? 'bad' : ''}`}>{lint.output}</pre>}
          {msg && <p className="muted">{msg}</p>}
        </div>
        <div className={`previewwrap f-${p.format}`}>
          {p.hasComposition
            ? <iframe key={previewKey} title="preview" src={fileUrl(`/files/${p.id}/preview?v=${previewKey}`)} />
            : <Empty title="No edit yet"><p>Generate media, then create the edit.</p></Empty>}
        </div>
      </div>
      {showCode && code !== null && (
        <div className="mt">
          <textarea className="code" rows={28} spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} />
          <div className="row"><button className="btn" onClick={async () => {
            try { await api.put(`/api/projects/${p.id}/composition`, { html: code }); setMsg('Saved.'); bump(); }
            catch (e) { setMsg(e.message); }
          }}>Save & refresh preview</button></div>
        </div>
      )}
    </section>
  );
}

/* -------------------------------- Render -------------------------------- */
function RenderTab({ p, busy, run }) {
  return (
    <section className="card">
      <div className="cardhead">
        <h3>Render</h3>
        <button className="btn" disabled={busy || !p.hasComposition} onClick={() => run('render')}>{p.videoUrl ? 'Re-render' : 'Render MP4'}</button>
      </div>
      {p.videoUrl ? (
        <div className={`final f-${p.format}`}>
          <video src={fileUrl(p.videoUrl)} controls poster={fileUrl(p.thumbnailUrl)} />
          <a className="btn" href={fileUrl(p.videoUrl)} download>⬇ Download MP4</a>
        </div>
      ) : <Empty title={p.hasComposition ? 'Ready to render' : 'Create the edit first'}><p>HyperFrames captures every frame in headless Chrome and encodes it with FFmpeg.</p></Empty>}
    </section>
  );
}

/* -------------------------------- Publish ------------------------------- */
function PublishTab({ p, busy, run }) {
  return (
    <PublishPanel kind="project" id={p.id} mediaKind="video" ready={Boolean(p.videoUrl)} busy={busy}
      publications={p.publications} onPublish={(body) => run('publish', body)} />
  );
}
