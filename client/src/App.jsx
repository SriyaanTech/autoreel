import { useEffect } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useAuth, daysLeft } from './auth.jsx';
import Dashboard from './pages/Dashboard.jsx';
import NewProject from './pages/NewProject.jsx';
import Project from './pages/Project.jsx';
import Schedule from './pages/Schedule.jsx';
import Settings from './pages/Settings.jsx';
import Landing from './pages/Landing.jsx';
import AuthPage from './pages/AuthPage.jsx';
import Keys from './pages/Keys.jsx';
import Billing from './pages/Billing.jsx';
import Posters from './pages/Posters.jsx';
import PosterEditor from './pages/PosterEditor.jsx';
import Admin, { AdminUser } from './pages/Admin.jsx';
import Social from './pages/Social.jsx';

export default function App() {
  const auth = useAuth();
  const nav = useNavigate();

  useEffect(() => {
    const go = () => nav('/billing');
    window.addEventListener('billing:required', go);
    return () => window.removeEventListener('billing:required', go);
  }, [nav]);

  if (auth.loading) return <div className="splash"><span className="dot" /></div>;

  if (!auth.user) {
    return (
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/login" element={<AuthPage mode="login" />} />
        <Route path="/signup" element={<AuthPage mode="signup" />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  const caps = auth.capabilities || {};
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand"><span className="dot" />{(auth.appName || 'AutoReel').split(' ')[0]}</div>
        <nav>
          <span className="navlabel">Create</span>
          <NavLink to="/" end>Videos</NavLink>
          <NavLink to="/posters">Posters</NavLink>
          <NavLink to="/schedule">Autopilot</NavLink>
          <span className="navlabel">Publish</span>
          <NavLink to="/social">Social accounts{caps.social ? <em className="count">{caps.social}</em> : null}</NavLink>
          <span className="navlabel">Setup</span>
          <NavLink to="/keys">API keys</NavLink>
          <NavLink to="/settings">Brand kit</NavLink>
          <NavLink to="/billing">Billing</NavLink>
          {auth.user.is_admin && <NavLink to="/admin">Admin</NavLink>}
        </nav>
        <NavLink to="/new" className="btn rec newbtn">New video</NavLink>
        <div className="health">
          {[['AI writer', caps.ai, '/keys'], ['Stock media', caps.stock, '/keys'], ['AI images', caps.aiImage, '/keys'], ['Voiceover', caps.voice, '/keys'], ['Social accounts', caps.social > 0, '/social']]
            .map(([k, ok, to]) => <Link to={to} key={k}><i className={ok ? 'ok' : 'off'} />{k}</Link>)}
        </div>
        <div className="me">
          <span title={auth.user.email}>{auth.user.name || auth.user.email}</span>
          <button className="ghost xs" onClick={async () => { await auth.logout(); nav('/'); }}>Log out</button>
        </div>
      </aside>
      <main className="main">
        <AccessBanner />
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/new" element={<NewProject />} />
          <Route path="/project/:id" element={<Project />} />
          <Route path="/posters" element={<Posters />} />
          <Route path="/posters/:id" element={<PosterEditor />} />
          <Route path="/schedule" element={<Schedule />} />
          <Route path="/keys" element={<Keys />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/billing" element={<Billing />} />
          <Route path="/social" element={<Social />} />
          {auth.user.is_admin && <Route path="/admin" element={<Admin />} />}
          {auth.user.is_admin && <Route path="/admin/users/:id" element={<AdminUser />} />}
          <Route path="/login" element={<Navigate to="/" replace />} />
          <Route path="/signup" element={<Navigate to="/keys" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  );
}

function AccessBanner() {
  const { access, capabilities } = useAuth();
  const loc = useLocation();
  if (!access) return null;
  if (!access.active && loc.pathname !== '/billing') {
    return access.reason === 'none'
      ? <div className="banner">Welcome! <Link to="/billing">Choose a plan</Link> to start creating.</div>
      : <div className="banner bad">Your trial or subscription has ended. <Link to="/billing">Choose a plan</Link> to keep creating.</div>;
  }
  if (access.reason === 'trial') {
    const d = daysLeft(access.trialEndsAt);
    return <div className="banner">Free trial — {d} day{d === 1 ? '' : 's'} left. <Link to="/billing">See plans</Link></div>;
  }
  if (capabilities && !capabilities.ai && loc.pathname !== '/keys') {
    return <div className="banner">Add your free AI key to start creating. <Link to="/keys">Set up API keys</Link></div>;
  }
  return null;
}
