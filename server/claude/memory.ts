// What earlier Claude reviews of a PR found, and what became of it: so a new review looks at what
// changed and does not raise the same things again.
import { db } from '../db.ts';
import type { Finding, ReviewResult } from '../../shared/types.ts';
import { prData } from './untrusted.ts';

export interface EarlierFinding {
  /** Short name in the prompt ("E3"); Claude answers with it. */
  ref: string;
  id: string;
  severity: string;
  title: string;
  path: string | null;
  line: number | null;
  symbol: string | null;
  status: Finding['status'];
}

export interface EarlierReview {
  /** The commit the last finished review looked at. */
  headSha: string | null;
  findings: EarlierFinding[];
}

/** Enough for any PR a person can still follow; the most severe come first. */
const MAX_LISTED = 80;

/** Null when Claude has not finished a review of this PR yet. */
export function earlierReview(repo: string, number: number): EarlierReview | null {
  const last = db
    .prepare(`SELECT head_sha FROM claude_runs WHERE repo = ? AND number = ? AND kind = 'review' AND status = 'done' ORDER BY started_at DESC LIMIT 1`)
    .get(repo, number) as { head_sha: string | null } | undefined;
  if (!last) return null;
  const rows = db
    .prepare(
      `SELECT f.id, f.severity, f.title, f.path, f.line, f.symbol, f.status
       FROM findings f JOIN claude_runs r ON r.id = f.run_id
       WHERE f.repo = ? AND f.number = ? AND r.status = 'done'
       ORDER BY f.severity, r.started_at DESC, f.idx LIMIT ?`,
    )
    .all(repo, number, MAX_LISTED) as unknown as Omit<EarlierFinding, 'ref'>[];
  return { headSha: last.head_sha, findings: rows.map((r, i) => ({ ...r, ref: `E${i + 1}` })) };
}

const STATUS_WORD: Record<Finding['status'], string> = {
  open: 'open',
  accepted: 'drafted',
  posted: 'posted on the PR',
  dismissed: 'dismissed by the reviewer',
  fixed: 'fixed since',
};

/**
 * The part of a review prompt about earlier reviews. With `since`, the review concentrates on what
 * changed after that commit; without it (same commit, a full review, or the commit is gone) it looks
 * at the whole PR again and only leaves out what is known.
 */
export function memoryPrompt(earlier: EarlierReview, since: string | null): string[] {
  const lines = ['Claude reviewed this PR before.'];
  if (since) {
    lines.push(
      `- The last review looked at commit ${since}. Read \`git diff ${since} HEAD\` first: that is what is new. After a rebase it also shows changes of the base branch; ignore those.`,
      '- Report P0 and P1 problems from anywhere in the PR, but P2 and P3 only on code that changed since that commit.',
    );
  }
  if (earlier.findings.length) {
    lines.push(
      '- Below is everything found so far, with what became of it. Do not report any of it again, also not in other words or on another line, unless new code turned it into a different problem. A dismissed finding was a decision of the reviewer: respect it. One marked `fixed since` that is back is a new finding: report it.',
      '- For each one marked `open` or `drafted`, check the code at HEAD and add an entry to `earlier` with its id: `fixed` when the problem is gone, `open` when it is still there, `unclear` when you cannot tell. Give its current line in the head version.',
      '- The verdict is about the whole PR: a problem that is still open counts like a new one of the same severity, no more. P3 alone, new or old, is `Ready`.',
      '',
      prData(
        earlier.findings.map(
          (f) => `- [${f.ref}] ${f.severity} · ${STATUS_WORD[f.status]} · ${f.path ?? 'no file'}${f.line ? `:${f.line}` : ''}${f.symbol ? ` (${f.symbol})` : ''} · ${f.title.replace(/\s+/g, ' ')}`,
        ),
      ),
    );
  }
  return lines;
}

/**
 * The prompt asks Claude not to report known findings again, but smaller models still do. One with the
 * same file and title is the same finding: take it as the word that the known one is still open.
 */
export function withoutRepeats(result: ReviewResult, earlier: EarlierReview): ReviewResult {
  const same = (title: string) => title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const known = new Map(earlier.findings.filter((f) => f.status !== 'fixed').map((f) => [`${f.path ?? ''} ${same(f.title)}`, f]));
  const answers = new Map((result.earlier ?? []).map((a) => [a.id, a]));
  const findings = result.findings.filter((f) => {
    const match = known.get(`${f.file ?? ''} ${same(f.title)}`);
    if (match) answers.set(match.ref, { id: match.ref, state: 'open', line: f.line, startLine: f.startLine ?? null });
    return !match;
  });
  return { ...result, findings, earlier: [...answers.values()] };
}

/**
 * Bring what is still undecided into the new run, because the app shows the findings of the last run.
 * Statuses are read again here: the reviewer may have dismissed or posted something meanwhile. A
 * finding Claude said nothing about comes along as it was, so nothing disappears unseen.
 */
export function carryOver(runId: string, earlier: EarlierReview, answers: ReviewResult['earlier']): void {
  const answer = new Map((answers ?? []).map((a) => [a.id, a]));
  const statusOf = db.prepare('SELECT status FROM findings WHERE id = ?');
  const place = db.prepare('SELECT line, start_line FROM findings WHERE id = ?');
  const move = db.prepare('UPDATE findings SET run_id = ?, idx = ?, status = ?, line = ?, start_line = ?, suggestion = CASE WHEN ? THEN suggestion END WHERE id = ?');
  let idx = (db.prepare('SELECT COALESCE(MAX(idx), 0) AS n FROM findings WHERE run_id = ?').get(runId) as { n: number }).n;
  for (const f of earlier.findings) {
    const status = (statusOf.get(f.id) as { status: Finding['status'] } | undefined)?.status;
    if (status !== 'open' && status !== 'accepted') continue;
    const a = answer.get(f.ref);
    // A drafted comment stays the reviewer's to send or delete, also when the problem is gone.
    const fixed = a?.state === 'fixed' && status === 'open';
    const was = place.get(f.id) as { line: number | null; start_line: number | null };
    // A finding with no line, on the PR as a whole or a file, does not gain one here.
    const moved = !fixed && !!was.line && !!a?.line && a.line > 0;
    const line = moved ? a.line! : was.line;
    const start = moved ? (a.startLine && a.startLine > 0 && a.startLine < line! ? a.startLine : null) : was.start_line;
    // A suggested change replaces exactly these lines: keep it only when Claude saw them again.
    const sameSize = moved && line! - (start ?? line!) === was.line! - (was.start_line ?? was.line!);
    move.run(runId, ++idx, fixed ? 'fixed' : status, line, start, a?.state === 'open' && sameSize ? 1 : 0, f.id);
  }
}
