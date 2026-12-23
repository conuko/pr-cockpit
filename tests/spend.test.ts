import { describe, expect, it } from 'vitest';
import { buildSpendReport, type SpendRow } from '../server/claude/spend.ts';

const NOW = new Date(2026, 11, 10, 15, 0, 0); // local time
const at = (day: number, hour = 12) => new Date(2026, 11, day, hour).toISOString();
const run = (over: Partial<SpendRow>): SpendRow => ({ repo: 'acme/shop', number: 7, kind: 'review', model: 'claude-opus-5-5', cost_usd: 1, duration_ms: 1000, started_at: at(10), ...over });

describe('buildSpendReport', () => {
  it('buckets runs by local day, filling days without runs', () => {
    const r = buildSpendReport([run({ started_at: at(10, 0), cost_usd: 0.5 }), run({ started_at: at(8), cost_usd: 2 })], 3, NOW);

    expect(r.byDay).toEqual([
      { day: '2026-12-08', costUsd: 2, runs: 1 },
      { day: '2026-12-09', costUsd: 0, runs: 0 },
      { day: '2026-12-10', costUsd: 0.5, runs: 1 },
    ]);
  });

  it('leaves out runs from before the range', () => {
    const r = buildSpendReport([run({ started_at: at(7, 23) }), run({})], 3, NOW);

    expect(r.total).toMatchObject({ runs: 1, costUsd: 1 });
  });

  it('ranks kinds and PRs by cost and counts runs without a cost', () => {
    const rows = [
      run({ kind: 'summary', cost_usd: 0.1 }),
      run({ kind: 'review', cost_usd: 3, number: 8 }),
      run({ kind: 'chat', cost_usd: null }),
    ];

    const r = buildSpendReport(rows, 7, NOW, (_, n) => (n === 8 ? 'Fix the basket' : null));

    expect(r.byKind.map((k) => k.kind)).toEqual(['review', 'summary', 'chat']);
    expect(r.topPrs[0]).toMatchObject({ number: 8, costUsd: 3, title: 'Fix the basket' });
    expect(r.unpriced).toBe(1);
  });
});
