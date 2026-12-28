// The HTTP API and, in production, the web app. index.ts serves it; tests call it directly.
import { Hono, type Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { db, expandHome, getSettings, listRepos, nowIso, savedChoice, saveSettings } from './db.ts';
import { errorStatus, httpError } from './errors.ts';
import type { DraftsResponse, Settings } from '../shared/types.ts';
import { parseClaudeChoice, type ClaudeChoice, type ClaudeFeature } from '../shared/claude.ts';
import { findAccountFor, listAccounts } from './github/client.ts';
import { getInbox, forgetRepo, getRawPr } from './github/inbox.ts';
import { getHistory } from './github/history.ts';
import { pollNow } from './poll.ts';
import { setTriage, type TriagePatch } from './triage.ts';
import { autoStatus, resetAutoPause } from './claude/auto.ts';
import { listCiAnalyses, startCiAnalysis } from './claude/ci.ts';
import { spendReport } from './claude/spend.ts';
import { getAnchors, getDiff, getFileLines, getJobLogTail, getPrDetail } from './github/pr.ts';
import {
  addIssueComment,
  editComment,
  getReviewBody,
  listDrafts,
  markSeen,
  replyToThread,
  resolveThread,
  setReviewBody,
  setViewed,
  submitReview,
  upsertDraft,
  getDraft,
} from './github/actions.ts';
import { editDraft, pullPending, pushDrafts, removeDraft, syncEnabled } from './github/pending.ts';
import { withSuggestion } from '../shared/suggestion.ts';
import { detectLocalClone } from './git/checkout.ts';
import { listModels } from './claude/models.ts';
import { cancelRun, claudeStatus, getLiveRun, getRun, listRuns, runEvents } from './claude/runner.ts';
import { latestSummary, startRereviewBrief, startSummary } from './claude/summary.ts';
import { activeReview, getFinding, listFindings, setFindingStatus, startClaudeReview } from './claude/review.ts';
import { listChat, resetChat, sendChat } from './claude/chat.ts';
import { webApp } from './web.ts';

const DIST = join(import.meta.dirname, '..', 'dist', 'web');

export const app = new Hono();

// GitHub HTML is sanitized before it is shown. The policy is the second lock: no foreign scripts, no
// requests to other hosts, no framing. Images may come from any https host, as they do on GitHub.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' https: data:",
  "media-src 'self' https:",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

app.use('*', async (c, next) => {
  await next();
  c.header('Content-Security-Policy', CSP);
  c.header('X-Frame-Options', 'DENY');
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('Cross-Origin-Resource-Policy', 'same-origin');
});

// ---- Local-only guard: DNS rebinding + cross-site requests ----
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
app.use('*', async (c, next) => {
  const host = c.req.header('host') ?? '';
  if (!LOCAL_HOST.test(host)) return c.text('Forbidden host', 403);
  const origin = c.req.header('origin');
  if (origin) {
    try {
      if (!LOCAL_HOST.test(new URL(origin).host)) return c.text('Forbidden origin', 403);
    } catch {
      return c.text('Forbidden origin', 403);
    }
  }
  if (c.req.path.startsWith('/api/') && c.req.header('sec-fetch-site') === 'cross-site') return c.text('Forbidden cross-site request', 403);
  if (c.req.path.startsWith('/api/') && c.req.method !== 'GET' && c.req.header('x-cockpit') !== '1') {
    return c.text('Missing X-Cockpit header', 403);
  }
  await next();
});

app.onError((err, c) => {
  const status = errorStatus(err);
  const message = (err as Error).message || 'Internal error';
  if (status >= 500) console.error(`[api] ${c.req.method} ${c.req.path}:`, message);
  return c.json({ error: message }, status as 400);
});

const NAME = /^[\w.-]+$/;

/** owner/name from the path. Both end up in GitHub URLs and git arguments. */
function repoKey(c: Context): string {
  const { owner, name } = c.req.param() as { owner: string; name: string };
  if (!NAME.test(owner) || !NAME.test(name) || /^\.+$/.test(owner) || /^\.+$/.test(name)) throw httpError(400, 'Invalid repository name');
  return `${owner}/${name}`;
}

function positiveInt(value: string | undefined, what: string): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw httpError(400, `Invalid ${what}`);
  return n;
}

