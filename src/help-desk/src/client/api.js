/**
 * HTTP client for the standalone local Help Desk server. The in-browser
 * MemoryKV backend is used only by mock.html and unit tests.
 */
import { sdk, currentUser } from './puter.js';

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.message || `Request failed (${status})`);
    this.status = status;
    this.code = body?.error || 'error';
    this.field = body?.field;
    this.current = body?.current;
  }
}

export function accessRevoked(e) {
  return (e?.status === 404 && e.code === 'no_desk') || (e?.status === 403 && e.code === 'not_member');
}

export const LOCAL = 'local';
export function serverUrl(server) {
  return server === LOCAL ? location.origin : `https://${server}.puter.work`;
}

let localBackend = null;
async function local() {
  if (!localBackend) {
    const { createBackend } = await import('../server/backend.js');
    const p = sdk();
    localBackend = createBackend({
      kv: p.kv,
      fs: p.fs,
      email: null,
      ownerUuid: async () => (await currentUser()).uuid,
      log: (e) => console.error(e),
    });
  }
  return localBackend;
}

export function resetLocalBackend() {
  localBackend = null;
}

async function callLocal(method, path, { body = null, raw = null, headers = {} } = {}) {
  const [pathname, queryString] = path.split('?');
  const res = await (await local()).handle({
    method,
    path: pathname,
    query: Object.fromEntries(new URLSearchParams(queryString || '')),
    body: body === null ? null : structuredClone(body),
    raw,
    headers,
    who: async () => {
      const user = await currentUser();
      return user ? { uuid: user.uuid, username: user.username } : null;
    },
  });
  if (res.response) return res.response;
  if (res.status >= 400) throw new ApiError(res.status, res.body);
  return res.body;
}

async function parse(response) {
  const type = response.headers.get('content-type') || '';
  const body = type.includes('application/json') ? await response.json().catch(() => null) : null;
  if (!response.ok) throw new ApiError(response.status, body || { message: `Request failed (${response.status})` });
  return body;
}

export async function request(server, method, path, {
  body = null, raw = null, headers = {}, signal, asResponse = false,
} = {}) {
  if (server !== LOCAL) {
    throw new ApiError(400, { error: 'local_only', message: 'This offline build can connect only to its local Help Desk server.' });
  }

  // The mock is loaded explicitly by mock.html and is never included in index.html.
  if (sdk()?.kv) {
    const result = await callLocal(method, path, { body, raw, headers });
    return result;
  }

  const init = { method, credentials: 'same-origin', headers: { ...headers }, signal, cache: 'no-store' };
  if (raw) init.body = raw;
  else if (body !== null) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  try {
    const response = await fetch(path, init);
    if (asResponse && response.ok) return response;
    return await parse(response);
  } catch (error) {
    if (error instanceof ApiError || error?.name === 'AbortError') throw error;
    throw new ApiError(0, { error: 'offline', message: 'Could not reach the local Help Desk server. Check that it is running.' });
  }
}

export class DeskApi {
  constructor(server, desk) {
    this.server = server;
    this.desk = desk;
    this.base = `/api/d/${encodeURIComponent(desk)}`;
  }
  get isLocal() { return true; }
  get(path, opts) { return request(this.server, 'GET', `${this.base}${path}`, opts); }
  post(path, body, opts) { return request(this.server, 'POST', `${this.base}${path}`, { ...opts, body: body ?? {} }); }
  put(path, body, opts) { return request(this.server, 'PUT', `${this.base}${path}`, { ...opts, body: body ?? {} }); }
  del(path, opts) { return request(this.server, 'DELETE', `${this.base}${path}`, opts); }
  upload(file) {
    return request(this.server, 'POST', `${this.base}/files`, {
      raw: file,
      headers: { 'x-file-name': encodeURIComponent(file.name || 'file'), 'content-type': file.type || 'application/octet-stream' },
    });
  }
  async fileBlob(id) {
    const response = await request(this.server, 'GET', `${this.base}/files/${id}`, { asResponse: true });
    return response.blob();
  }
}

export const serverApi = {
  createDesk: (server, body) => request(server, 'POST', '/api/desks', { body }),
  join: (server, desk, body) => request(server, 'POST', `/api/join/${desk}`, { body }),
  invite: (server, desk, code) => request(server, 'GET', `/api/invite/${desk}/${encodeURIComponent(code)}`),
  health: (server) => request(server, 'GET', '/health'),
};
