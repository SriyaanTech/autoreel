import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, money } from '../api.js';

const TRACK = [
  ['Research', 'facts & hooks', 14],
  ['Script', 'scene by scene', 16],
  ['Footage', 'clips & voice', 18],
  ['Edit', 'motion graphics', 20],
  ['Poster', 'matching artwork', 14],
  ['Publish', 'IG · YouTube · LinkedIn', 18],
];

const FEATURES = [
  ['Researched, not made up', 'Every script starts from real facts and sources you can check.'],
  ['Edited like a pro', 'Kinetic captions, cuts, zooms and an end card, rendered to MP4.'],
  ['Posters in your brand', 'Sale posts, event flyers and thumbnails with your logo and colours.'],
  ['Titles and hashtags written for you', 'A YouTube title, an Instagram caption and a LinkedIn post, each in its own voice.'],
  ['One click to every account', 'Publish straight to Instagram, YouTube and LinkedIn, or queue a month on Autopilot.'],
  ['Your keys, your costs', 'Use free AI and stock-photo keys. Nothing is marked up.'],
];

export default function Landing() {
  const [billing, setBilling] = useState(null);
  useEffect(() => { api.get('/api/billing/plans').then(setBilling).catch(() => setBilling({ enabled: false, plans: [] })); }, []);
  const monthly = billing?.plans?.find((p) => p.key === 'monthly');
  const yearly = billing?.plans?.find((p) => p.key === 'yearly');
  const saving = monthly && yearly ? Math.round((1 - yearly.amount / (monthly.amount * 12)) * 100) : 0;
  const trial = billing?.trialDays;

  return (
    <div className="landing">
      <header className="lhead">
        <div className="brand"><span className="dot" />AutoReel</div>
        <nav><a href="#pricing">Pricing</a><Link to="/login">Log in</Link><Link className="btn sm" to="/signup">Start free</Link></nav>
      </header>

      <section className="hero">
        <h1>Type a topic.<br />Get a finished reel, a poster and the post.</h1>
        <p className="lead">AutoReel researches, writes, edits and publishes short videos and posters for your brand, and posts them to Instagram, YouTube and LinkedIn for you.</p>
        <div className="row">
          <Link className="btn rec lg" to="/signup">{trial ? `Start a ${trial}-day free trial` : 'Create your account'}</Link>
          <a className="ghost lg btnlink" href="#how">See how it works</a>
        </div>

        <div className="timeline" aria-label="The AutoReel pipeline, from research to publishing">
          <div className="ruler">{Array.from({ length: 13 }, (_, i) => <span key={i}>0:{String(i * 5).padStart(2, '0')}</span>)}</div>
          <div className="track">
            {TRACK.map(([t, d, w]) => (
              <div key={t} className="clip" style={{ flexGrow: w }}><b>{t}</b><span>{d}</span></div>
            ))}
            <i className="playhead" />
          </div>
        </div>
      </section>

      <section className="features" id="how">
        {FEATURES.map(([t, d]) => <div key={t} className="feat"><h3>{t}</h3><p>{d}</p></div>)}
      </section>

      <section className="how">
        <h2>Up and running in ten minutes</h2>
        <ol className="steps3">
          <li><h4>Create your account</h4><p>{trial ? `The first ${trial} days are free.` : 'Pick a plan when you are ready.'}</p></li>
          <li><h4>Add a free AI key</h4><p>A Google Gemini key takes a minute. Stock photos work with no key at all.</p></li>
          <li><h4>Connect your accounts</h4><p>Log in to Instagram, YouTube and LinkedIn once, then publish from here.</p></li>
        </ol>
      </section>

      <section className="pricing" id="pricing">
        <h2>Pricing</h2>
        {!billing ? <p className="muted center">Loading…</p> : !billing.enabled || !billing.plans.length ? (
          <p className="muted center">Pricing is coming soon. Sign up to get started.</p>
        ) : (
          <div className="plans">
            {monthly && (
              <div className="plan">
                <h3>Monthly</h3>
                <div className="price">{money(monthly.amount, monthly.currency)}<small>per month</small></div>
                <ul><li>Unlimited videos and posters*</li><li>Direct publishing and Autopilot</li><li>Cancel any time</li></ul>
                <Link className="btn" to="/signup">Start free trial</Link>
              </div>
            )}
            {yearly && (
              <div className="plan best">
                {saving > 0 && <em>Save {saving}%</em>}
                <h3>Yearly</h3>
                <div className="price">{money(yearly.amount, yearly.currency)}<small>per year</small></div>
                <ul><li>Everything in Monthly</li><li>{monthly ? `About ${money(Math.round(yearly.amount / 1200) * 100, yearly.currency)} a month` : 'Best value'}</li><li>One payment a year</li></ul>
                <Link className="btn rec" to="/signup">Start free trial</Link>
              </div>
            )}
          </div>
        )}
        <p className="fine">*You use your own AI and stock keys, so their free-tier limits apply. Pay by card, UPI Autopay or netbanking via Razorpay.</p>
      </section>

      <footer className="lfoot">© {new Date().getFullYear()} AutoReel <Link to="/login">Log in</Link></footer>
    </div>
  );
}