/** A full or short commit SHA from the query, or undefined when it isn't given. */
function shaQuery(c: Context, key: string): string | undefined {
  const value = c.req.query(key);
  if (!value) return undefined;
  if (!/^[0-9a-f]{7,64}$/i.test(value)) throw httpError(400, `${key} must be a commit SHA`);
  return value;
}

function prKey(c: Context): { repo: string; number: number } {
  return { repo: repoKey(c), number: positiveInt(c.req.param('number'), 'PR number') };
}

async function body<T>(c: Context): Promise<T> {
  try {
    const json: unknown = await c.req.json();
    return (json && typeof json === 'object' && !Array.isArray(json) ? json : {}) as T;
  } catch {
    return {} as T;
  }
}

/** The `body` text of a comment, reply or review: empty when it is missing or not text. */
async function bodyText(c: Context): Promise<string> {
  const { body: text } = await body<{ body?: unknown }>(c);
  return typeof text === 'string' ? text : '';
}

const api = new Hono();

api.get('/health', (c) => c.json({ ok: true, time: nowIso() }));

// ---- settings & repos ----
api.get('/settings', (c) => c.json(getSettings()));
api.put('/settings', async (c) => {
  try {
    const patch = await body<Partial<Settings>>(c);
    const before = getSettings();
    const saved = saveSettings(patch);
    if (saved.autoReview && (!before.autoReview || saved.autoDailyLimitUsd !== before.autoDailyLimitUsd)) {
      resetAutoPause();
      pollNow();
    }
    return c.json(saved);
  } catch (err) {
    return c.json({ error: (err as Error).message }, 400);
  }
});

// ---- accounts ----
api.get('/accounts', (c) => c.json(listAccounts()));

api.get('/repos', (c) => c.json(listRepos()));
api.post('/repos', async (c) => {
  const { fullName, account } = await body<{ fullName?: string; account?: string }>(c);
  const name = (fullName ?? '').trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/$/, '');
  if (!/^[\w.-]+\/[\w.-]+$/.test(name)) return c.json({ error: 'Use owner/name' }, 400);
  const known = listAccounts().map((a) => a.login);
  if (account && !known.includes(account)) return c.json({ error: `${account} is not signed in with gh` }, 400);
  const acc = account || (await findAccountFor(name));
  if (!acc) return c.json({ error: `None of your GitHub accounts (${known.join(', ')}) can read ${name}.` }, 400);
  const local = await detectLocalClone(name).catch(() => null);
  db.prepare('INSERT OR IGNORE INTO repos (full_name, local_path, added_at, account) VALUES (?, ?, ?, ?)').run(name, local, nowIso(), acc);
  return c.json(listRepos());
});
api.put('/repos/:owner/:name', async (c) => {
  const full = repoKey(c);
  if (!listRepos().some((r) => r.full_name === full)) return c.json({ error: `${full} is not tracked` }, 404);
  const patch = await body<{ localPath?: string | null; account?: string }>(c);
  if ('localPath' in patch) {
    if (patch.localPath != null && typeof patch.localPath !== 'string') return c.json({ error: 'localPath must be a folder' }, 400);
    const localPath = patch.localPath ? expandHome(patch.localPath.trim()) : null;
    if (localPath && !existsSync(join(localPath, '.git'))) return c.json({ error: `${localPath} is not a git checkout` }, 400);
    db.prepare('UPDATE repos SET local_path = ? WHERE full_name = ?').run(localPath || null, full);
  }
  if (patch.account) {
    if (!listAccounts().some((a) => a.login === patch.account)) return c.json({ error: `${patch.account} is not signed in with gh` }, 400);
    db.prepare('UPDATE repos SET account = ? WHERE full_name = ?').run(patch.account, full);
    forgetRepo(full);
  }
  return c.json(listRepos());
});
api.post('/repos/:owner/:name/detect', async (c) => {
  const full = repoKey(c);
  const path = await detectLocalClone(full);
  if (path) db.prepare('UPDATE repos SET local_path = ? WHERE full_name = ?').run(path, full);
  return c.json({ localPath: path });
});
api.delete('/repos/:owner/:name', (c) => {
  const full = repoKey(c);
  db.prepare('DELETE FROM repos WHERE full_name = ?').run(full);
  forgetRepo(full);
  return c.json(listRepos());
});

