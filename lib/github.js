'use strict';
// Tiny GitHub Contents API helper: the site's data lives in this repo as JSON.
const REPO = process.env.GH_REPO || 'shenuodayoussef2-boop/Company-Yovia';
const BRANCH = process.env.GH_BRANCH || 'main';

function headers() {
  const token = process.env.GH_TOKEN;
  if (!token) throw new Error('github: GH_TOKEN missing');
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'company-yovia-site',
    'Content-Type': 'application/json'
  };
}

const api = (path) => `https://api.github.com/repos/${REPO}/contents/${path}`;

async function getFile(path) {
  const r = await fetch(`${api(path)}?ref=${BRANCH}`, { headers: headers() });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`github get ${path} ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j = await r.json();
  return { sha: j.sha, text: Buffer.from(j.content || '', 'base64').toString('utf8') };
}

async function putFile(path, text, message, sha) {
  const body = { message, content: Buffer.from(text, 'utf8').toString('base64'), branch: BRANCH };
  if (sha) body.sha = sha;
  const r = await fetch(api(path), { method: 'PUT', headers: headers(), body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`github put ${path} ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

async function readJson(path, fallback) {
  const f = await getFile(path);
  if (!f) return { data: fallback, sha: null };
  try {
    return { data: JSON.parse(f.text), sha: f.sha };
  } catch (e) {
    return { data: fallback, sha: f.sha };
  }
}

// Read-modify-write with retries, so two admins saving at once do not clobber each other.
async function updateJson(path, fallback, mutate, message) {
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data, sha } = await readJson(path, fallback);
    const next = mutate(data) || data;
    try {
      await putFile(path, JSON.stringify(next, null, 2) + '\n', message, sha);
      return next;
    } catch (e) {
      lastError = e;
      await new Promise((r) => setTimeout(r, 300 + attempt * 500));
    }
  }
  throw lastError;
}

module.exports = { REPO, BRANCH, getFile, putFile, readJson, updateJson };
