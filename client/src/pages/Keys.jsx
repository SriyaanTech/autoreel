import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Field } from '../components.jsx';

const VOICES = [
  ['off', 'Off — no voiceover'],
  ['en-IN-NeerjaNeural', 'English (India) — Neerja, female'],
  ['en-IN-PrabhatNeural', 'English (India) — Prabhat, male'],
  ['hi-IN-SwaraNeural', 'Hindi — Swara, female'],
  ['hi-IN-MadhurNeural', 'Hindi — Madhur, male'],
  ['en-US-AriaNeural', 'English (US) — Aria, female'],
  ['en-US-GuyNeural', 'English (US) — Guy, male'],
  ['en-GB-SoniaNeural', 'English (UK) — Sonia, female'],
];

// secret input: shows ••••abcd placeholder when saved; typing replaces it
function Secret({ c, name, label, hint, placeholder }) {
  const { draft, k, set, remove } = c;
  return (
    <Field label={label} hint={hint}>
      <div className="row">
        <input type="password" autoComplete="off" value={draft[name] ?? ''} onChange={set(name)}
          placeholder={draft[name] === '' && k[name] ? 'will be removed on save' : k[name]?.hint || placeholder || 'Paste key'} />
        {k[name]?.set && draft[name] !== '' && <button type="button" className="ghost xs danger" onClick={() => remove(name)}>Remove</button>}
      </div>
    </Field>
  );
}
function TestBtn({ c, service }) {
  const { msg, test } = c;
  return (
    <div className="testrow">
      <button type="button" className="ghost sm" onClick={() => test(service)}>Test connection</button>
      {msg[service] && <span className={msg[service].ok === false ? 'error' : msg[service].ok ? 'okmsg' : 'muted'}>{msg[service].message}</span>}
    </div>
  );
}

