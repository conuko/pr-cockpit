import { describe, expect, it, vi } from 'vitest';
import { resolveKey, type ShortcutMap } from '../web/src/lib/shortcuts.ts';

describe('resolveKey', () => {
  const settings = vi.fn();
  const snooze = vi.fn();
  // The app shell and the inbox each register their own keys.
  const maps: ShortcutMap[] = [{ s: snooze }, { 'g s': settings }];

  it('runs a single key', () => {
    expect(resolveKey(maps, null, 's').run).toBe(snooze);
  });

  it('waits for the second key of a sequence', () => {
    expect(resolveKey(maps, null, 'g')).toEqual({ prefix: 'g' });
  });

  it('runs only the sequence, not the single key another page part has for its second key', () => {
    expect(resolveKey(maps, 'g', 's').run).toBe(settings);
  });

  it('does nothing for a sequence that does not exist', () => {
    expect(resolveKey([{ s: snooze, 'g i': vi.fn() }], 'g', 's').run).toBeUndefined();
  });
});
