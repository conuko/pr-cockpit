import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_TRIAGE, type InboxResponse, type PrListItem, type RunStatus } from '../shared/types.ts';

// The runs themselves reach GitHub and the Claude CLI. This stands in for them: it records each
// start and ends the run as the test says.
const claude = vi.hoisted(() => ({ started: [] as string[], outcome: (_: string) => ({}) as { status?: RunStatus; error?: string; headSha?: string } }));
vi.mock('../server/claude/summary.ts', () => ({
  startSummary: (repo: string, number: number, _: unknown, auto: { headSha: string }) => fakeRun(repo, number, 'summary', auto.headSha),
  startRereviewBrief: (repo: string, number: number, _: unknown, auto: { headSha: string }) => fakeRun(repo, number, 'rereview', auto.headSha),
}));
vi.mock('../server/claude/review.ts', () => ({
  startClaudeReview: (repo: string, number: number, _: string, __: unknown, auto: { headSha: string }) => fakeRun(repo, number, 'review', auto.headSha),
}));
vi.mock('../server/claude/runner.ts', () => ({
  claudeStatus: async () => ({ installed: true, loggedIn: true }),
  runEnded: async (run: { status: RunStatus }) => run.status,
}));
vi.mock('../server/git/checkout.ts', () => ({ resolveClone: async () => ({ path: '/clone', remote: 'origin' }) }));

const { autoReview, autoStatus, planAuto, resetAutoPause, summaryKey } = await import('../server/claude/auto.ts');
const { db, saveSettings } = await import('../server/db.ts');
type AutoRun = import('../server/claude/auto.ts').AutoRun;
type AutoState = import('../server/claude/auto.ts').AutoState;

function fakeRun(repo: string, number: number, kind: string, headSha: string) {
  claude.started.push(`${kind} #${number}`);
  const { status = 'done', error = null, headSha: found = headSha } = claude.outcome(kind);
  db.prepare(`INSERT INTO claude_runs (id, repo, number, kind, head_sha, status, started_at, started_by, cost_usd) VALUES (?, ?, ?, ?, ?, ?, ?, 'auto', 1)`).run(crypto.randomUUID(), repo, number, kind, found, status, new Date().toISOString());
  if (status === 'done' && kind !== 'review') db.prepare(`INSERT INTO summaries (repo, number, kind, head_sha, json, created_at) VALUES (?, ?, ?, ?, '{}', '')`).run(repo, number, kind, found);
  return { id: 'run', status, error };
}

const NOW = Date.parse('2026-12-10T12:00:00Z');
const minutesAgo = (n: number, from = NOW) => new Date(from - n * 60_000).toISOString();

/** Requested from the viewer by name, pushed two hours ago, green. */
function pr(over: Partial<PrListItem> = {}): PrListItem {
  return {
    repo: 'acme/shop', number: 7, title: 'Add store hours', state: 'OPEN', isDraft: false, author: { login: 'alice', avatarUrl: '', isBot: false },
    section: 'needs_review', requestedDirectly: true, headSha: 'c2', headCommittedAt: minutesAgo(180), updatedAt: minutesAgo(120), createdAt: minutesAgo(300),
    waitingSince: minutesAgo(180), ci: 'success', authorCanBeTrusted: true, myLastReview: null, triage: NO_TRIAGE, ...over,
  } as PrListItem;
}
const rereview = (over: Partial<PrListItem> = {}) =>
  pr({ section: 'rereview', requestedDirectly: false, myLastReview: { state: 'CHANGES_REQUESTED', submittedAt: minutesAgo(900), commitOid: 'c1' }, ...over });
const run = (over: Partial<AutoRun> = {}): AutoRun => ({ repo: 'acme/shop', number: 7, kind: 'review', status: 'done', head_sha: 'c2', started_at: minutesAgo(60), started_by: null, ...over });
const state = (over: Partial<AutoState> = {}): AutoState => ({ runs: [], summaries: new Set(), headSeenAt: () => null, hasClone: () => true, changedSince: () => true, ...over });
const due = (items: PrListItem[], s = state()) => planAuto(items, s, NOW).due.map((j) => `${j.kind} #${j.number}`);

describe('planAuto: which PRs', () => {
  it('prepares a PR requested from me by name with a summary and a review', () => {
    expect(due([pr()])).toEqual(['summary #7', 'review #7']);
  });

  it('prepares one I reviewed that changed since with a brief and a review', () => {
    expect(due([rereview()])).toEqual(['rereview #7', 'review #7']);
  });

  it.each<[string, Partial<PrListItem>]>([
    ['requested only through a team', { requestedDirectly: false }],
    ['a draft', { isDraft: true }],
    ['muted', { triage: { ...NO_TRIAGE, muted: true } }],
    ['snoozed', { triage: { ...NO_TRIAGE, snoozed: true } }],
    ['by a bot', { author: { login: 'renovate', avatarUrl: '', isBot: true } }],
    ['untouched for more than 30 days', { updatedAt: minutesAgo(31 * 24 * 60) }],
    ['waiting for the author', { section: 'waiting_author' }],
  ])('leaves out a PR that is %s', (_, over) => {
    expect(planAuto([pr(over)], state(), NOW)).toEqual({ due: [], waiting: [], byHand: [] });
  });

  it('has the summaries of every PR ready before the first review, longest waiting first', () => {
    const newer = pr({ number: 8, waitingSince: minutesAgo(60) });
    const older = pr({ number: 9, waitingSince: minutesAgo(600) });

    expect(due([newer, older])).toEqual(['summary #9', 'summary #8', 'review #9', 'review #8']);
  });
});

