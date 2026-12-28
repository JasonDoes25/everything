/**
 * Local account sessions in production, with the original in-browser mock
 * retained only for the offline demo and unit tests.
 */
export function sdk() {
  return typeof window !== 'undefined' ? window.puter : undefined;
}

export function puterEnv() {
  return sdk()?.env || 'local';
}

export function canSignOut() {
  return puterEnv() !== 'app';
}

let userPromise = null;
let signedInUser = null;

function normalizeUser(user) {
  if (!user?.uuid) return null;
  const username = String(user.username || '');
  return {
    id: String(user.uuid),
    uuid: String(user.uuid),
    username,
    name: String(user.name || username),
    email: user.email || null,
    role: user.role || null,
  };
}

async function authRequest(path, body = null, method = 'GET') {
  const target = new URL(path, globalThis.location?.origin || 'http://localhost').toString();
  const response = await fetch(target, {
    method,
    credentials: 'same-origin',
    headers: body === null ? {} : { 'Content-Type': 'application/json' },
    body: body === null ? undefined : JSON.stringify(body),
    cache: 'no-store',
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.message || `Request failed (${response.status})`);
    error.status = response.status;
    error.code = data.error || 'error';
    throw error;
  }
  return data;
}

export function cachedUser() {
  return signedInUser;
}

export function isSignedIn() {
  try {
    const auth = sdk()?.auth;
    if (typeof auth?.isSignedIn === 'function') return !!auth.isSignedIn();
  } catch {}
  return !!signedInUser;
}

export async function currentUser({ refresh = false } = {}) {
  if (refresh) {
    userPromise = null;
    signedInUser = null;
  }
  if (signedInUser && !refresh) return signedInUser;

  const mockAuth = sdk()?.auth;
  if (typeof mockAuth?.getUser === 'function') {
    userPromise ||= mockAuth.getUser().then((user) => {
      signedInUser = normalizeUser(user);
      return signedInUser;
    }).catch((error) => {
      userPromise = null;
      throw error;
    });
    return userPromise;
  }

  userPromise ||= authRequest('/api/auth/me').then(({ user }) => {
    signedInUser = user || null;
    return signedInUser;
  }).catch((error) => {
    userPromise = null;
    throw error;
  });
  return userPromise;
}

export async function signIn(credentials = {}) {
  const mockAuth = sdk()?.auth;
  if (typeof mockAuth?.signIn === 'function') {
    await mockAuth.signIn();
    return currentUser({ refresh: true });
  }
  const { user } = await authRequest('/api/auth/login', credentials, 'POST');
  signedInUser = user;
  userPromise = Promise.resolve(user);
  return user;
}

export async function createFirstAdmin(details) {
  const { user } = await authRequest('/api/auth/setup', details, 'POST');
  signedInUser = user;
  userPromise = Promise.resolve(user);
  return user;
}

export async function signOut() {
  const mockAuth = sdk()?.auth;
  try {
    if (typeof mockAuth?.signOut === 'function') await mockAuth.signOut();
    else await authRequest('/api/auth/logout', null, 'POST');
  } finally {
    signedInUser = null;
    userPromise = null;
  }
}

export async function profilePicture(username) {
  try {
    const fn = sdk()?.auth?.getProfilePicture;
    if (typeof fn !== 'function') return null;
    const pic = username ? await fn.call(sdk().auth, username) : await fn.call(sdk().auth);
    return typeof pic === 'string' && pic.startsWith('data:image/') ? pic : null;
  } catch {
    return null;
  }
}
