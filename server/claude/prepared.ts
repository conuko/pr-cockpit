// What Claude has ready for the current commit of each PR, for the chips in the inbox.
import { db } from '../db.ts';
import type { Prepared, PrListItem, RereviewBrief, Severity } from '../../shared/types.ts';

/** Reads everything once; the returned function looks up one PR. Results for an older commit don't count. */
export function preparedLookup(): (item: Pick<PrListItem, 'repo' | 'number' | 'headSha'>) => Prepared | null {
  const key = (r: { repo: string; number: number }, sha: string | null) => `${r.repo}#${r.number}@${sha}`;

  const running = new Set(
    (db.prepare(`SELECT repo, number FROM claude_runs WHERE status = 'running' AND kind IN ('summary', 'rereview', 'review')`).all() as { repo: string; number: number }[]).map(
      (r) => `${r.repo}#${r.number}`,
    ),
  );

  // Oldest first, so the newest review of a commit wins.
  const reviews = db.prepare(`SELECT id, repo, number, head_sha FROM claude_runs WHERE kind = 'review' AND status = 'done' ORDER BY started_at`).all() as {
    id: string;
    repo: string;
    number: number;
    head_sha: string | null;
  }[];
  const reviewOf = new Map(reviews.map((r) => [key(r, r.head_sha), r.id]));
  const counts = new Map<string, NonNullable<Prepared['findings']>>();
  const rows = db.prepare(`SELECT run_id, severity, COUNT(*) AS n FROM findings WHERE status NOT IN ('dismissed', 'fixed') GROUP BY run_id, severity`).all() as {
    run_id: string;
    severity: Severity;
    n: number;
  }[];
  for (const r of rows) counts.set(r.run_id, { ...(counts.get(r.run_id) ?? { P0: 0, P1: 0, P2: 0, P3: 0 }), [r.severity]: r.n });

  const briefs = new Map<string, NonNullable<Prepared['brief']>>();
  for (const r of db.prepare(`SELECT repo, number, head_sha, json FROM summaries WHERE kind = 'rereview' ORDER BY created_at`).all() as { repo: string; number: number; head_sha: string; json: string }[]) {
    try {
      const b = JSON.parse(r.json) as RereviewBrief;
      briefs.set(key(r, r.head_sha), { addressed: b.comments.filter((c) => c.status === 'addressed').length, comments: b.comments.length, newConcerns: b.newConcerns.length });
    } catch {
      /* skip */
    }
  }

  return (item) => {
    const at = key(item, item.headSha);
    const review = reviewOf.get(at);
    const p: Prepared = {
      findings: review ? (counts.get(review) ?? { P0: 0, P1: 0, P2: 0, P3: 0 }) : null,
      brief: briefs.get(at) ?? null,
      running: running.has(`${item.repo}#${item.number}`),
    };
    return p.findings || p.brief || p.running ? p : null;
  };
}
