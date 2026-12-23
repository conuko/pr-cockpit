import { describe, expect, it } from 'vitest';
import { setTriage, triageFor, triageRows, type TriageRow } from '../server/triage.ts';

const row = (over: Partial<TriageRow> = {}): TriageRow => ({ repo: 'acme/shop', number: 7, pinned: 0, muted: 0, snoozed_at: null, snooze_until: null, ...over });
const NOW = Date.parse('2026-12-10T12:00:00Z');

describe('triageFor', () => {
  it('keeps a PR snoozed while the time has not come and nothing changed', () => {
    const t = triageFor(row({ snoozed_at: '2026-12-10T09:00:00Z', snooze_until: '2026-12-11T09:00:00Z' }), '2026-12-10T08:00:00Z', NOW);

    expect(t).toMatchObject({ snoozed: true, woke: false });
  });

  it('wakes a snoozed PR when its time is up', () => {
    const t = triageFor(row({ snoozed_at: '2026-12-09T09:00:00Z', snooze_until: '2026-12-10T09:00:00Z' }), '2026-12-09T08:00:00Z', NOW);

    expect(t).toMatchObject({ snoozed: false, woke: true });
  });

  it('wakes a snoozed PR as soon as it changes, even before its time', () => {
    const t = triageFor(row({ snoozed_at: '2026-12-10T09:00:00Z', snooze_until: '2026-12-20T09:00:00Z' }), '2026-12-10T10:00:00Z', NOW);

    expect(t).toMatchObject({ snoozed: false, woke: true });
  });

  it('keeps a snooze "until it changes" for good while the PR is quiet', () => {
    const t = triageFor(row({ snoozed_at: '2026-01-01T00:00:00Z' }), '2025-12-31T00:00:00Z', NOW);

    expect(t.snoozed).toBe(true);
  });
});

describe('setTriage', () => {
  const key = 'acme/shop#99';

  it('stores a pin and forgets the PR once nothing is set any more', () => {
    setTriage('acme/shop', 99, { pinned: true });
    expect(triageRows().get(key)?.pinned).toBe(1);

    setTriage('acme/shop', 99, { pinned: false });
    expect(triageRows().has(key)).toBe(false);
  });

  it('refuses a snooze that ends in the past', () => {
    expect(() => setTriage('acme/shop', 99, { snooze: { until: '2020-01-01T00:00:00Z' } })).toThrow(/future/);
    expect(triageRows().has(key)).toBe(false);
  });
});
