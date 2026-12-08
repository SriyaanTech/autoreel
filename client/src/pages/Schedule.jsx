import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { Field } from '../components.jsx';
import { STYLE_OPTIONS } from './NewProject.jsx';

const localNow = () => { const d = new Date(Date.now() + 5 * 60000); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };

export default function Schedule() {
  const [items, setItems] = useState([]);
  const [f, setF] = useState({ topics: '', run_at: localNow(), every_hours: 24, format: 'vertical', target_duration: 45, style_preset: 'bold', publish_mode: 'addToQueue' });
  const [err, setErr] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const load = () => api.get('/api/schedule').then(setItems).catch(() => {});
  useEffect(() => { load(); const t = setInterval(load, 10000); return () => clearInterval(t); }, []);

  const submit = async (e) => {
    e.preventDefault(); setErr('');
    try {
      setItems(await api.post('/api/schedule', { ...f, topics: f.topics.split('\n'), run_at: new Date(f.run_at).toISOString() }));
      setF({ ...f, topics: '' });
    } catch (e2) { setErr(e2.message); }
  };

  return (
    <div className="page">
      <header className="pagehead"><div><h1>Autopilot</h1>
        <p className="muted">Queue topics. At each time the server researches, scripts, generates, edits, renders and uploads to your default Buffer channels — no clicks.</p></div></header>
      <form className="card form" onSubmit={submit}>
        <Field label="Topics — one per line"><textarea rows={5} value={f.topics} onChange={set('topics')} placeholder={'5 AI tools that save 10 hours a week\nWhy the rupee moves when the Fed speaks\n…'} /></Field>
        <div className="cols3">
          <Field label="First run"><input type="datetime-local" value={f.run_at} onChange={set('run_at')} /></Field>
          <Field label="Then one every (hours)"><input type="number" min="1" value={f.every_hours} onChange={set('every_hours')} /></Field>
          <Field label="Upload">
            <select value={f.publish_mode} onChange={set('publish_mode')}>
              <option value="addToQueue">Add to Buffer queue</option>
              <option value="shareNow">Post immediately</option>
            </select>
          </Field>
          <Field label="Format">
            <select value={f.format} onChange={set('format')}><option value="vertical">9:16</option><option value="horizontal">16:9</option><option value="square">1:1</option></select>
          </Field>
          <Field label="Length (s)"><input type="number" value={f.target_duration} onChange={set('target_duration')} /></Field>
          <Field label="Style"><select value={f.style_preset} onChange={set('style_preset')}>{STYLE_OPTIONS.map(([v]) => <option key={v}>{v}</option>)}</select></Field>
        </div>
        {err && <p className="error">{err}</p>}
        <div className="actions"><button className="btn">Add to autopilot</button></div>
      </form>

      <section className="card">
        <h3>Queue</h3>
        <table className="table">
          <thead><tr><th>Runs at</th><th>Topic</th><th>Status</th><th /></tr></thead>
          <tbody>
            {items.map((s) => (
              <tr key={s.id}>
                <td>{new Date(s.run_at.replace(' ', 'T')).toLocaleString()}</td>
                <td>{s.project_id ? <Link to={`/project/${s.project_id}`}>{s.topic}</Link> : s.topic}{s.error && <small className="error block">{s.error}</small>}</td>
                <td><span className={`status s-${s.status}`}>{s.status}</span></td>
                <td>{s.status === 'pending' && <button className="ghost xs danger" onClick={async () => { await api.del(`/api/schedule/${s.id}`); load(); }}>Remove</button>}</td>
              </tr>
            ))}
            {!items.length && <tr><td colSpan={4} className="muted">Nothing scheduled.</td></tr>}
          </tbody>
        </table>
      </section>
    </div>
  );
}