// ---- inbox ----
api.get('/inbox', async (c) => c.json(await getInbox(c.req.query('force') === '1')));
api.get('/inbox/history', async (c) => {
  const { state, repo, account, cursor } = c.req.query();
  if (state !== 'merged' && state !== 'closed') return c.json({ error: 'state must be merged or closed' }, 400);
  if (repo && !/^[\w.-]+\/[\w.-]+$/.test(repo)) return c.json({ error: 'repo must be owner/name' }, 400);
  return c.json(await getHistory(state, { repo, account, cursor }));
});

// ---- PR ----
const pr = new Hono();
pr.get('/', async (c) => {
  const { repo, number } = prKey(c);
  return c.json(await getPrDetail(repo, number));
});
pr.post('/seen', async (c) => {
  const { repo, number } = prKey(c);
  const { headSha } = await body<{ headSha?: string }>(c);
  markSeen(repo, number, headSha ?? null);
  return c.json({ ok: true });
});
pr.get('/diff', async (c) => {
  const { repo, number } = prKey(c);
  const range = c.req.query('range') ?? 'all';
  if (range !== 'all' && range !== 'since_review' && range !== 'commit') return c.json({ error: 'range must be all, since_review or commit' }, 400);
  const head = shaQuery(c, 'head');
  const baseSha = shaQuery(c, 'baseSha');
  if (!head || !baseSha) return c.json({ error: 'head and baseSha are required' }, 400);
  const commit = shaQuery(c, 'commit');
  if (range === 'commit' && !commit) return c.json({ error: 'commit is required' }, 400);
  return c.json(await getDiff(repo, number, { range, base: shaQuery(c, 'base'), head, baseSha, commit }));
});
pr.get('/anchors', async (c) => {
  const { repo, number } = prKey(c);
  const head = shaQuery(c, 'head');
  if (!head) return c.json({ error: 'head is required' }, 400);
  return c.json(await getAnchors(repo, number, head));
});
pr.get('/file', async (c) => {
  const { repo } = prKey(c);
  const path = c.req.query('path');
  const ref = shaQuery(c, 'ref');
  if (!path || !ref) return c.json({ error: 'path and ref are required' }, 400);
  return c.json({ lines: await getFileLines(repo, path, ref) });
});
pr.get('/jobs/:jobId/log', async (c) => {
  const { repo } = prKey(c);
  return c.json(await getJobLogTail(repo, positiveInt(c.req.param('jobId'), 'job id')));
});
pr.post('/triage', async (c) => {
  const { repo, number } = prKey(c);
  setTriage(repo, number, await body<TriagePatch>(c));
  return c.json({ ok: true });
});
pr.post('/viewed', async (c) => {
  const { repo } = prKey(c);
  const { nodeId, path, viewed } = await body<{ nodeId?: unknown; path?: unknown; viewed?: unknown }>(c);
  if (typeof nodeId !== 'string' || typeof path !== 'string' || typeof viewed !== 'boolean') return c.json({ error: 'nodeId, path and viewed are required' }, 400);
  await setViewed(repo, nodeId, path, viewed);
  return c.json({ ok: true });
});
pr.post('/comment', async (c) => {
  const { repo, number } = prKey(c);
  const text = await bodyText(c);
  await addIssueComment(repo, number, text);
  return c.json({ ok: true });
});
pr.put('/comments/:id', async (c) => {
  const { repo, number } = prKey(c);
  const { body: text, previous } = await body<{ body?: unknown; previous?: unknown }>(c);
  if (typeof text !== 'string' || !text.trim()) return c.json({ error: 'Comment is empty' }, 400);
  if (typeof previous !== 'string') return c.json({ error: 'previous must be the text the edit started from' }, 400);
  return c.json(await editComment(repo, number, c.req.param('id'), { body: text, previous }));
});
pr.get('/drafts', async (c) => {
  const { repo, number } = prKey(c);
  const enabled = syncEnabled();
  let reviewId: string | null = null;
  let error: string | null = null;
  if (enabled) {
    try {
      reviewId = (await pullPending(repo, number)).review?.id ?? null;
    } catch (err) {
      error = `Couldn't read your pending review on GitHub: ${(err as Error).message}`;
    }
  }
  const res: DraftsResponse = { drafts: listDrafts(repo, number), body: getReviewBody(repo, number), pending: { enabled, reviewId, error } };
  return c.json(res);
});
pr.post('/drafts', async (c) => {
  const { repo, number } = prKey(c);
  const d = await body<{ id?: string; path: string | null; line: number | null; startLine: number | null; side: 'LEFT' | 'RIGHT'; body: string }>(c);
  if (!d.body?.trim()) return c.json({ error: 'Comment is empty' }, 400);
  if (d.side !== undefined && d.side !== 'LEFT' && d.side !== 'RIGHT') return c.json({ error: 'side must be LEFT or RIGHT' }, 400);
  const saved = upsertDraft({ id: d.id, repo, number, path: d.path ?? null, line: d.line ?? null, startLine: d.startLine ?? null, side: d.side ?? 'RIGHT', body: d.body, source: 'me', findingId: null });
  await pushDrafts(repo, number);
  return c.json(getDraft(saved.id));
});
pr.put('/drafts/:id', async (c) => {
  const { repo, number } = prKey(c);
  const id = c.req.param('id');
  const existing = listDrafts(repo, number).find((d) => d.id === id);
  if (!existing) return c.json({ error: 'Draft not found' }, 404);
  const patch = await body<{ body?: string }>(c);
  if (patch.body !== undefined && !patch.body.trim()) return c.json({ error: 'Comment is empty' }, 400);
  const saved = await editDraft(repo, number, id, patch.body ?? existing.body);
  return saved ? c.json(saved) : c.json({ error: 'Draft not found' }, 404);
});
pr.delete('/drafts/:id', async (c) => {
  const { repo, number } = prKey(c);
  const id = c.req.param('id');
  const existing = listDrafts(repo, number).find((d) => d.id === id);
  if (!existing) return c.json({ error: 'Draft not found' }, 404);
  await removeDraft(repo, number, id);
  return c.json({ ok: true });
});
pr.put('/review-body', async (c) => {
  const { repo, number } = prKey(c);
  setReviewBody(repo, number, await bodyText(c));
  return c.json({ ok: true });
});
pr.post('/submit', async (c) => {
  const { repo, number } = prKey(c);
  const input = await body<{ event: 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES'; body: string; headSha: string }>(c);
  if (!['COMMENT', 'APPROVE', 'REQUEST_CHANGES'].includes(input.event)) return c.json({ error: 'Invalid event' }, 400);
  if (!input.headSha) return c.json({ error: 'headSha required' }, 400);
  return c.json(await submitReview(repo, number, { ...input, body: typeof input.body === 'string' ? input.body : '' }));
});

// ---- Claude per PR ----
pr.get('/claude', (c) => {
  const { repo, number } = prKey(c);
  const runs = listRuns(repo, number);
  // The findings of the last finished review stay until the next one is done.
  const lastReview = runs.find((r) => r.kind === 'review' && r.status === 'done');
  return c.json({
    runs,
    activeReview: activeReview(repo, number),
    summary: latestSummary(repo, number, 'summary'),
    rereview: latestSummary(repo, number, 'rereview'),
    findings: lastReview ? listFindings(lastReview.id) : [],
    findingsRun: lastReview ?? null,
    ci: listCiAnalyses(repo, number),
  });
});
/** The model and effort a request asks for, or the feature's saved default. */
async function choiceFrom(c: Context, feature: ClaudeFeature): Promise<{ choice: ClaudeChoice; raw: Record<string, unknown> } | Response> {
  const raw = await body<Record<string, unknown>>(c);
  try {
    return { choice: parseClaudeChoice(raw, savedChoice(feature)), raw };
  } catch (err) {
    return c.json({ error: (err as Error).message }, 400);
  }
}

pr.post('/claude/summary', async (c) => {
  const { repo, number } = prKey(c);
  const r = await choiceFrom(c, 'summary');
  if (r instanceof Response) return r;
  return c.json({ runId: startSummary(repo, number, r.choice).id });
});
pr.post('/claude/rereview', async (c) => {
  const { repo, number } = prKey(c);
  const r = await choiceFrom(c, 'summary');
  if (r instanceof Response) return r;
  return c.json({ runId: startRereviewBrief(repo, number, r.choice).id });
});
pr.post('/claude/ci', async (c) => {
  const { repo, number } = prKey(c);
  const r = await choiceFrom(c, 'summary');
  if (r instanceof Response) return r;
  const key = r.raw.key;
  if (typeof key !== 'string' || !/^(job:\d+|check:.+)$/.test(key)) return c.json({ error: 'key must name a check, like job:123' }, 400);
  const running = listRuns(repo, number, 'ci').find((run) => run.status === 'running' && run.mode === key);
  if (running) return c.json({ runId: running.id });
  return c.json({ runId: startCiAnalysis(repo, number, key, r.choice).id });
});
pr.post('/claude/review', async (c) => {
  const { repo, number } = prKey(c);
  const r = await choiceFrom(c, 'review');
  if (r instanceof Response) return r;
  return c.json({ runId: startClaudeReview(repo, number, r.raw.mode === 'full' ? 'full' : 'quick', r.choice).id });
});
pr.get('/chat', (c) => {
  const { repo, number } = prKey(c);
  return c.json(listChat(repo, number));
});
pr.post('/chat', async (c) => {
  const { repo, number } = prKey(c);
  const r = await choiceFrom(c, 'chat');
  if (r instanceof Response) return r;
  const { message, context } = r.raw as { message: string; context?: string };
  if (typeof message !== 'string' || (context !== undefined && typeof context !== 'string')) return c.json({ error: 'message must be text' }, 400);
  return c.json({ runId: sendChat(repo, number, message, r.choice, context).id });
});
pr.delete('/chat', (c) => {
  const { repo, number } = prKey(c);
  resetChat(repo, number);
  return c.json({ ok: true });
});

// ---- threads (the repository picks the account) ----
pr.post('/threads/:id/resolve', async (c) => {
  const { repo } = prKey(c);
  const { resolved } = await body<{ resolved: boolean }>(c);
  await resolveThread(repo, c.req.param('id'), resolved !== false);
  return c.json({ ok: true });
});
pr.post('/threads/:id/reply', async (c) => {
  const { repo } = prKey(c);
  const text = await bodyText(c);
  await replyToThread(repo, c.req.param('id'), text);
  return c.json({ ok: true });
});

api.route('/pr/:owner/:name/:number', pr);

// ---- findings ----
api.post('/findings/:id/accept', async (c) => {
  const f = getFinding(c.req.param('id'));
  if (!f) return c.json({ error: 'Finding not found' }, 404);
  const patch = await body<{ body?: string; path?: string | null; line?: number | null; startLine?: number | null }>(c);
  const draft = upsertDraft({
    repo: f.repo,
    number: f.number,
    path: patch.path !== undefined ? patch.path : f.path,
    line: patch.line !== undefined ? patch.line : f.line,
    startLine: patch.startLine !== undefined ? patch.startLine : f.startLine,
    side: f.side,
    body: patch.body ?? withSuggestion(f.suggestedComment || f.title, f.side === 'RIGHT' ? f.suggestion : null),
    source: 'claude',
    findingId: f.id,
  });
  setFindingStatus(f.id, 'accepted');
  await pushDrafts(f.repo, f.number);
  return c.json(getDraft(draft.id));
});
api.post('/findings/:id/status', async (c) => {
  const id = c.req.param('id');
  if (!getFinding(id)) return c.json({ error: 'Finding not found' }, 404);
  const { status } = await body<{ status: 'open' | 'dismissed' }>(c);
  setFindingStatus(id, status === 'dismissed' ? 'dismissed' : 'open');
  return c.json({ ok: true });
});

// ---- Claude runs ----
api.get('/claude/auto', async (c) => c.json(await autoStatus()));
api.get('/claude/spend', (c) => {
  const days = Number(c.req.query('days') ?? 30);
  if (!Number.isInteger(days) || days < 1 || days > 366) return c.json({ error: 'days must be 1 to 366' }, 400);
  return c.json(spendReport(days, (repo, number) => getRawPr(repo, number)?.title ?? null));
});
api.get('/claude/status', async (c) => c.json(await claudeStatus(c.req.query('force') === '1')));
api.get('/claude/models', async (c) => c.json(await listModels()));
api.get('/claude/runs/:id', (c) => {
  const run = getRun(c.req.param('id'));
  return run ? c.json(run) : c.json({ error: 'Run not found' }, 404);
});
api.post('/claude/runs/:id/cancel', (c) => c.json({ ok: cancelRun(c.req.param('id')) }));
api.get('/claude/runs/:id/events', (c) => {
  const id = c.req.param('id');
  return streamSSE(c, async (stream) => {
    const send = (e: unknown) => stream.writeSSE({ event: (e as { kind: string }).kind === 'end' ? 'end' : 'event', data: JSON.stringify(e) });
    const liveRun = getLiveRun(id);
    if (!liveRun || liveRun.status !== 'running') {
      for (const e of runEvents(id)) await send(e);
      const run = getRun(id);
      await send({ kind: 'end', status: run?.status ?? 'error' });
      return;
    }
    // Subscribe before replaying, in the same tick as the copies, so nothing emitted meanwhile is lost.
    const queue: unknown[] = [];
    let wake: (() => void) | null = null;
    let closed = false;
    const listener = (e: unknown) => {
      queue.push(e);
      wake?.();
    };
    liveRun.listeners.add(listener);
    stream.onAbort(() => {
      closed = true;
      wake?.();
    });
    const backlog = [...liveRun.events];
    // The partial answer so far, so a late subscriber sees it before the next delta.
    const snapshot = liveRun.streamed || liveRun.text;
    try {
      for (const e of backlog) await send(e);
      if (snapshot) await send({ t: 0, kind: 'snapshot', text: snapshot });
      while (!closed) {
        const e = queue.shift();
        if (e === undefined) {
          await new Promise<void>((resolve) => (wake = resolve));
          wake = null;
          continue;
        }
        await send(e);
        if ((e as { kind: string }).kind === 'end') break;
      }
    } catch {
      /* client went away */
    } finally {
      liveRun.listeners.delete(listener);
    }
  });
});

app.route('/api', api);
// Without this, a mistyped API path would answer with the web app's HTML in production.
app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404));

if (process.env.NODE_ENV === 'production') app.route('/', webApp(DIST));
else app.get('*', (c) => c.text('This is the PR Cockpit API. In development, the web app runs on http://127.0.0.1:5317.', 404));
