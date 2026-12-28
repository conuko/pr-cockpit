// Fills the demo's own empty database: tracked repositories, Claude runs with their results, a chat and triage.
import { db, saveSettings } from '../server/db.ts';
import { ENV_ACCOUNT } from '../server/github/client.ts';
import { storeFindings } from '../server/claude/review.ts';
import { ciKey } from '../shared/ci.ts';
import type { ReviewResult } from '../shared/types.ts';
import { CHAT, CI, DELIVERY_REVIEW, rereview, review, SUMMARY } from './answers.ts';
import { PRS, REPOS, type DemoPr } from './data.ts';
import { jobId, threadIds } from './github.ts';
import { ago, commitSha, headSha, lineOf, snapshot } from './model.ts';

const MODELS = { review: 'claude-opus-5-6', summary: 'claude-haiku-5-5', rereview: 'claude-haiku-5-5', ci: 'claude-haiku-5-5', chat: 'claude-sonnet-5-6' };
type Kind = keyof typeof MODELS;

const insertRun = db.prepare(
  `INSERT INTO claude_runs (id, repo, number, kind, mode, head_sha, status, started_at, finished_at, cost_usd, duration_ms, result_json, report_md, model, effort, started_by)
   VALUES (?, ?, ?, ?, ?, ?, 'done', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
);

function run(pr: DemoPr, kind: Kind, o: { hoursAgo: number; cost: number; seconds: number; mode?: string; result?: unknown; report?: string; auto?: boolean }): string {
  const id = crypto.randomUUID();
  const effort = kind === 'review' ? 'high' : kind === 'chat' ? 'medium' : 'low';
  insertRun.run(
    id, pr.repo, pr.number, kind, o.mode ?? null, headSha(pr), ago(o.hoursAgo), ago(o.hoursAgo - o.seconds / 3600), o.cost, o.seconds * 1000,
    o.result === undefined ? null : JSON.stringify(o.result), o.report ?? null, MODELS[kind], effort, o.auto ? 'auto' : null,
  );
  return id;
}

function summary(pr: DemoPr, kind: string, base: string, json: unknown, hoursAgo: number): void {
  db.prepare('INSERT INTO summaries (repo, number, kind, head_sha, base_sha, json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(pr.repo, pr.number, kind, headSha(pr), base, JSON.stringify(json), ago(hoursAgo));
}

/** The same numbers on every start, so screenshots can be compared. */
function dice(seed: number): () => number {
  let n = seed;
  return () => (n = (n * 16807) % 2147483647) / 2147483647;
}

export function seed(): void {
  saveSettings({
    // Drafts stay in the demo's database: it has no pending review on GitHub to keep in step.
    syncPendingReview: false,
    notifications: false,
    projectRoots: [],
    savedFilters: [
      { name: 'Failing checks', query: 'is:failing' },
      { name: 'Checkout', query: 'label:checkout' },
    ],
  });
  for (const repo of REPOS) db.prepare('INSERT INTO repos (full_name, added_at, account) VALUES (?, ?, ?)').run(repo, ago(900), ENV_ACCOUNT);

  const pr = (repo: string, number: number) => PRS.find((p) => p.repo === repo && p.number === number)!;
  const main = pr('acme/storefront', 482);

  for (const p of PRS) {
    if (p === main || !p.summary) continue;
    summary(p, 'summary', '', { oneLiner: p.summary, summary: [p.summary], risk: 'low', areas: [], reviewFocus: [] }, 3);
    run(p, 'summary', { hoursAgo: 3, cost: 0.02, seconds: 9, auto: true });
  }
  // Two that Claude reviewed on its own, before anyone opened them.
  for (const [p, r] of [
    [pr('acme/storefront', 487), DELIVERY_REVIEW],
    [pr('acme/design-tokens', 58), { verdict: 'Ready', summary: 'The new color reaches 5.2:1 on cards, and nothing else uses the token.', findings: [], reportMarkdown: '' }],
  ] as [DemoPr, ReviewResult][]) {
    const { reportMarkdown, ...short } = r;
    const id = run(p, 'review', { hoursAgo: 2.9, cost: 0.74, seconds: 96, mode: 'quick', auto: true, result: { ...short, findings: r.findings.length }, report: reportMarkdown || undefined });
    storeFindings(id, p.repo, p.number, r);
  }

  // The pull request the screenshots show.
  const files = snapshot(main, main.commits.length - 1);
  const result = review((path, text) => lineOf(files[path], text)!);
  summary(main, 'summary', '', SUMMARY, 4.2);
  run(main, 'summary', { hoursAgo: 4.2, cost: 0.04, seconds: 14, result: SUMMARY });
  const brief = rereview(threadIds(main));
  summary(main, 'rereview', commitSha(main, 1), brief, 4.1);
  run(main, 'rereview', { hoursAgo: 4.1, cost: 0.05, seconds: 18, result: brief });
  const { reportMarkdown, ...short } = result;
  const reviewId = run(main, 'review', { hoursAgo: 4, cost: 1.84, seconds: 262, mode: 'full', result: { ...short, findings: short.findings.length }, report: reportMarkdown });
  storeFindings(reviewId, main.repo, main.number, result);
  const e2e = { jobId: jobId(main, 'e2e'), name: 'e2e' };
  summary(main, 'ci', ciKey(e2e), { ...CI, checkName: 'e2e' }, 3.9);
  run(main, 'ci', { hoursAgo: 3.9, cost: 0.03, seconds: 11, mode: ciKey(e2e), result: CI });
  const chat = run(main, 'chat', { hoursAgo: 0.4, cost: 0.12, seconds: 21 });
  const message = db.prepare('INSERT INTO chat_messages (id, repo, number, role, content, created_at, run_id) VALUES (?, ?, ?, ?, ?, ?, ?)');
  message.run(crypto.randomUUID(), main.repo, main.number, 'user', 'Can a customer be charged for an item that is sold out?', ago(0.4), chat);
  message.run(crypto.randomUUID(), main.repo, main.number, 'assistant', CHAT, ago(0.39), chat);

  // A month of earlier runs for the Spend page.
  const roll = dice(4711);
  const cost: Record<Kind, [number, number]> = { review: [0.6, 1.7], summary: [0.01, 0.04], rereview: [0.02, 0.05], ci: [0.02, 0.05], chat: [0.05, 0.4] };
  for (let day = 1; day < 60; day++) {
    if (day % 7 >= 5) continue;
    for (const kind of ['summary', 'summary', 'review', 'chat', 'ci', 'rereview'] as Kind[]) {
      if (roll() < 0.4) continue;
      const [min, spread] = cost[kind];
      const older = PRS.filter((p) => p.state !== undefined && p.author !== 'dependabot');
      run(older[Math.floor(roll() * 14)], kind, { hoursAgo: day * 24 - roll() * 6, cost: min + roll() * spread, seconds: 10 + roll() * 200, mode: kind === 'review' ? 'quick' : undefined });
    }
  }

  // What was opened before, so that not every row is unread.
  const seen = db.prepare('INSERT INTO pr_seen (repo, number, seen_at, head_sha) VALUES (?, ?, ?, ?)');
  for (const p of PRS) if (![482, 489, 131].includes(p.number)) seen.run(p.repo, p.number, ago(2), headSha(p));
  db.prepare('INSERT INTO pr_triage (repo, number, pinned) VALUES (?, ?, 1)').run('acme/storefront', 471);
}
