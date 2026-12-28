/**
 * HTTP client for the standalone local Help Desk server.
 */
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
export function serverUrl() {
  return location.origin;
}

async function parse(response) {
  const type = response.headers.get('content-type') || '';
  const body = type.includes('application/json') ? await response.json().catch(() => null) : null;
  if (!response.ok) throw new ApiError(response.status, body || { message: `Request failed (${response.status})` });
  return body;
}

export async function request(server, method, path, {
  body = null, raw = null, headers = {}, signal, asResponse = false, retries = 0,
} = {}) {
  if (server !== LOCAL) {
    throw new ApiError(400, { error: 'local_only', message: 'This offline build can connect only to its local Help Desk server.' });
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
  createDesk: (_server, body) => request(LOCAL, 'POST', '/api/desks', { body }),
  join: (_server, desk, body) => request(LOCAL, 'POST', `/api/join/${desk}`, { body }),
  invite: (_server, desk, code) => request(LOCAL, 'GET', `/api/invite/${desk}/${encodeURIComponent(code)}`),
  health: () => request(LOCAL, 'GET', '/health'),
};
