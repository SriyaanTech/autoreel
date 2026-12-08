const BASE = import.meta.env.VITE_API_URL || '';

async function req(method, url, body) {
  const res = await fetch(BASE + url, {
    method,
    credentials: 'include',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // let the app react globally (show login, or send to Billing)
    if (res.status === 401 && !url.startsWith('/api/auth/')) window.dispatchEvent(new Event('auth:required'));
    if (res.status === 402) window.dispatchEvent(new Event('billing:required'));
    throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status, code: data.code });
  }
  return data;
}

export const api = {
  get: (u) => req('GET', u),
  post: (u, b = {}) => req('POST', u, b),
  put: (u, b) => req('PUT', u, b),
  del: (u, b) => req('DELETE', u, b),
};

export const fileUrl = (path) => (path ? BASE + path : null);

export const STATUS_LABEL = {
  draft: 'Draft', researching: 'Researching', researched: 'Researched', scripting: 'Writing script',
  scripted: 'Scripted', generating: 'Generating media', media_ready: 'Media ready', editing: 'Editing',
  edited: 'Edited', rendering: 'Rendering', rendered: 'Rendered', published: 'Published', error: 'Error',
  writing: 'Writing copy', imaging: 'Getting image', ready: 'Ready', queued: 'Queued',
};

export function money(amount, currency = 'INR') {
  try { return new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: amount % 100 ? 2 : 0 }).format(amount / 100); }
  catch { return `${currency} ${(amount / 100).toFixed(2)}`; }
}

export const fileToDataUrl = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = reject;
  r.readAsDataURL(file);
});
