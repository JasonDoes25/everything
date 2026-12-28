import { h, uid } from '../ui/dom.js';
import { openDialog } from '../ui/dialog.js';
import { createEditor } from '../ui/editor.js';
import { toast, toastError } from '../ui/toast.js';
import { app } from '../app.js';
import { request, LOCAL } from '../client/api.js';

/** Edit your display name and reply signature on this help desk. */
export function profileDialog() {
  const me = app.me;
  const nameId = uid('name');
  const name = h(`input#${nameId}.input`, { value: me?.name || '', maxlength: 80, autocomplete: 'name' });
  const sig = createEditor({ label: 'Signature', placeholder: 'Added to the end of your public replies (optional)', minHeight: 70 });
  sig.setHtml(me?.signature || '');
  openDialog({
    title: 'Your profile',
    description: 'How you appear to teammates and customers on this help desk.',
    body: h('div.stack',
      h('div.field', h('label.field-label', { for: nameId }, 'Display name'), name),
      h('div.field', h('span.field-label', 'Signature'), sig.el),
      h('button.btn.btn-ghost', { type: 'button', onclick: changePasswordDialog }, 'Change account password')),
    actions: [
      { label: 'Cancel' },
      {
        label: 'Save', primary: true,
        run: async () => {
          if (!name.value.trim()) {
            name.setAttribute('aria-invalid', 'true');
            name.focus();
            return false;
          }
          try {
            const res = await app.api.post(`/members/${me.uuid}`, { name: name.value.trim(), signature: sig.getHtml() });
            app.replica.setMembers({ ...app.replica.members, [me.uuid]: res.member });
            toast('Profile saved', { kind: 'success' });
            return true;
          } catch (e) {
            toastError(e);
            return false;
          }
        },
      },
    ],
  });
}

function changePasswordDialog() {
  const currentId = uid('current-password');
  const nextId = uid('new-password');
  const confirmId = uid('confirm-password');
  const current = h(`input#${currentId}.input`, { type: 'password', required: true, autocomplete: 'current-password' });
  const next = h(`input#${nextId}.input`, { type: 'password', required: true, minlength: 12, autocomplete: 'new-password' });
  const confirm = h(`input#${confirmId}.input`, { type: 'password', required: true, minlength: 12, autocomplete: 'new-password' });
  const error = h('p.field-error', { role: 'alert' });
  openDialog({
    title: 'Change account password',
    description: 'Use at least 12 characters. This changes your local Help Desk login password.',
    body: h('div.stack',
      h('div.field', h('label.field-label', { for: currentId }, 'Current password'), current),
      h('div.field', h('label.field-label', { for: nextId }, 'New password'), next),
      h('div.field', h('label.field-label', { for: confirmId }, 'Confirm new password'), confirm),
      error),
    actions: [
      { label: 'Cancel' },
      { label: 'Update password', primary: true, run: async () => {
        if (next.value !== confirm.value) {
          error.textContent = 'The new passwords do not match.';
          return false;
        }
        try {
          await request(LOCAL, 'POST', '/api/auth/password', { body: { currentPassword: current.value, newPassword: next.value } });
          toast('Account password updated.', { kind: 'success' });
          return true;
        } catch (e) {
          error.textContent = e?.message || 'Could not update the password.';
          return false;
        }
      }},
    ],
  });
  current.focus();
}
