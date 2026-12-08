import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fileToDataUrl } from '../api.js';
import { Field } from '../components.jsx';
import { STYLE_OPTIONS } from './NewProject.jsx';
import { Avatar } from '../components/PublishPanel.jsx';

export default function Settings() {
  const [s, setS] = useState(null);
  const [channels, setChannels] = useState([]);
  const [chErr, setChErr] = useState('');
  const [saved, setSaved] = useState('');
  const [logoV, setLogoV] = useState(0);
  const [logoErr, setLogoErr] = useState('');
  const [socials, setSocials] = useState([]);

  useEffect(() => {
    api.get('/api/settings').then(setS).catch(() => {});
    api.get('/api/buffer/channels').then(setChannels).catch((e) => setChErr(e.message));
    api.get('/api/social/accounts').then(setSocials).catch(() => {});
  }, []);
  if (!s) return <div className="page"><p className="muted">Loading…</p></div>;
  const set = (k) => (e) => setS({ ...s, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const toggleSo = (aid) => setS({ ...s, default_social: (s.default_social || []).includes(aid) ? s.default_social.filter((x) => x !== aid) : [...(s.default_social || []), aid] });
  const toggleCh = (cid) => setS({ ...s, default_channels: s.default_channels.includes(cid) ? s.default_channels.filter((x) => x !== cid) : [...s.default_channels, cid] });

  return (
    <div className="page narrow">
      <header className="pagehead"><div><h1>Brand kit</h1><p className="muted">Your colours, font and logo are applied to every video and poster. API keys are on the <Link to="/keys">API keys</Link> page.</p></div></header>

      <section className="card form">
        <h3>Brand</h3>
        <div className="logorow">
          <div className="logobox">{s.has_logo ? <img src={`/api/settings/logo?v=${logoV}`} alt="logo" /> : <span className="muted">No logo</span>}</div>
          <div>
            <label className="ghost btnlink filebtn">Upload logo
              <input type="file" accept="image/png,image/jpeg,image/webp" onChange={async (e) => {
                const file = e.target.files?.[0]; if (!file) return; setLogoErr('');
                if (file.size > 3 * 1024 * 1024) return setLogoErr('Logo must be under 3 MB');
                try { setS(await api.put('/api/settings/logo', { dataUrl: await fileToDataUrl(file) })); setLogoV((x) => x + 1); } catch (er) { setLogoErr(er.message); }
                e.target.value = '';
              }} />
            </label>
            {s.has_logo && <button className="ghost xs danger" onClick={async () => setS(await api.put('/api/settings/logo', {}))}>Remove</button>}
            {logoErr && <p className="error">{logoErr}</p>}
          </div>
        </div>
        <p className="muted small">A PNG with a transparent background looks best.</p>
        <Field label="Brand name" hint="Shown on posters when there's no logo"><input value={s.brand_name || ''} onChange={set('brand_name')} /></Field>
        <div className="cols3">
          <Field label="Primary colour"><div className="color"><input type="color" value={s.brand_primary} onChange={set('brand_primary')} /><input value={s.brand_primary} onChange={set('brand_primary')} /></div></Field>
          <Field label="Secondary colour"><div className="color"><input type="color" value={s.brand_secondary} onChange={set('brand_secondary')} /><input value={s.brand_secondary} onChange={set('brand_secondary')} /></div></Field>
          <Field label="Font (Google Fonts)"><input value={s.brand_font} onChange={set('brand_font')} /></Field>
        </div>
        <Field label="End-card call to action"><input value={s.cta_text} onChange={set('cta_text')} /></Field>
        <div className="cols2">
          <Field label="Default style"><select value={s.default_style} onChange={set('default_style')}>{STYLE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
          <Field label="Default footage"><select value={s.default_media_provider} onChange={set('default_media_provider')}><option value="pexels">Stock videos / photos</option><option value="ai">AI video (Replicate)</option></select></Field>
        </div>
        <div className="checks">
          <label><input type="checkbox" checked={s.voiceover_enabled} onChange={set('voiceover_enabled')} /> AI voiceover (free Edge voices, or ElevenLabs if set)</label>
          <label><input type="checkbox" checked={s.ai_motion_design} onChange={set('ai_motion_design')} /> Let the AI design the motion graphics (otherwise use the built-in template)</label>
        </div>

        <h3 className="mt">Autopilot publishes to</h3>
        <p className="muted small">Finished Autopilot videos are posted here automatically. These are also pre-selected when you publish by hand.</p>
        {!socials.length && !channels.length && <p className="muted">Connect accounts on the <Link to="/social">Social accounts</Link> page first.</p>}
        <div className="dests">
          {socials.filter((a) => a.status === 'active').map((a) => (
            <label key={a.id} className={`dest ${(s.default_social || []).includes(a.id) ? 'on' : ''}`}>
              <input type="checkbox" checked={(s.default_social || []).includes(a.id)} onChange={() => toggleSo(a.id)} />
              <Avatar src={a.avatar} name={a.name} platform={a.platform} />
              <span className="destname"><b>{a.name}</b><small>{a.label}</small></span>
            </label>
          ))}
        </div>
        {chErr || !channels.length ? null : (
          <div className="chanlist">
            {channels.map((c) => (
              <label key={c.id} className={`chan ${s.default_channels.includes(c.id) ? 'on' : ''}`}>
                <input type="checkbox" checked={s.default_channels.includes(c.id)} onChange={() => toggleCh(c.id)} />
                <b>{c.service}</b><span>{c.name} (Buffer)</span>
              </label>
            ))}
          </div>
        )}
        <div className="actions">
          {saved && <span className="muted">{saved}</span>}
          <button className="btn" onClick={async () => { setS(await api.put('/api/settings', s)); setSaved('Saved'); setTimeout(() => setSaved(''), 2000); }}>Save settings</button>
        </div>
      </section>

    </div>
  );
}
