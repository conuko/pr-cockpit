// What Claude runs cost, from the cost every run already stores.
import { db } from '../db.ts';
import type { ClaudeKind, SpendReport } from '../../shared/types.ts';

export interface SpendRow {
  repo: string;
  number: number;
  kind: string;
  model: string | null;
  cost_usd: number | null;
  duration_ms: number | null;
  started_at: string;
}

/** Local calendar day, so "today" matches the clock on the wall. */
function localDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Pure: aggregate runs into the report. `titles` names PRs the inbox knows. Exported for tests. */
export function buildSpendReport(rows: SpendRow[], days: number, now: Date, titles: (repo: string, number: number) => string | null = () => null): SpendReport {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1));
  const byDay = new Map<string, { costUsd: number; runs: number }>();
  for (let i = 0; i < days; i++) byDay.set(localDay(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i)), { costUsd: 0, runs: 0 });
  const byKind = new Map<string, { costUsd: number; runs: number }>();
  const byModel = new Map<string | null, { costUsd: number; runs: number }>();
  const byPr = new Map<string, { repo: string; number: number; costUsd: number; runs: number }>();
  const total = { costUsd: 0, runs: 0, durationMs: 0 };
  let unpriced = 0;
  const add = <K>(m: Map<K, { costUsd: number; runs: number }>, k: K, cost: number) => {
    const e = m.get(k) ?? { costUsd: 0, runs: 0 };
    e.costUsd += cost;
    e.runs++;
    m.set(k, e);
  };
  for (const r of rows) {
    const at = new Date(r.started_at);
    if (at < start) continue;
    const cost = r.cost_usd ?? 0;
    if (r.cost_usd == null) unpriced++;
    total.costUsd += cost;
    total.runs++;
    total.durationMs += r.duration_ms ?? 0;
    add(byDay, localDay(at), cost);
    add(byKind, r.kind, cost);
    add(byModel, r.model, cost);
    const key = `${r.repo}#${r.number}`;
    const pr = byPr.get(key) ?? { repo: r.repo, number: r.number, costUsd: 0, runs: 0 };
    pr.costUsd += cost;
    pr.runs++;
    byPr.set(key, pr);
  }
  const desc = (a: { costUsd: number; runs: number }, b: { costUsd: number; runs: number }) => b.costUsd - a.costUsd || b.runs - a.runs;
  return {
    days,
    since: start.toISOString(),
    total,
    byDay: [...byDay].map(([day, v]) => ({ day, ...v })),
    byKind: [...byKind].map(([kind, v]) => ({ kind: kind as ClaudeKind, ...v })).sort(desc),
    byModel: [...byModel].map(([model, v]) => ({ model, ...v })).sort(desc),
    topPrs: [...byPr.values()].sort(desc).slice(0, 10).map((p) => ({ ...p, title: titles(p.repo, p.number) })),
    unpriced,
  };
}

export function spendReport(days: number, titles?: (repo: string, number: number) => string | null): SpendReport {
  const now = new Date();
  // A day of slack covers time zones; buildSpendReport cuts at local midnight.
  const cutoff = new Date(now.getTime() - (days + 1) * 86_400_000).toISOString();
  const rows = db
    .prepare(`SELECT repo, number, kind, model, cost_usd, duration_ms, started_at FROM claude_runs WHERE started_at >= ? AND status != 'running'`)
    .all(cutoff) as unknown as SpendRow[];
  return buildSpendReport(rows, days, now, titles);
}
