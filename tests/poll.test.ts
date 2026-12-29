import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const github = vi.hoisted(() => ({ reads: 0 }));
const calls = vi.hoisted(() => ({ notified: 0, prepared: 0 }));
vi.mock('../server/github/inbox.ts', () => ({ getInbox: async () => (github.reads++, { items: [] }) }));
vi.mock('../server/notify.ts', () => ({ notifyChanges: () => void calls.notified++, forgetInbox: () => {} }));
// A review that never ends.
vi.mock('../server/claude/auto.ts', () => ({ autoReview: () => (calls.prepared++, new Promise(() => {})) }));

const { saveSettings } = await import('../server/db.ts');
const { startPolling, stopPolling } = await import('../server/poll.ts');

describe('polling', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    github.reads = calls.notified = calls.prepared = 0;
    saveSettings({ pollSeconds: 60 });
  });
  afterEach(() => {
    stopPolling();
    vi.useRealTimers();
  });

  it('leaves GitHub alone while notifications and automatic reviews are off', async () => {
    saveSettings({ nativeNotifications: false, autoReview: false });

    startPolling();
    await vi.advanceTimersByTimeAsync(180_000);

    expect(github.reads).toBe(0);
  });

  it('keeps notifying while an automatic review runs', async () => {
    saveSettings({ nativeNotifications: true, autoReview: true });

    startPolling();
    await vi.advanceTimersByTimeAsync(120_000);

    expect(calls.notified).toBe(3);
  });

  it('starts automatic reviews that are switched on later, without a restart', async () => {
    saveSettings({ nativeNotifications: false, autoReview: false });
    startPolling();
    await vi.advanceTimersByTimeAsync(60_000);

    saveSettings({ autoReview: true });
    await vi.advanceTimersByTimeAsync(60_000);

    expect(calls.prepared).toBe(1);
  });
});
