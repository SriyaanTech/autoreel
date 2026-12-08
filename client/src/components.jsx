import { useCallback, useEffect, useRef, useState } from 'react';
import { api, STATUS_LABEL } from './api.js';

export function Status({ value }) {
  return <span className={`status s-${value}`}>{STATUS_LABEL[value] || value}</span>;
}

export function Field({ label, hint, children }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

/** Polls the latest job for a project; calls onFinish when a running job completes. */
export function useProjectJobs(projectId, onFinish) {
  const [jobs, setJobs] = useState([]);
  const activeRef = useRef(false);
  const finishRef = useRef(onFinish);
  finishRef.current = onFinish;

  const load = useCallback(async () => {
    const list = await api.get(`/api/projects/${projectId}/jobs`).catch(() => []);
    setJobs(list);
    const active = list.some((j) => j.status === 'running' || j.status === 'queued');
    if (activeRef.current && !active) finishRef.current?.(list[0]);
    if (active && activeRef.current) finishRef.current?.(null, true); // refresh partial progress
    activeRef.current = active;
    return active;
  }, [projectId]);

  useEffect(() => {
    let stop = false, t;
    const tick = async () => {
      const active = await load();
      if (!stop) t = setTimeout(tick, active ? 2000 : 8000);
    };
    tick();
    return () => { stop = true; clearTimeout(t); };
  }, [load]);

  const active = jobs.find((j) => j.status === 'running' || j.status === 'queued');
  return { jobs, active, latest: jobs[0], reload: load, markActive: () => { activeRef.current = true; } };
}

export function JobBar({ job, latest }) {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState(null);
  const shown = job || (latest && latest.status === 'failed' ? latest : null);
  useEffect(() => {
    if (!open || !shown) return;
    let stop = false;
    const t = async () => {
      const d = await api.get(`/api/jobs/${shown.id}`).catch(() => null);
      if (!stop) { setDetail(d); if (d?.status === 'running') setTimeout(t, 2000); }
    };
    t();
    return () => { stop = true; };
  }, [open, shown?.id, shown?.status]);

  if (!shown) return null;
  const failed = shown.status === 'failed';
  return (
    <div className={`jobbar ${failed ? 'failed' : ''}`}>
      <div className="jobbar-row">
        <b>{shown.type}</b>
        <span className="jobmsg">{failed ? shown.error : shown.message}</span>
        {!failed && <span className="pct">{shown.progress}%</span>}
        <button className="ghost sm" onClick={() => setOpen(!open)}>{open ? 'Hide log' : 'Log'}</button>
      </div>
      {!failed && <div className="progress"><div style={{ width: `${shown.progress}%` }} /></div>}
      {open && <pre className="log">{detail?.log || detail?.error || 'No log yet…'}</pre>}
    </div>
  );
}

/** Tiny, safe markdown renderer for research briefs (headings, bullets, bold, links). */
export function Markdown({ text }) {
  if (!text) return null;
  const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const inline = (s) => esc(s)
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
  const html = [];
  let list = false;
  for (const line of text.split('\n')) {
    const h = line.match(/^(#{1,4})\s+(.*)/);
    const li = line.match(/^\s*[-*]\s+(.*)/) || line.match(/^\s*\d+\.\s+(.*)/);
    if (!li && list) { html.push('</ul>'); list = false; }
    if (h) html.push(`<h${h[1].length + 1}>${inline(h[2])}</h${h[1].length + 1}>`);
    else if (li) { if (!list) { html.push('<ul>'); list = true; } html.push(`<li>${inline(li[1])}</li>`); }
    else if (line.trim()) html.push(`<p>${inline(line)}</p>`);
  }
  if (list) html.push('</ul>');
  return <div className="md" dangerouslySetInnerHTML={{ __html: html.join('') }} />;
}

export function Empty({ title, children }) {
  return <div className="empty"><h3>{title}</h3>{children}</div>;
}
