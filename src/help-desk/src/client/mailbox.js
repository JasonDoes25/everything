/**
 * Email inbox polling is intentionally disabled in the offline-first build.
 * SMTP support can be added as a separately configured local service.
 */
export async function mailboxAddress() {
  return null;
}
export async function mailboxAccess() {
  return false;
}
export async function importMailbox() {
  throw new Error('Email inbox integration is not configured in this offline build.');
}
export function watchMailbox() {
  return () => {};
}