export default function Keys() {
  const { refresh, user } = useAuth();
  const [data, setData] = useState(null);
  const [draft, setDraft] = useState({});
  const [msg, setMsg] = useState({});
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  const load = () => api.get('/api/keys').then((d) => { setData(d); setDraft({}); });
  useEffect(() => { load(); }, []);
  if (!data) return <div className="page"><p className="muted">Loading…</p></div>;

  const k = data.keys;
  const val = (name) => (name in draft ? draft[name] : (typeof k[name] === 'string' ? k[name] : ''));
  const set = (name) => (e) => setDraft({ ...draft, [name]: e.target.value });
  const provider = val('ai_provider');
  const preset = data.aiPresets[provider];

  const save = async () => {
    setSaving(true); setErr('');
    try {
      const r = await api.put('/api/keys', draft);
      setData({ ...data, keys: r.keys }); setDraft({});
      await refresh();
      setMsg({ _saved: { ok: true, message: 'Saved ✓' } });
    } catch (e) { setErr(e.message); }
    setSaving(false);
  };
  const test = async (service) => {
    if (Object.keys(draft).length) await save();
    setMsg((m) => ({ ...m, [service]: { message: 'Testing…' } }));
    const r = await api.post(`/api/keys/test/${service}`);
    setMsg((m) => ({ ...m, [service]: r }));
  };
  const remove = (name) => setDraft({ ...draft, [name]: '' });

  const c = { draft, k, set, remove, msg, test };
  const dirty = Object.keys(draft).length > 0;

  return (
    <div className="page narrow">
      <header className="pagehead">
        <div><h1>API keys</h1><p className="muted">Your own keys power your account. They're encrypted before being stored and are never shown again in full.</p></div>
        <button className="btn" disabled={!dirty || saving} onClick={save}>{saving ? 'Saving…' : 'Save keys'}</button>
      </header>
      {err && <p className="error">{err}</p>}
      {msg._saved && !dirty && <p className="okmsg">{msg._saved.message}</p>}

      <section className="card form">
        <div className="cardhead"><h3>1 · AI writer <span className="pill req">required</span></h3></div>
        <p className="muted">Researches topics, writes scripts and poster copy, and designs motion graphics. Google Gemini has a free tier — no card needed.</p>
        <div className="cols2">
          <Field label="Provider">
            <select value={provider} onChange={set('ai_provider')}>
              <option value="">Choose…</option>
              {Object.entries(data.aiPresets).map(([id, p]) => <option key={id} value={id}>{p.label}</option>)}
            </select>
          </Field>
          <Field label="Model" hint={preset?.model ? `Default: ${preset.model}` : null}>
            <input value={val('ai_model')} onChange={set('ai_model')} placeholder={preset?.model || 'model name'} />
          </Field>
        </div>
        {provider === 'custom' && <Field label="Base URL (OpenAI-compatible)"><input value={val('ai_base_url')} onChange={set('ai_base_url')} placeholder="https://…/v1" /></Field>}
        <Secret c={c} name="ai_key" label="API key" hint={preset?.keyUrl ? <>Get one at <a href={preset.keyUrl} target="_blank" rel="noreferrer">{preset.keyUrl.replace('https://', '')}</a></> : null} />
        <TestBtn c={c} service="ai" />
      </section>

      <section className="card form">
        <div className="cardhead"><h3>2 · Stock photos & footage <span className="pill">works without a key</span></h3></div>
        <p className="muted">
          <b>Photos work out of the box</b> via <a href="https://openverse.org" target="_blank" rel="noreferrer">Openverse</a> — free, openly licensed photos, no key needed.
          Videos are then made from photos with smooth zoom & pan. Add any key below for more choice.
        </p>
        <TestBtn c={c} service="openverse" />
        <Secret c={c} name="unsplash" label="Unsplash Access Key (free — best photo quality)" hint={<>
          Sign up at <a href="https://unsplash.com/join" target="_blank" rel="noreferrer">unsplash.com/join</a>, then <a href="https://unsplash.com/oauth/applications" target="_blank" rel="noreferrer">unsplash.com/oauth/applications</a> → New Application → accept the terms → copy the <b>Access Key</b>.</>} />
        {k.unsplash?.set && <TestBtn c={c} service="unsplash" />}
        <Secret c={c} name="pixabay" label="Pixabay API key (optional — adds stock VIDEO clips)" hint={<>Log in at <a href="https://pixabay.com/api/docs/" target="_blank" rel="noreferrer">pixabay.com/api/docs</a> — your key is shown on that page.</>} />
        {k.pixabay?.set && <TestBtn c={c} service="pixabay" />}
        <Secret c={c} name="pexels" label="Pexels API key (optional)" hint="Only if you already have one — new Pexels keys are currently paused." />
        {k.pexels?.set && <TestBtn c={c} service="pexels" />}
      </section>

      <section className="card form">
        <div className="cardhead"><h3>3 · Auto-upload with Buffer</h3></div>
        <p className="muted">Connect Instagram, YouTube, LinkedIn, X, Facebook etc. in Buffer first, then create an API key at <a href="https://publish.buffer.com/settings/api" target="_blank" rel="noreferrer">publish.buffer.com/settings/api</a>.</p>
        <Secret c={c} name="buffer" label="Buffer API key" />
        <TestBtn c={c} service="buffer" />
        {user?.is_admin && !data.publicUrlOk && <p className="warn">Admin note: PUBLIC_BASE_URL is {data.publicBaseUrl} — Buffer can't download media from localhost. Set a public https URL in server/.env.</p>}
      </section>

      <section className="card form">
        <div className="cardhead"><h3>4 · AI images for posters <span className="pill">optional</span></h3></div>
        <p className="muted">
          Generates a custom background instead of a stock photo. <b>Cloudflare Workers AI</b> includes a free daily allowance (FLUX image model):
          dashboard → copy your Account ID → My Profile → API Tokens → create a token with <i>Workers AI</i> permission.
          If your AI writer is Gemini, Gemini image generation is tried too (may require a paid Gemini plan).
        </p>
        <div className="cols2">
          <Field label="Cloudflare Account ID"><input value={val('cloudflare_account_id')} onChange={set('cloudflare_account_id')} placeholder="32-character ID" /></Field>
          <Secret c={c} name="cloudflare_token" label="Cloudflare API token" />
        </div>
        <TestBtn c={c} service="cloudflare" />
      </section>

      <section className="card form">
        <div className="cardhead"><h3>5 · Voiceover</h3></div>
        <Field label="Free voice (Microsoft Edge voices — no key)" hint="Used unless you add an ElevenLabs key below.">
          <select value={val('edge_voice') || 'en-IN-NeerjaNeural'} onChange={set('edge_voice')}>
            {VOICES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </Field>
        <div className="cols2">
          <Secret c={c} name="elevenlabs" label="ElevenLabs API key (paid, optional)" />
          <Field label="ElevenLabs voice ID"><input value={val('eleven_voice_id')} onChange={set('eleven_voice_id')} placeholder="21m00Tcm4TlvDq8ikWAM" /></Field>
        </div>
        {k.elevenlabs?.set && <TestBtn c={c} service="elevenlabs" />}
      </section>

      <section className="card form">
        <div className="cardhead"><h3>6 · AI video clips <span className="pill">optional, paid</span></h3></div>
        <p className="muted">Generate scene clips with AI instead of stock footage, via <a href="https://replicate.com/account/api-tokens" target="_blank" rel="noreferrer">Replicate</a>.</p>
        <div className="cols2">
          <Secret c={c} name="replicate" label="Replicate API token" />
          <Field label="Model"><input value={val('replicate_model')} onChange={set('replicate_model')} placeholder="minimax/video-01" /></Field>
        </div>
        {k.replicate?.set && <TestBtn c={c} service="replicate" />}
      </section>

      <div className="actions sticky"><button className="btn" disabled={!dirty || saving} onClick={save}>{saving ? 'Saving…' : 'Save keys'}</button></div>
    </div>
  );
}