describe('planAuto: when', () => {
  const waits = (over: Partial<PrListItem>, s = state()) => planAuto([pr(over)], s, NOW).waiting.map((w) => w.reason);

  it('waits until 30 minutes after the last push', () => {
    expect(waits({ headCommittedAt: minutesAgo(12) })).toEqual(['pushed 12 min ago']);
    expect(due([pr({ headCommittedAt: minutesAgo(30) })])).toHaveLength(2);
  });

  it('goes by when the push was seen when the commit itself is older', () => {
    expect(waits({}, state({ headSeenAt: () => NOW - 5 * 60_000 }))).toEqual(['pushed 5 min ago']);
  });

  it('waits for CI, but not for longer than two hours', () => {
    expect(waits({ ci: 'pending', headCommittedAt: minutesAgo(119) })).toEqual(['CI is running']);
    expect(due([pr({ ci: 'pending', headCommittedAt: minutesAgo(120) })])).toHaveLength(2);
  });
});

describe('planAuto: what is done already', () => {
  const summarized = new Set([summaryKey('acme/shop', 7, 'summary', 'c2')]);

  it('counts a review started by hand', () => {
    expect(due([pr()], state({ runs: [run()], summaries: summarized }))).toEqual([]);
  });

  it('reviews again only when the PR got commits of its own since the last review', () => {
    const runs = [run({ head_sha: 'c1' })];

    expect(due([pr()], state({ runs, summaries: summarized, changedSince: () => true }))).toEqual(['review #7']);
    expect(due([pr()], state({ runs, summaries: summarized, changedSince: () => false }))).toEqual([]);
  });

  it('does not start what is running', () => {
    expect(due([pr()], state({ runs: [run({ status: 'running' })], summaries: summarized }))).toEqual([]);
  });
});

describe('planAuto: what needs a click', () => {
  const summarized = new Set([summaryKey('acme/shop', 7, 'summary', 'c2')]);
  const failed = run({ status: 'error', started_by: 'auto' });
  const auto = (n: number) => run({ head_sha: `old${n}`, started_by: 'auto' });

  it.each<[string, Partial<PrListItem>, Partial<AutoState>]>([
    ['the author has no write access', { authorCanBeTrusted: false }, {}],
    ['no local clone', {}, { hasClone: () => false }],
    ['failed 2 times for this commit', {}, { runs: [failed, failed] }],
    ['you cancelled it for this commit', {}, { runs: [run({ status: 'cancelled' })] }],
    ['had 5 automatic reviews already', {}, { runs: [1, 2, 3, 4, 5].map(auto) }],
  ])('holds a review back: %s', (reason, over, s) => {
    const plan = planAuto([pr(over)], state({ summaries: summarized, ...s }), NOW);

    expect(plan).toMatchObject({ due: [], byHand: [{ reason: `review: ${reason}` }] });
  });

  it('still summarizes a PR it may not review', () => {
    expect(due([pr({ authorCanBeTrusted: false })])).toEqual(['summary #7']);
  });
});

describe('autoReview', () => {
  // Settled by the real clock, which the runner reads.
  const settled = (number: number) => pr({ number, headCommittedAt: minutesAgo(180, Date.now()), updatedAt: minutesAgo(120, Date.now()) });
  const inbox = (...items: PrListItem[]) => ({ items, fetchedAt: '' }) as unknown as InboxResponse;

  beforeEach(() => {
    db.exec('DELETE FROM claude_runs; DELETE FROM summaries;');
    claude.started = [];
    claude.outcome = () => ({});
    resetAutoPause();
    saveSettings({ autoReview: true, autoDailyLimitUsd: 10 });
  });

  it('starts nothing while it is off', async () => {
    saveSettings({ autoReview: false });

    await autoReview(inbox(settled(20)));

    expect(claude.started).toEqual([]);
  });

  it('works through everything that is due, once', async () => {
    await autoReview(inbox(settled(21)));
    await autoReview(inbox(settled(21)));

    expect(claude.started).toEqual(['summary #21', 'review #21']);
  });

  it('stops when the day\'s automatic runs have reached the limit', async () => {
    saveSettings({ autoDailyLimitUsd: 1 }); // each run costs $1 here

    await autoReview(inbox(settled(22)));

    expect(claude.started).toEqual(['summary #22']);
  });

  it('does not repeat a run that found a newer commit than the inbox knew', async () => {
    claude.outcome = () => ({ headSha: 'c3' });

    await autoReview(inbox(settled(23)));

    expect(claude.started).toEqual(['summary #23', 'review #23']);
  });

  it('pauses after two failures in a row', async () => {
    claude.outcome = () => ({ status: 'error', error: 'exited with code 1' });

    for (let i = 0; i < 4; i++) await autoReview(inbox(settled(24), settled(25)));

    expect(claude.started).toHaveLength(2);
    expect((await autoStatus()).stopped?.reason).toContain('two runs in a row failed');
  });

  it('pauses at once when Claude reports a usage limit', async () => {
    claude.outcome = () => ({ status: 'error', error: 'Claude AI usage limit reached|1734000000' });

    await autoReview(inbox(settled(26)));
    await autoReview(inbox(settled(26)));

    expect(claude.started).toHaveLength(1);
  });
});
