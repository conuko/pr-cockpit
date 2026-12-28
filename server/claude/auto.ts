// Automatic reviews: prepares the PRs that wait for the viewer, so a summary or brief and a review
// are there when they open one. Off by default. Results stay local: nothing here posts to GitHub.
import { db, getSettings, savedChoice } from '../db.ts';
import { resolveClone } from '../git/checkout.ts';
import { commitsSince } from '../github/classify.ts';
import { getRawPr } from '../github/inbox.ts';
import type { AutoKind, AutoPr, AutoStatus, InboxResponse, PrListItem } from '../../shared/types.ts';
import { startClaudeReview } from './review.ts';
import { claudeStatus, runEnded, type LiveRun } from './runner.ts';
import { startRereviewBrief, startSummary } from './summary.ts';

const MINUTE = 60_000;
/** Authors often push again shortly after a push: wait until the PR has been quiet this long. */
const QUIET_MS = 30 * MINUTE;
/** CI that still runs after this long (stuck, or waiting for someone) no longer holds a review back. */
const CI_WAIT_MS = 120 * MINUTE;
const MAX_AGE_MS = 30 * 24 * 60 * MINUTE;
const MAX_ATTEMPTS = 2;
const MAX_REVIEWS = 5;
const PAUSE_MS = 60 * MINUTE;

export interface AutoRun {
  repo: string;
  number: number;
  kind: AutoKind;
  status: string;
  head_sha: string | null;
  started_at: string;
  started_by: string | null;
}

export interface AutoState {
  runs: AutoRun[];
  /** Stored summaries and briefs, see `summaryKey`. */
  summaries: Set<string>;
  /** When this server first saw the current head of a PR, if it saw it change. */
  headSeenAt: (item: PrListItem) => number | null;
  hasClone: (repo: string) => boolean;
  /** Whether the PR got commits of its own, or was force-pushed, since that commit was reviewed. */
  changedSince: (item: PrListItem, sha: string, at: string) => boolean;
}

export interface AutoPlan {
  due: (AutoPr & { kind: AutoKind; headSha: string })[];
  waiting: (AutoPr & { reason: string })[];
  byHand: (AutoPr & { reason: string })[];
}

export const summaryKey = (repo: string, number: number, kind: string, headSha: string, baseSha = '') => [repo, number, kind, headSha, baseSha].join(' ');

function isCandidate(it: PrListItem, now: number): boolean {
  if (it.state !== 'OPEN' || it.isDraft || it.author.isBot || it.triage.muted || it.triage.snoozed) return false;
  if (now - Date.parse(it.updatedAt) > MAX_AGE_MS) return false;
  return it.section === 'rereview' || (it.section === 'needs_review' && it.requestedDirectly);
}

/** Why a PR has to wait before anything runs on it, or null when it has settled. */
function unsettled(it: PrListItem, state: AutoState, now: number): string | null {
  // A rebase can carry an old date, and a wrong clock a future one.
  const committed = Math.min(Date.parse(it.headCommittedAt ?? it.updatedAt), now);
  const age = now - Math.max(committed, state.headSeenAt(it) ?? 0);
  if (age < QUIET_MS) {
    const min = Math.floor(age / MINUTE);
    return min < 1 ? 'pushed just now' : `pushed ${min} min ago`;
  }
  return it.ci === 'pending' && age < CI_WAIT_MS ? 'CI is running' : null;
}

