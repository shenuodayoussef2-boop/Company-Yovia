'use strict';
// One serverless function for the whole site API: /api/*
const crypto = require('crypto');
const gh = require('../lib/github');
const { sendMail } = require('../lib/smtp');

const SMTP_USER = process.env.SMTP_USER || 'yoviaaicompany3@gmail.com';
const MAIL_TO = process.env.MAIL_TO || 'yoviaaicompany3@gmail.com';
const CONTENT_PATH = 'data/content.json';
const MESSAGES_PATH = 'data/messages.json';
const EMPTY_CONTENT = { employees: [], projects: [] };
const COOKIE = 'cy_admin';
const MAX_PHOTO = 400 * 1024;
const MAX_IMAGE = 600 * 1024;

function json(res, code, obj, extra) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  if (extra) for (const k of Object.keys(extra)) res.setHeader(k, extra[k]);
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 3 * 1024 * 1024) {
        reject(new Error('too large'));
        req.destroy();
        return;
      }
      raw += chunk;
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error('bad json'));
      }
    });
    req.on('error', reject);
  });
}

function clean(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max || 200);
}

function isEmail(v) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
}

function isDataImage(v, max) {
  return typeof v === 'string' && /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(v) && v.length <= max;
}

function isHttpUrl(v) {
  return /^https?:\/\/[^\s]+$/i.test(v);
}

// ---- simple in-memory rate limits (per warm instance) ----
const buckets = new Map();
function allow(key, limit, windowMs) {
  const now = Date.now();
  const hits = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  if (hits.length >= limit) {
    buckets.set(key, hits);
    return false;
  }
  hits.push(now);
  buckets.set(key, hits);
  if (buckets.size > 5000) buckets.clear();
  return true;
}

function clientIp(req) {
  return (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
}

// ---- admin session: stateless signed cookie ----
const SECRET = process.env.SESSION_SECRET || '';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';

function sign(exp) {
  return crypto.createHmac('sha256', SECRET).update(String(exp)).digest('base64url');
}

function issueToken() {
  const exp = Date.now() + 7 * 24 * 60 * 60 * 1000;
  return `${exp}.${sign(exp)}`;
}

function tokenOk(token) {
  if (!token || !SECRET) return false;
  const i = token.lastIndexOf('.');
  if (i < 0) return false;
  const exp = Number(token.slice(0, i));
  const sig = token.slice(i + 1);
  if (!exp || exp < Date.now()) return false;
  const good = sign(exp);
  if (sig.length !== good.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good));
  } catch (e) {
    return false;
  }
}

function authed(req) {
  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
  if (bearer && tokenOk(bearer[1].trim())) return true;
  const raw = req.headers.cookie || '';
  const m = raw.match(new RegExp('(?:^|;\\s*)' + COOKIE + '=([^;]+)'));
  if (!m) return false;
  let val = m[1];
  try {
    val = decodeURIComponent(val);
  } catch (e) {
    /* keep raw */
  }
  return tokenOk(val);
}

function passwordOk(input) {
  if (!ADMIN_PASSWORD) return false;
  const a = crypto.createHash('sha256').update(String(input == null ? '' : input)).digest();
  const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}

