import { describe, it, expect, vi } from 'vitest';
import { mailboxAddress, mailboxAccess, importMailbox, watchMailbox } from '../src/client/mailbox.js';

describe('offline email channel', () => {
  it('does not expose a cloud mailbox address', async () => {
    expect(await mailboxAddress()).toBeNull();
  });

  it('reports that no external mailbox is connected', async () => {
    expect(await mailboxAccess()).toBe(false);
  });

  it('does not import messages from an external mailbox', async () => {
    await expect(importMailbox({ ref: 'local/desk1' })).rejects.toThrow('not configured in this offline build');
  });

  it('does not start background mailbox polling', () => {
    const stop = watchMailbox({ ref: 'local/desk1' });
    expect(typeof stop).toBe('function');
    expect(stop()).toBeUndefined();
  });
});