/** What to run now, longest waiting first, and why the other PRs that miss something don't get it. Pure. */
export function planAuto(items: PrListItem[], state: AutoState, now: number): AutoPlan {
  const plan: AutoPlan = { due: [], waiting: [], byHand: [] };
  const since = (it: PrListItem) => it.waitingSince ?? it.createdAt;
  for (const it of items.filter((i) => isCandidate(i, now)).sort((a, b) => since(a).localeCompare(since(b)))) {
    const pr = { repo: it.repo, number: it.number, title: it.title };
    const runs = state.runs.filter((r) => r.repo === it.repo && r.number === it.number);
    const missing: AutoKind[] = [];
    if (it.section === 'needs_review') {
      if (!state.summaries.has(summaryKey(it.repo, it.number, 'summary', it.headSha))) missing.push('summary');
    } else if (it.myLastReview?.commitOid && !state.summaries.has(summaryKey(it.repo, it.number, 'rereview', it.headSha, it.myLastReview.commitOid))) {
      missing.push('rereview');
    }
    const reviews = runs.filter((r) => r.kind === 'review' && r.status === 'done');
    const last = reviews.reduce<AutoRun | null>((a, b) => (a && a.started_at > b.started_at ? a : b), null);
    const reviewed = reviews.some((r) => r.head_sha === it.headSha) || (!!last?.head_sha && !state.changedSince(it, last.head_sha, last.started_at));
    if (!reviewed) missing.push('review');

    const ready: AutoKind[] = [];
    for (const kind of missing) {
      const same = runs.filter((r) => r.kind === kind);
      if (same.some((r) => r.status === 'running')) continue;
      const here = same.filter((r) => r.head_sha === it.headSha);
      const blocked = here.some((r) => r.status === 'cancelled')
        ? 'you cancelled it for this commit'
        : here.filter((r) => r.started_by === 'auto' && r.status === 'error').length >= MAX_ATTEMPTS
          ? `failed ${MAX_ATTEMPTS} times for this commit`
          : kind !== 'review'
            ? null
            : !it.authorCanBeTrusted
              ? 'the author has no write access'
              : !state.hasClone(it.repo)
                ? 'no local clone'
                : reviews.filter((r) => r.started_by === 'auto').length >= MAX_REVIEWS
                  ? `had ${MAX_REVIEWS} automatic reviews already`
                  : null;
      if (blocked) plan.byHand.push({ ...pr, reason: `${KIND_NAME[kind]}: ${blocked}` });
      else ready.push(kind);
    }
    if (!ready.length) continue;
    const wait = unsettled(it, state, now);
    if (wait) plan.waiting.push({ ...pr, reason: wait });
    else plan.due.push(...ready.map((kind) => ({ ...pr, kind, headSha: it.headSha })));
  }
  // Summaries and briefs take seconds and cost cents: have those for every PR before the first review.
  plan.due.sort((a, b) => Number(a.kind === 'review') - Number(b.kind === 'review'));
  return plan;
}

const KIND_NAME: Record<AutoKind, string> = { summary: 'summary', rereview: 're-review brief', review: 'review' };

/** What today's automatic runs have cost so far, by the clock on the wall. */
export function autoSpentToday(now = new Date()): number {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
  return (db.prepare(`SELECT COALESCE(SUM(cost_usd), 0) AS usd FROM claude_runs WHERE started_by = 'auto' AND started_at >= ?`).get(midnight) as { usd: number }).usd;
}

const USAGE_LIMIT = /usage limit|rate.?limit|limit (?:was )?reached|hit your [\w\s-]*limit|credit balance|out of credits/i;

let inbox: InboxResponse | null = null;
const heads = new Map<string, { sha: string; at: number | null }>();
const cloneCache = new Map<string, { at: number; found: boolean }>();
let current: AutoStatus['current'] = null;
let working = false;
let failures = 0;
let pause: { until: number; reason: string } | null = null;
/**
 * What this process already ran, by the commit the inbox knew. A run reads the PR again and may find
 * a newer commit: its result is stored for that one, and must not make the plan ask for the old one again.
 */
const done = new Set<string>();
const jobKey = (j: { repo: string; number: number; kind: AutoKind; headSha: string }) => summaryKey(j.repo, j.number, j.kind, j.headSha);

async function currentPlan(items: PrListItem[]): Promise<AutoPlan> {
  const plan = planAuto(items, await gather(items), Date.now());
  return { ...plan, due: plan.due.filter((j) => !done.has(jobKey(j))) };
}

async function gather(items: PrListItem[]): Promise<AutoState> {
  const repos = new Set(items.filter((i) => isCandidate(i, Date.now())).map((i) => i.repo));
  for (const repo of repos) {
    const known = cloneCache.get(repo);
    // Looking for a clone that isn't there walks the project roots: not on every poll.
    if (known && Date.now() - known.at < 10 * MINUTE) continue;
    cloneCache.set(repo, { at: Date.now(), found: !!(await resolveClone(repo).catch(() => null)) });
  }
  const runs = db
    .prepare(`SELECT repo, number, kind, status, head_sha, started_at, started_by FROM claude_runs WHERE kind IN ('summary', 'rereview', 'review')`)
    .all() as unknown as AutoRun[];
  const summaries = db.prepare(`SELECT repo, number, kind, head_sha, base_sha FROM summaries WHERE kind IN ('summary', 'rereview')`).all() as {
    repo: string;
    number: number;
    kind: string;
    head_sha: string;
    base_sha: string;
  }[];
  return {
    runs,
    summaries: new Set(summaries.map((s) => summaryKey(s.repo, s.number, s.kind, s.head_sha, s.base_sha))),
    headSeenAt: (it) => heads.get(`${it.repo}#${it.number}`)?.at ?? null,
    hasClone: (repo) => cloneCache.get(repo)?.found ?? false,
    changedSince: (it, sha, at) => {
      const raw = getRawPr(it.repo, it.number);
      if (!raw) return false;
      const d = commitsSince(raw, sha, at);
      return d.realCommits > 0 || d.forcePushed;
    },
  };
}

