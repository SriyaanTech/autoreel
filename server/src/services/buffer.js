// Buffer GraphQL API (https://developers.buffer.com) — personal API key auth.
import { config } from '../config.js';

// GraphQL string literal (JSON escaping is valid GraphQL string syntax)
const gStr = (s) => JSON.stringify(String(s ?? ''));

async function gql(query) {
  // 400, not 500: a missing key is a setup step, not a server error (keeps the terminal free of stack traces)
  if (!config.buffer.key) throw Object.assign(new Error('No Buffer API key saved — add it on the API keys page'), { status: 400 });
  const res = await fetch(config.buffer.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.buffer.key}` },
    body: JSON.stringify({ query }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.errors?.length) {
    throw new Error(`Buffer API: ${data.errors?.map((e) => e.message).join('; ') || res.status}`);
  }
  return data.data;
}

export async function listOrganizations() {
  const d = await gql('query { account { organizations { id name } } }');
  return d.account.organizations;
}

export async function listChannels() {
  const orgs = await listOrganizations();
  const all = [];
  for (const org of orgs) {
    const d = await gql(`query { channels(input: { organizationId: ${gStr(org.id)} }) { id name service } }`);
    for (const c of d.channels) all.push({ ...c, organizationId: org.id, organizationName: org.name });
  }
  return all;
}

/**
 * Creates a Buffer post with the rendered video attached.
 * mode: addToQueue | shareNow | customScheduled  (dueAt ISO-8601 UTC required for customScheduled)
 */
export async function createVideoPost({ channelId, text, videoUrl, thumbnailUrl, mode = 'addToQueue', dueAt }) {
  const video = thumbnailUrl ? `{ url: ${gStr(videoUrl)}, thumbnailUrl: ${gStr(thumbnailUrl)} }` : `{ url: ${gStr(videoUrl)} }`;
  const fields = [
    `text: ${gStr(text)}`,
    `channelId: ${gStr(channelId)}`,
    'schedulingType: automatic',
    `mode: ${mode}`,
    mode === 'customScheduled' && dueAt ? `dueAt: ${gStr(new Date(dueAt).toISOString())}` : null,
    `assets: [{ video: ${video} }]`,
  ].filter(Boolean).join(', ');

  const run = (f) => gql(`mutation { createPost(input: { ${f} }) {
      ... on PostActionSuccess { post { id text dueAt } }
      ... on MutationError { message } } }`);

  let d;
  try { d = await run(fields); }
  catch (e) {
    // Some API versions don't accept thumbnailUrl — retry without it
    if (thumbnailUrl && /thumbnail/i.test(e.message)) d = await run(fields.replace(/, thumbnailUrl: "[^"]*"/, ''));
    else throw e;
  }
  const r = d.createPost;
  if (!r?.post) throw new Error(r?.message || 'Buffer rejected the post');
  return r.post;
}

/** Creates a Buffer post with an image (poster) attached. */
export async function createImagePost({ channelId, text, imageUrl, mode = 'addToQueue', dueAt }) {
  const fields = [
    `text: ${gStr(text)}`,
    `channelId: ${gStr(channelId)}`,
    'schedulingType: automatic',
    `mode: ${mode}`,
    mode === 'customScheduled' && dueAt ? `dueAt: ${gStr(new Date(dueAt).toISOString())}` : null,
    `assets: [{ image: { url: ${gStr(imageUrl)} } }]`,
  ].filter(Boolean).join(', ');
  const d = await gql(`mutation { createPost(input: { ${fields} }) {
      ... on PostActionSuccess { post { id text dueAt } }
      ... on MutationError { message } } }`);
  const r = d.createPost;
  if (!r?.post) throw new Error(r?.message || 'Buffer rejected the post');
  return r.post;
}
