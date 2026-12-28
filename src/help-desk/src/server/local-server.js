import http from 'node:http';
import { createReadStream } from 'node:fs';
import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { createBackend } from './backend.js';
import { PostgresKV } from './local-kv.js';
import { randomId } from '../shared/ids.js';

const { Pool } = pg;
const scrypt = promisify(scryptCallback);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, '../..');
const DATA_ROOT = path.resolve(process.env.DATA_DIR || path.join(APP_ROOT, 'data'));
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const SESSION_DAYS = 7;
const SESSION_COOKIE = 'hd_session';
const SETUP_KEY = process.env.SETUP_KEY || randomBytes(24).toString('hex');
const JSON_LIMIT = 2 * 1024 * 1024;
const FILE_LIMIT = 105 * 1024 * 1024;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgres://helpdesk:helpdesk@127.0.0.1:5432/helpdesk',
  max: Number(process.env.DB_POOL_SIZE || 10),
});
const kv = new PostgresKV(pool);
let backend;
const loginFailures = new Map();

const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
};
const hashToken = (token) => createHash('sha256').update(token).digest('hex');

function cookieValue(header, name) {
  for (const part of String(header || '').split(';')) {
    const at = part.indexOf('=');
    if (at > -1 && part.slice(0, at).trim() === name) return decodeURIComponent(part.slice(at + 1).trim());
  }
  return '';
}
function sessionCookie(token, maxAge = SESSION_DAYS * 86400) {
  const secure = process.env.COOKIE_SECURE === 'true' ? '; Secure' : '';
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}
function publicUser(user) {
  if (!user) return null;
  return { id: user.id, uuid: user.id, username: user.username, name: user.name, email: user.email, role: user.role, active: user.active };
}
async function derivePassword(password, salt = randomBytes(16)) {
  const derived = await scrypt(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return { salt: salt.toString('hex'), hash: derived.toString('hex') };
}
async function verifyPassword(password, saltHex, hashHex) {
  const actual = await derivePassword(password, Buffer.from(saltHex, 'hex'));
  const expected = Buffer.from(hashHex, 'hex');
  const supplied = Buffer.from(actual.hash, 'hex');
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}
async function readRequest(req, limit) {
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > limit) return null;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}
async function getSession(req) {
  const token = cookieValue(req.headers.cookie, SESSION_COOKIE);
  if (!token) return null;
  const { rows } = await pool.query(
    `SELECT u.* FROM helpdesk_sessions s JOIN helpdesk_users u ON u.id=s.user_id
     WHERE s.token_hash=$1 AND s.expires_at > NOW() AND u.active=true`,
    [hashToken(token)],
  );
  return rows[0] || null;
}
async function createSession(user) {
  const token = randomBytes(32).toString('hex');
  await pool.query(
    'INSERT INTO helpdesk_sessions(token_hash,user_id,expires_at) VALUES($1,$2,NOW()+($3 * INTERVAL \'1 day\'))',
    [hashToken(token), user.id, SESSION_DAYS],
  );
  return token;
}
async function firstAdmin() {
  const { rows } = await pool.query("SELECT id FROM helpdesk_users WHERE role='admin' AND active=true ORDER BY created_at LIMIT 1");
  return rows[0]?.id || null;
}
async function initDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS helpdesk_users (
      id text PRIMARY KEY,
      username text NOT NULL UNIQUE,
      name text NOT NULL,
      email text NOT NULL,
      role text NOT NULL CHECK (role IN ('admin','agent')),
      password_salt text NOT NULL,
      password_hash text NOT NULL,
      active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS helpdesk_sessions (
      token_hash text PRIMARY KEY,
      user_id text NOT NULL REFERENCES helpdesk_users(id) ON DELETE CASCADE,
      expires_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS helpdesk_sessions_expiry_idx ON helpdesk_sessions(expires_at);
  `);
  await kv.init();
  await pool.query('DELETE FROM helpdesk_sessions WHERE expires_at <= NOW()');
  await fs.mkdir(DATA_ROOT, { recursive: true });
  await fs.mkdir(path.join(DATA_ROOT, 'files'), { recursive: true });
}

function localFilePath(relative) {
  const normalized = String(relative || '').replaceAll('\\', '/').replace(/^[/]+/, '');
  const target = path.resolve(DATA_ROOT, normalized);
  if (target !== DATA_ROOT && !target.startsWith(DATA_ROOT + path.sep)) throw new Error('Invalid storage path');
  return target;
}
const fileStore = {
  async write(relative, blob) {
    const target = localFilePath(relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    const bytes = Buffer.from(await blob.arrayBuffer());
    await fs.writeFile(target, bytes);
    return { path: relative };
  },
  async read(relative) {
    const bytes = await fs.readFile(localFilePath(relative));
    return new Blob([bytes]);
  },
  async delete(relative, options = {}) {
    await fs.rm(localFilePath(relative), { recursive: !!options.recursive, force: true });
  },
};

async function authRoute(req, res, url) {
  if (req.method === 'GET' && url.pathname === '/api/auth/status') {
    const { rows } = await pool.query('SELECT COUNT(*)::int AS count FROM helpdesk_users');
    return json(res, 200, { initialized: rows[0].count > 0 });
  }
  if (req.method === 'GET' && url.pathname === '/api/auth/me') {
    const user = await getSession(req);
    return json(res, 200, { user: publicUser(user) });
  }
  if (req.method === 'POST' && url.pathname === '/api/auth/setup') {
    const bytes = await readRequest(req, JSON_LIMIT);
    if (!bytes) return json(res, 413, { error: 'too_large', message: 'Request is too large' });
    const body = JSON.parse(bytes.toString('utf8') || '{}');
    const suppliedKey = Buffer.from(String(body.setupKey || ''));
    const expectedKey = Buffer.from(SETUP_KEY);
    if (suppliedKey.length !== expectedKey.length || !timingSafeEqual(suppliedKey, expectedKey)) {
      return json(res, 403, { error: 'invalid_setup_key', message: 'The initial setup key is incorrect. Check the server configuration or startup log.' });
    }
    const username = String(body.username || '').trim().toLowerCase();
    const name = String(body.name || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    if (!/^[a-z0-9._-]{3,40}$/.test(username) || !name || !/^\S+@\S+\.\S+$/.test(email) || password.length < 12) {
      return json(res, 400, { error: 'invalid', message: 'Enter a name, valid email, username (3–40 characters) and a password of at least 12 characters.' });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(987654321)');
      const count = await client.query('SELECT COUNT(*)::int AS count FROM helpdesk_users');
      if (count.rows[0].count) {
        await client.query('ROLLBACK');
        return json(res, 409, { error: 'already_initialized', message: 'Initial setup has already been completed.' });
      }
      const creds = await derivePassword(password);
      const user = { id: randomId(20), username, name, email, role: 'admin' };
      await client.query(
        'INSERT INTO helpdesk_users(id,username,name,email,role,password_salt,password_hash) VALUES($1,$2,$3,$4,$5,$6,$7)',
        [user.id, user.username, user.name, user.email, user.role, creds.salt, creds.hash],
      );
      await client.query('COMMIT');
      const token = await createSession(user);
      return json(res, 201, { user: publicUser(user) }, { 'Set-Cookie': sessionCookie(token) });
    } catch (error) {
      await client.query('ROLLBACK');
      if (error.code === '23505') return json(res, 409, { error: 'exists', message: 'That username is already in use.' });
      throw error;
    } finally {
      client.release();
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/auth/login') {
    const ip = req.socket.remoteAddress || 'local';
    const attempt = loginFailures.get(ip);
    if (attempt && attempt.until > Date.now() && attempt.count >= 8) {
      return json(res, 429, { error: 'rate_limited', message: 'Too many sign-in attempts. Wait 15 minutes and try again.' });
    }
    if (attempt && attempt.until <= Date.now()) loginFailures.delete(ip);
    const bytes = await readRequest(req, JSON_LIMIT);
    if (!bytes) return json(res, 413, { error: 'too_large', message: 'Request is too large' });
    const body = JSON.parse(bytes.toString('utf8') || '{}');
    const username = String(body.username || '').trim().toLowerCase();
    const password = String(body.password || '');
    const { rows } = await pool.query('SELECT * FROM helpdesk_users WHERE username=$1 AND active=true', [username]);
    const user = rows[0];
    const valid = user ? await verifyPassword(password, user.password_salt, user.password_hash) : false;
    if (!valid) {
      const next = loginFailures.get(ip) || { count: 0, until: Date.now() + 15 * 60 * 1000 };
      next.count++;
      if (next.count >= 8) next.until = Date.now() + 15 * 60 * 1000;
      loginFailures.set(ip, next);
      return json(res, next.count >= 8 ? 429 : 401, {
        error: next.count >= 8 ? 'rate_limited' : 'invalid_credentials',
        message: next.count >= 8 ? 'Too many sign-in attempts. Wait 15 minutes and try again.' : 'Username or password is incorrect.',
      });
    }
    loginFailures.delete(ip);
    const token = await createSession(user);
    return json(res, 200, { user: publicUser(user) }, { 'Set-Cookie': sessionCookie(token) });
  }
  if (req.method === 'POST' && url.pathname === '/api/auth/password') {
    const user = await getSession(req);
    if (!user) return json(res, 401, { error: 'unauthorized', message: 'Sign in to change your password.' });
    const bytes = await readRequest(req, JSON_LIMIT);
    if (!bytes) return json(res, 413, { error: 'too_large', message: 'Request is too large' });
    const body = JSON.parse(bytes.toString('utf8') || '{}');
    const currentPassword = String(body.currentPassword || '');
    const newPassword = String(body.newPassword || '');
    if (newPassword.length < 12) return json(res, 400, { error: 'invalid', message: 'The new password must contain at least 12 characters.' });
    if (!(await verifyPassword(currentPassword, user.password_salt, user.password_hash))) {
      return json(res, 401, { error: 'invalid_password', message: 'The current password is incorrect.' });
    }
    const creds = await derivePassword(newPassword);
    await pool.query('UPDATE helpdesk_users SET password_salt=$2,password_hash=$3 WHERE id=$1', [user.id, creds.salt, creds.hash]);
    const currentToken = cookieValue(req.headers.cookie, SESSION_COOKIE);
    await pool.query('DELETE FROM helpdesk_sessions WHERE user_id=$1 AND token_hash<>$2', [user.id, hashToken(currentToken)]);
    return json(res, 200, { ok: true });
  }
  if (req.method === 'POST' && url.pathname === '/api/auth/logout') {
    const token = cookieValue(req.headers.cookie, SESSION_COOKIE);
    if (token) await pool.query('DELETE FROM helpdesk_sessions WHERE token_hash=$1', [hashToken(token)]);
    return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
  }
  const resetPasswordMatch = url.pathname.match(/^\/api\/auth\/users\/([a-z0-9]+)\/password$/);
  if (resetPasswordMatch && req.method === 'POST') {
    const admin = await getSession(req);
    if (!admin || admin.role !== 'admin') return json(res, 403, { error: 'forbidden', message: 'Administrator access is required.' });
    const bytes = await readRequest(req, JSON_LIMIT);
    if (!bytes) return json(res, 413, { error: 'too_large', message: 'Request is too large' });
    const body = JSON.parse(bytes.toString('utf8') || '{}');
    const password = String(body.password || '');
    if (password.length < 12) return json(res, 400, { error: 'invalid', message: 'The temporary password must contain at least 12 characters.' });
    const userId = resetPasswordMatch[1];
    const creds = await derivePassword(password);
    const result = await pool.query('UPDATE helpdesk_users SET password_salt=$2,password_hash=$3 WHERE id=$1', [userId, creds.salt, creds.hash]);
    if (!result.rowCount) return json(res, 404, { error: 'not_found', message: 'That local account does not exist.' });
    await pool.query('DELETE FROM helpdesk_sessions WHERE user_id=$1', [userId]);
    return json(res, 200, { ok: true });
  }
  if (url.pathname === '/api/auth/users' && req.method === 'GET') {
    const user = await getSession(req);
    if (!user || user.role !== 'admin') return json(res, 403, { error: 'forbidden', message: 'Administrator access is required.' });
    const { rows } = await pool.query('SELECT id,username,name,email,role,active,created_at FROM helpdesk_users ORDER BY created_at');
    return json(res, 200, { users: rows });
  }
  if (url.pathname === '/api/auth/users' && req.method === 'POST') {
    const admin = await getSession(req);
    if (!admin || admin.role !== 'admin') return json(res, 403, { error: 'forbidden', message: 'Administrator access is required.' });
    const bytes = await readRequest(req, JSON_LIMIT);
    if (!bytes) return json(res, 413, { error: 'too_large', message: 'Request is too large' });
    const body = JSON.parse(bytes.toString('utf8') || '{}');
    const username = String(body.username || '').trim().toLowerCase();
    const name = String(body.name || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const role = body.role === 'admin' ? 'admin' : 'agent';
    if (!/^[a-z0-9._-]{3,40}$/.test(username) || !name || !/^\S+@\S+\.\S+$/.test(email) || password.length < 12) {
      return json(res, 400, { error: 'invalid', message: 'Enter valid account details and a password of at least 12 characters.' });
    }
    const creds = await derivePassword(password);
    const created = { id: randomId(20), username, name, email, role };
    try {
      await pool.query(
        'INSERT INTO helpdesk_users(id,username,name,email,role,password_salt,password_hash) VALUES($1,$2,$3,$4,$5,$6,$7)',
        [created.id, username, name, email, role, creds.salt, creds.hash],
      );
    } catch (error) {
      if (error.code === '23505') return json(res, 409, { error: 'exists', message: 'That username is already in use.' });
      throw error;
    }
    return json(res, 201, { user: publicUser(created) });
  }
  return false;
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/auth/')) {
    try {
      const handled = await authRoute(req, res, url);
      if (handled !== false) return;
    } catch (error) {
      console.error('Authentication request failed:', error);
      return json(res, 500, { error: 'server_error', message: 'The authentication request could not be completed.' });
    }
  }

  if (url.pathname.startsWith('/api/')) {
    try {
      const isFile = req.method === 'POST' && /\/files$/.test(url.pathname);
      const bytes = await readRequest(req, isFile ? FILE_LIMIT : JSON_LIMIT);
      if (!bytes) return json(res, 413, { error: 'too_large', message: isFile ? 'Files can be up to 100 MB' : 'Request is too large' });
      let body = null;
      let raw = null;
      if (isFile) raw = new Blob([bytes], { type: req.headers['content-type'] || 'application/octet-stream' });
      else if (bytes.length && ['POST', 'PUT'].includes(req.method)) {
        try { body = JSON.parse(bytes.toString('utf8')); }
        catch { return json(res, 400, { error: 'invalid_json', message: 'The request body is not valid JSON.' }); }
      }
      const session = await getSession(req);
      const currentBackend = backend || (backend = createBackend({
        kv,
        fs: fileStore,
        email: null,
        ownerUuid: firstAdmin,
        log: (error) => console.error(error),
      }));
      const result = await currentBackend.handle({
        method: req.method,
        path: url.pathname.replace(/\/+$/, '') || '/',
        query: Object.fromEntries(url.searchParams),
        headers: { 'content-type': req.headers['content-type'], 'x-file-name': req.headers['x-file-name'] },
        body,
        raw,
        ip: req.socket.remoteAddress || 'local',
        who: async () => session ? { uuid: session.id, username: session.username, email: session.email } : null,
      });
      if (result.response instanceof Response) {
        const response = result.response;
        res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
        res.end(Buffer.from(await response.arrayBuffer()));
      } else json(res, result.status || 200, result.body || {});
      return;
    } catch (error) {
      console.error('Helpdesk API request failed:', error);
      return json(res, 500, { error: 'server_error', message: 'The request could not be completed.' });
    }
  }

  const dist = path.join(APP_ROOT, 'dist');
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  const target = path.resolve(dist, '.' + pathname);
  if (!target.startsWith(dist + path.sep) && target !== dist) return json(res, 400, { error: 'bad_path', message: 'Invalid path' });
  try {
    const stat = await fs.stat(target);
    if (!stat.isFile()) throw new Error('not a file');
    const ext = path.extname(target).toLowerCase();
    const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };
    res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream' });
    createReadStream(target).pipe(res);
  } catch {
    try {
      const index = await fs.readFile(path.join(dist, 'index.html'));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(index);
    } catch {
      json(res, 503, { error: 'not_built', message: 'Build the frontend first with npm run build.' });
    }
  }
}

await initDatabase();
const server = http.createServer((req, res) => { handle(req, res).catch((error) => { console.error(error); if (!res.headersSent) json(res, 500, { error: 'server_error', message: 'Unexpected server error.' }); }); });
server.listen(PORT, HOST, () => {
  console.log(`Help Desk listening on http://${HOST}:${PORT}`);
  if (!process.env.SETUP_KEY) console.log(`Initial administrator setup key: ${SETUP_KEY}`);
});

async function shutdown() {
  server.close();
  await pool.end();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