function cookieHeader(req, value, maxAge) {
  const host = String(req.headers.host || '');
  const secure = !(host.startsWith('localhost') || host.startsWith('127.'));
  const parts = [`${COOKIE}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

// ---- content ----
let cache = { at: 0, data: null };

async function getContent() {
  if (cache.data && Date.now() - cache.at < 20000) return cache.data;
  const { data } = await gh.readJson(CONTENT_PATH, EMPTY_CONTENT);
  const norm = {
    employees: Array.isArray(data.employees) ? data.employees : [],
    projects: Array.isArray(data.projects) ? data.projects : []
  };
  cache = { at: Date.now(), data: norm };
  return norm;
}

function dropCache() {
  cache = { at: 0, data: null };
}

async function saveContent(mutate, message) {
  const next = await gh.updateJson(CONTENT_PATH, EMPTY_CONTENT, (data) => {
    const norm = {
      employees: Array.isArray(data.employees) ? data.employees : [],
      projects: Array.isArray(data.projects) ? data.projects : []
    };
    return mutate(norm);
  }, message);
  dropCache();
  return next;
}

// ---- handlers ----
async function handleContact(req, res) {
  const ip = clientIp(req);
  if (!allow('contact:' + ip, 6, 60 * 60 * 1000)) {
    return json(res, 429, { ok: false, error: 'بعتنالنا كتير، جرب بعد شوية' });
  }
  const b = await readBody(req);
  if (clean(b.website, 50)) return json(res, 200, { ok: true }); // honeypot

  const name = clean(b.name, 80);
  const email = clean(b.email, 120);
  const phone = clean(b.phone, 30);
  const message = clean(b.message, 2000);

  if (name.length < 2) return json(res, 400, { ok: false, error: 'اكتب اسمك' });
  if (!isEmail(email)) return json(res, 400, { ok: false, error: 'الإيميل مش صح' });
  if (message.length < 5) return json(res, 400, { ok: false, error: 'اكتب رسالتك' });

  const at = new Date().toISOString();
  try {
    await gh.updateJson(MESSAGES_PATH, [], (data) => {
      const list = Array.isArray(data) ? data : [];
      list.unshift({ id: crypto.randomUUID(), name, email, phone, message, at, ip });
      return list.slice(0, 500);
    }, `رسالة جديدة من ${name}`);
  } catch (e) {
    console.error('contact: store failed:', e.message);
  }

  const text = [
    'رسالة جديدة من فورم موقع يوفيا',
    '',
    'الاسم: ' + name,
    'الإيميل: ' + email,
    'الموبايل: ' + (phone || '—'),
    'الوقت: ' + at,
    '',
    'الرسالة:',
    message
  ].join('\n');

  try {
    await sendMail({
      to: MAIL_TO,
      fromName: 'موقع يوفيا',
      replyTo: email,
      subject: 'رسالة جديدة من موقع يوفيا — ' + name,
      text
    });
  } catch (e) {
    console.error('contact: mail failed:', e.message);
    return json(res, 502, { ok: false, error: 'الإرسال اتأخر، جرب تاني' });
  }

  return json(res, 200, { ok: true });
}

async function handleLogin(req, res) {
  const ip = clientIp(req);
  if (!allow('login:' + ip, 12, 15 * 60 * 1000)) {
    return json(res, 429, { ok: false, error: 'محاولات كتير، استنى شوية' });
  }
  const b = await readBody(req);
  if (!ADMIN_PASSWORD || !SECRET) {
    return json(res, 500, { ok: false, error: 'إعدادات السيرفر ناقصة' });
  }
  if (!passwordOk(b.password)) {
    await new Promise((r) => setTimeout(r, 400));
    return json(res, 401, { ok: false, error: 'الباسورد غلط' });
  }
  return json(res, 200, { ok: true, token: issueToken() }, { 'Set-Cookie': cookieHeader(req, issueToken(), 7 * 24 * 60 * 60) });
}

function handleLogout(req, res) {
  return json(res, 200, { ok: true }, { 'Set-Cookie': cookieHeader(req, '', 0) });
}

async function handleAdminData(req, res) {
  const content = await getContent();
  let messages = [];
  try {
    const m = await gh.readJson(MESSAGES_PATH, []);
    messages = Array.isArray(m.data) ? m.data : [];
  } catch (e) {
    console.error('admin data: messages read failed:', e.message);
  }
  return json(res, 200, {
    ok: true,
    employees: content.employees,
    projects: content.projects,
    messages
  });
}

function normaliseEmployee(item) {
  const name = clean(item.name, 80);
  const role = clean(item.role, 80);
  const photo = item.photo ? String(item.photo) : '';
  if (name.length < 2) throw new Error('اسم الموظف قصير');
  if (role.length < 2) throw new Error('اكتب وظيفة الموظف');
  if (photo && !isDataImage(photo, MAX_PHOTO)) throw new Error('الصورة كبيرة أو مش صورة');
  return { name, role, photo };
}

function normaliseProject(item) {
  const title = clean(item.title, 120);
  const client = clean(item.client, 80);
  const description = clean(item.description, 800);
  const link = clean(item.link, 300);
  const image = item.image ? String(item.image) : '';
  if (title.length < 2) throw new Error('اكتب اسم المشروع');
  if (image && !isDataImage(image, MAX_IMAGE)) throw new Error('الصورة كبيرة أو مش صورة');
  if (link && !isHttpUrl(link)) throw new Error('اللينك لازم يبدأ بـ http');
  return { title, client, description, link, image };
}

async function handleSave(req, res, kind) {
  const b = await readBody(req);
  const action = clean(b.action, 20) || 'add';
  const item = b.item || {};
  const key = kind === 'employee' ? 'employees' : 'projects';
  const label = kind === 'employee' ? 'موظف' : 'مشروع';

  if (action === 'delete') {
    const id = clean(item.id, 60);
    if (!id) return json(res, 400, { ok: false, error: 'مفيش عنصر' });
    await saveContent((c) => {
      c[key] = c[key].filter((x) => x.id !== id);
      return c;
    }, `حذف ${label} من لوحة الإدارة`);
    return json(res, 200, { ok: true });
  }

  let record;
  try {
    record = kind === 'employee' ? normaliseEmployee(item) : normaliseProject(item);
  } catch (e) {
    return json(res, 400, { ok: false, error: e.message });
  }

  const id = clean(item.id, 60);
  if (action === 'update' && id) {
    await saveContent((c) => {
      c[key] = c[key].map((x) => (x.id === id ? Object.assign({}, x, record, { id }) : x));
      return c;
    }, `تعديل ${label} من لوحة الإدارة`);
    return json(res, 200, { ok: true });
  }

  const created = Object.assign({ id: crypto.randomUUID(), at: new Date().toISOString() }, record);
  await saveContent((c) => {
    c[key].unshift(created);
    return c;
  }, `إضافة ${label} جديد من لوحة الإدارة`);
  return json(res, 200, { ok: true, item: created });
}

async function handleDeleteMessage(req, res) {
  const b = await readBody(req);
  const id = clean(b.id, 60);
  if (!id) return json(res, 400, { ok: false, error: 'مفيش رسالة' });
  await gh.updateJson(MESSAGES_PATH, [], (data) => {
    const list = Array.isArray(data) ? data : [];
    return list.filter((x) => x.id !== id);
  }, 'حذف رسالة من لوحة الإدارة');
  return json(res, 200, { ok: true });
}

module.exports = async function handler(req, res) {
  const url = new URL(req.url, 'https://company-yovia.vercel.app');
  let path = url.pathname.replace(/^\/api/, '');
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  if (!path) path = '/';
  const method = (req.method || 'GET').toUpperCase();

  try {
    if (path === '/health') {
      return json(res, 200, {
        ok: true,
        env: {
          adminPassword: !!ADMIN_PASSWORD,
          sessionSecret: !!SECRET,
          smtpPass: !!process.env.SMTP_PASS,
          ghToken: !!process.env.GH_TOKEN
        }
      });
    }

    if (path === '/content' && method === 'GET') {
      const content = await getContent();
      return json(res, 200, content, { 'Cache-Control': 'public, max-age=15' });
    }

    if (path === '/contact' && method === 'POST') return await handleContact(req, res);

    if (path === '/admin/login' && method === 'POST') return await handleLogin(req, res);
    if (path === '/admin/logout' && method === 'POST') return handleLogout(req, res);

    if (path.startsWith('/admin/')) {
      if (!authed(req)) return json(res, 401, { ok: false, error: 'سجّل دخول الأول' });
      if (path === '/admin/me' && method === 'GET') return json(res, 200, { ok: true });
      if (path === '/admin/data' && method === 'GET') return await handleAdminData(req, res);
      if (path === '/admin/employee' && method === 'POST') return await handleSave(req, res, 'employee');
      if (path === '/admin/project' && method === 'POST') return await handleSave(req, res, 'project');
      if (path === '/admin/message' && method === 'POST') return await handleDeleteMessage(req, res);
    }

    return json(res, 404, { ok: false, error: 'مش موجود' });
  } catch (e) {
    console.error('api error', path, e && e.message);
    return json(res, 500, { ok: false, error: 'حصل خطأ في السيرفر' });
  }
};
