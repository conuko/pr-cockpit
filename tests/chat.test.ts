import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listChat, resetChat, sendChat } from '../server/claude/chat.ts';
import { getRun, type LiveRun } from '../server/claude/runner.ts';

const ended = (run: LiveRun) => new Promise((resolve) => run.listeners.add((e) => e.kind === 'end' && resolve(null)));

let goOffline: () => void;
beforeEach(() => {
  vi.stubEnv('GITHUB_TOKEN', 'test-token');
  const offline = new Promise<never>((_, reject) => (goOffline = () => reject(new Error('offline'))));
  vi.stubGlobal('fetch', () => offline);
});
afterEach(() => {
  resetChat('acme/shop', 7);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('chat', () => {
  it('shows why a question got no answer', async () => {
    const run = sendChat('acme/shop', 7, 'Why the lock?', { model: '', effort: '' });
    goOffline();
    await ended(run);

    expect(listChat('acme/shop', 7).map((m) => [m.role, m.content])).toEqual([
      ['user', 'Why the lock?'],
      ['assistant', expect.stringContaining('offline')],
    ]);
  });

  it('stops the run and stays empty when it is cleared while Claude is working', async () => {
    const run = sendChat('acme/shop', 7, 'Why the lock?', { model: '', effort: '' });
    resetChat('acme/shop', 7);
    goOffline();
    await ended(run);

    expect(getRun(run.id)?.status).toBe('cancelled');
    expect(listChat('acme/shop', 7)).toEqual([]);
  });
});