function noteHeads(items: PrListItem[]): void {
  for (const it of items) {
    if (it.state !== 'OPEN') continue;
    const key = `${it.repo}#${it.number}`;
    const known = heads.get(key);
    // The first time says nothing about when it was pushed: the commit date has to do then.
    if (known?.sha !== it.headSha) heads.set(key, { sha: it.headSha, at: known ? Date.now() : null });
  }
}

function startJob(job: AutoPlan['due'][number]): LiveRun {
  const auto = { startedBy: 'auto', headSha: job.headSha } as const;
  if (job.kind === 'summary') return startSummary(job.repo, job.number, savedChoice('summary'), auto);
  if (job.kind === 'rereview') return startRereviewBrief(job.repo, job.number, savedChoice('summary'), auto);
  return startClaudeReview(job.repo, job.number, 'quick', savedChoice('review'), auto);
}

function noteFailure(error: string): void {
  failures++;
  const short = error.replace(/\s+/g, ' ').slice(0, 160);
  if (USAGE_LIMIT.test(error)) pause = { until: Date.now() + PAUSE_MS, reason: `a limit was reached (${short})` };
  else if (failures >= 2) pause = { until: Date.now() + PAUSE_MS, reason: `two runs in a row failed (${short})` };
  if (pause) failures = 0;
}

/** Take the newest inbox, and work through what is due unless that is already going on. */
export async function autoReview(next: InboxResponse): Promise<void> {
  inbox = next;
  noteHeads(next.items);
  if (working) return;
  working = true;
  try {
    while (inbox) {
      const settings = getSettings();
      if (!settings.autoReview) return;
      if (pause && pause.until > Date.now()) return;
      pause = null;
      if (autoSpentToday() >= settings.autoDailyLimitUsd) return;
      const [job] = (await currentPlan(inbox.items)).due;
      if (!job) return;
      const claude = await claudeStatus();
      if (!claude.installed || !claude.loggedIn) return;
      let run: LiveRun;
      try {
        run = startJob(job);
      } catch (err) {
        // Not started, so nothing records it: leave it to the next poll instead of trying at once.
        noteFailure((err as Error).message);
        return;
      }
      current = { repo: job.repo, number: job.number, title: job.title, kind: job.kind, runId: run.id };
      const status = await runEnded(run);
      current = null;
      if (status === 'error') {
        // The next poll tries again, so that a short outage doesn't use up every attempt.
        noteFailure(run.error ?? 'unknown error');
        return;
      }
      failures = 0;
      if (status === 'done') done.add(jobKey(job));
    }
  } finally {
    current = null;
    working = false;
  }
}

/** Turning the feature on or changing its limit starts afresh. */
export function resetAutoPause(): void {
  pause = null;
  failures = 0;
}

export async function autoStatus(): Promise<AutoStatus> {
  const settings = getSettings();
  const plan = settings.autoReview && inbox ? await currentPlan(inbox.items) : { due: [], waiting: [], byHand: [] };
  const claude = settings.autoReview ? await claudeStatus() : null;
  const paused = pause && pause.until > Date.now() ? { reason: pause.reason, until: new Date(pause.until).toISOString() } : null;
  return {
    on: settings.autoReview,
    spentTodayUsd: autoSpentToday(),
    limitUsd: settings.autoDailyLimitUsd,
    current,
    queued: plan.due.map(({ repo, number, title, kind }) => ({ repo, number, title, kind })),
    waiting: plan.waiting,
    byHand: plan.byHand,
    stopped: claude && !(claude.installed && claude.loggedIn) ? { reason: claude.message ?? 'Claude is not signed in', until: null } : paused,
    checkedAt: inbox?.fetchedAt ?? null,
  };
}
