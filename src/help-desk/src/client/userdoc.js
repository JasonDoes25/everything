/**
 * Per-browser list of desks available to the signed-in local account.
 * The authoritative user, ticket and membership data remains on the server.
 */
const KEY = 'help-desk:user-doc';

export const deskRef = (server, desk) => `${server}/${desk}`;

export async function loadUserDoc() {
  try {
    const doc = JSON.parse(localStorage.getItem(KEY) || '{}');
    return { desks: doc.desks || {}, server: 'local', last: doc.last || null, prefs: doc.prefs || {} };
  } catch {
    return { desks: {}, server: 'local', last: null, prefs: {} };
  }
}

async function save(doc) {
  localStorage.setItem(KEY, JSON.stringify(doc));
}

export async function rememberDesk(entry) {
  const doc = await loadUserDoc();
  const ref = deskRef('local', entry.desk);
  doc.desks[ref] = { server: 'local', desk: entry.desk, name: entry.name, role: entry.role, at: Date.now() };
  doc.last = ref;
  await save(doc);
  return ref;
}

export async function forgetDesk(ref) {
  const doc = await loadUserDoc();
  delete doc.desks[ref];
  if (doc.last === ref) doc.last = Object.keys(doc.desks)[0] || null;
  await save(doc);
}

export async function setLast(ref) {
  const doc = await loadUserDoc();
  doc.last = ref;
  await save(doc);
}

export async function saveServer() {
  return 'local';
}

export async function savePref(name, value) {
  const doc = await loadUserDoc();
  doc.prefs[name] = value;
  await save(doc);
}
