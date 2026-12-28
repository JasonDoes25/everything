/**
 * Local account/session adapter. This module intentionally has no Puter SDK dependency.
 */
let userPromise = null;
let signedInUser = null;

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

export function sdk() {
  return undefined;
}

export function puterEnv() {
  return 'local';
}

export function canSignOut() {
  return true;
}

export function cachedUser() {
  return signedInUser;
}

export function isSignedIn() {
  return !!signedInUser;
}

export async function currentUser({ refresh = false } = {}) {
  if (refresh) userPromise = null;
  if (signedInUser && !refresh) return signedInUser;
  userPromise ||= authRequest('/api/auth/me').then(({ user }) => {
    signedInUser = user || null;
    return signedInUser;
  }).catch((error) => {
    userPromise = null;
    throw error;
  });
  return userPromise;
}

export async function signIn({ username, password }) {
  const { user } = await authRequest('/api/auth/login', { username, password }, 'POST');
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
  try {
    await authRequest('/api/auth/logout', null, 'POST');
  } finally {
    signedInUser = null;
    userPromise = null;
  }
}

export async function profilePicture() {
  return null;
}
