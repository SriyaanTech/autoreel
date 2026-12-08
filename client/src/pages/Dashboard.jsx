import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fileUrl } from '../api.js';
import { Empty, Status } from '../components.jsx';

export default function Dashboard() {
  const [projects, setProjects] = useState(null);
  const [jobs, setJobs] = useState([]);

  useEffect(() => {
    const load = () => {
      api.get('/api/projects').then(setProjects).catch(() => setProjects([]));
      api.get('/api/jobs').then(setJobs).catch(() => {});
    };
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);

  const running = jobs.filter((j) => j.status === 'running' || j.status === 'queued');

  return (
    <div className="page">
      <header className="pagehead">
        <div>
          <h1>Videos</h1>
          <p className="muted">Each video goes from research to a published post. Open one to pick up where it left off.</p>
        </div>
        <Link className="btn rec" to="/new">New video</Link>
      </header>

      {running.length > 0 && (
        <section className="card running">
          <h3>In production</h3>
          {running.map((j) => (
            <Link key={j.id} to={`/project/${j.project_id}`} className="runrow">
              <b>{j.title}</b><span>{j.type} · {j.message}</span>
              <div className="progress"><div style={{ width: `${j.progress}%` }} /></div>
            </Link>
          ))}
        </section>
      )}

      {projects === null ? <p className="muted">Loading…</p> : projects.length === 0 ? (
        <Empty title="No videos yet">
          <p>Start with a topic. AI researches it, writes the script, and the pipeline builds the video.</p>
          <Link className="btn" to="/new">Create your first video</Link>
        </Empty>
      ) : (
        <div className="grid">
          {projects.map((p) => (
            <Link key={p.id} to={`/project/${p.id}`} className={`pcard f-${p.format}`}>
              <div className="thumb">
                {p.thumbnail_file ? <img src={fileUrl(`/media/${p.thumbnail_file}`)} alt="" /> : <span>{p.format === 'horizontal' ? '16:9' : p.format === 'square' ? '1:1' : '9:16'}</span>}
              </div>
              <div className="pbody">
                <h4>{p.title}</h4>
                <div className="prow"><Status value={p.status} /><small>{p.scene_count} scenes</small></div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
