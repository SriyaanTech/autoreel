import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Field } from '../components.jsx';

export default function AuthPage({ mode }) {
  const signup = mode === 'signup';
  const nav = useNavigate();
  const { refresh } = useAuth();
  const [f, setF] = useState({ name: '', email: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try {
      await api.post(signup ? '/api/auth/signup' : '/api/auth/login', f);
      await refresh();
      nav(signup ? '/keys' : '/');
    } catch (e2) { setErr(e2.message); setBusy(false); }
  };

  return (
    <div className="authwrap">
      <Link to="/" className="brand"><span className="dot" />AutoReel<small>studio</small></Link>
      <form className="card authcard" onSubmit={submit}>
        <h2>{signup ? 'Create your account' : 'Welcome back'}</h2>
        <p className="muted">{signup ? 'Start your free trial — no card needed.' : 'Log in to your studio.'}</p>
        {signup && <Field label="Name"><input value={f.name} onChange={set('name')} autoComplete="name" /></Field>}
        <Field label="Email"><input type="email" value={f.email} onChange={set('email')} required autoComplete="email" autoFocus /></Field>
        <Field label="Password" hint={signup ? 'At least 8 characters' : null}>
          <input type="password" value={f.password} onChange={set('password')} required minLength={signup ? 8 : 1} autoComplete={signup ? 'new-password' : 'current-password'} />
        </Field>
        {err && <p className="error">{err}</p>}
        <button className="btn full" disabled={busy}>{busy ? 'Please wait…' : signup ? 'Create account' : 'Log in'}</button>
        <p className="muted center">
          {signup ? <>Already have an account? <Link to="/login">Log in</Link></> : <>New here? <Link to="/signup">Create an account</Link></>}
        </p>
      </form>
    </div>
  );
}
