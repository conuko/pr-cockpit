import { db, nowIso } from '../db.ts';
import { httpError } from '../errors.ts';
import type { Draft } from '../../shared/types.ts';
import { forRepo, splitRepo } from './client.ts';
import { getRawPr, refreshPr } from './inbox.ts';
import { clearEndedSnooze } from '../triage.ts';
import { getAnchors, invalidatePrDetail } from './pr.ts';
import { buildReviewPayload } from './payload.ts';
import { clearPendingForSubmit } from './pending.ts';
import { EDITABLE_COMMENT, MARK_VIEWED, REPLY_THREAD, RESOLVE_THREAD, UNMARK_VIEWED, UNRESOLVE_THREAD, UPDATE_COMMENT_BY_TYPE } from './queries.ts';

export function markSeen(repo: string, number: number, headSha: string | null): void {
  db.prepare(
    `INSERT INTO pr_seen (repo, number, seen_at, head_sha) VALUES (?, ?, ?, ?)
     ON CONFLICT(repo, number) DO UPDATE SET seen_at = excluded.seen_at, head_sha = excluded.head_sha`,
  ).run(repo, number, nowIso(), headSha);
  clearEndedSnooze(repo, number, getRawPr(repo, number)?.updatedAt ?? null);
  invalidatePrDetail(repo, number);
}

export async function setViewed(repo: string, prNodeId: string, path: string, viewed: boolean): Promise<void> {
  await forRepo(repo).graphql(viewed ? MARK_VIEWED : UNMARK_VIEWED, { id: prNodeId, path });
  invalidatePrDetail(repo);
}

export async function resolveThread(repo: string, threadId: string, resolved: boolean): Promise<void> {
  await forRepo(repo).graphql(resolved ? RESOLVE_THREAD : UNRESOLVE_THREAD, { id: threadId });
  invalidatePrDetail(repo);
}

export async function replyToThread(repo: string, threadId: string, body: string): Promise<void> {
  if (!body?.trim()) throw httpError(400, 'Reply is empty');
  await forRepo(repo).graphql(REPLY_THREAD, { id: threadId, body });
  invalidatePrDetail(repo);
}

export async function addIssueComment(repo: string, number: number, body: string): Promise<void> {
  if (!body?.trim()) throw httpError(400, 'Comment is empty');
  const { owner, name } = splitRepo(repo);
  await forRepo(repo).rest.issues.createComment({ owner, repo: name, issue_number: number, body });
  invalidatePrDetail(repo, number);
  await refreshPr(repo, number).catch(() => {});
}

export type EditableNode = { __typename: string; body?: string; viewerDidAuthor?: boolean } | null;

/** Why a submitted comment can't be changed from `previous`, the text its author started from; null when it can. */
export function editProblem(node: EditableNode, previous: string): { message: string; status: 403 | 404 | 409 } | null {
  if (!node || !UPDATE_COMMENT_BY_TYPE[node.__typename]) return { message: 'This comment is no longer on GitHub.', status: 404 };
  // Maintainers may edit anyone's comment on GitHub. From here, only your own.
  if (!node.viewerDidAuthor) return { message: 'You can only edit your own comments here.', status: 403 };
  if (node.body !== previous) return { message: 'This comment was changed on GitHub since you opened it. Copy your text, then cancel and edit again to start from the current version.', status: 409 };
  return null;
}

/** Edit one of the viewer's submitted comments: a review's text, an inline comment, a reply or a PR comment. */
export async function editComment(repo: string, number: number, id: string, input: { body: string; previous: string }): Promise<{ body: string; bodyHTML: string }> {
  const gh = forRepo(repo);
  const { node } = await gh.graphql<{ node: EditableNode }>(EDITABLE_COMMENT, { id });
  const problem = editProblem(node, input.previous);
  if (problem) {
    invalidatePrDetail(repo, number); // what the page showed is out of date
    throw httpError(problem.status, problem.message);
  }
  type Res = { result: { comment: { body: string; bodyHTML: string } } };
  const res = await gh.graphql<Res>(UPDATE_COMMENT_BY_TYPE[node!.__typename], { id, body: input.body });
  invalidatePrDetail(repo, number);
  return res.result.comment;
}

// ---------- drafts ----------

type DraftRow = {
  id: string;
  repo: string;
  number: number;
  path: string | null;
  line: number | null;
  start_line: number | null;
  side: string;
  body: string;
  source: string;
  finding_id: string | null;
  created_at: string;
  gh_comment_id: string | null;
  gh_review_id: string | null;
  sync_error: string | null;
};

export function toDraft(r: DraftRow): Draft & { ghReviewId: string | null } {
  return {
    id: r.id,
    repo: r.repo,
    number: r.number,
    path: r.path,
    line: r.line,
    startLine: r.start_line,
    side: r.side === 'LEFT' ? 'LEFT' : 'RIGHT',
    body: r.body,
    source: r.source === 'claude' ? 'claude' : 'me',
    findingId: r.finding_id,
    createdAt: r.created_at,
    ghCommentId: r.gh_comment_id,
    ghReviewId: r.gh_review_id,
    syncError: r.sync_error,
  };
}

export type StoredDraft = ReturnType<typeof toDraft>;
export type DraftInput = Omit<Draft, 'createdAt' | 'id' | 'ghCommentId' | 'syncError'> & { id?: string };

export function listDrafts(repo: string, number: number): StoredDraft[] {
  const rows = db.prepare('SELECT * FROM drafts WHERE repo = ? AND number = ? ORDER BY created_at').all(repo, number) as DraftRow[];
  return rows.map(toDraft);
}

export function getDraft(id: string): StoredDraft | null {
  const row = db.prepare('SELECT * FROM drafts WHERE id = ?').get(id) as DraftRow | undefined;
  return row ? toDraft(row) : null;
}

/** Where the draft lives in the pending review on GitHub, or why it couldn't be put there. */
export function setDraftSync(id: string, sync: { ghCommentId: string | null; ghReviewId: string | null; syncError: string | null }): void {
  db.prepare('UPDATE drafts SET gh_comment_id = ?, gh_review_id = ?, sync_error = ? WHERE id = ?').run(sync.ghCommentId, sync.ghReviewId, sync.syncError, id);
}

export function upsertDraft(d: DraftInput): StoredDraft {
  const id = d.id ?? crypto.randomUUID();
  const existing = db.prepare('SELECT created_at FROM drafts WHERE id = ?').get(id) as { created_at: string } | undefined;
  db.prepare(
    `INSERT INTO drafts (id, repo, number, path, line, start_line, side, body, source, finding_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET path = excluded.path, line = excluded.line, start_line = excluded.start_line,
       side = excluded.side, body = excluded.body`,
  ).run(
    id,
    d.repo,
    d.number,
    d.path,
    d.line,
    d.startLine,
    d.side,
    d.body,
    d.source,
    d.findingId,
    existing?.created_at ?? nowIso(),
  );
  return getDraft(id)!;
}

export function deleteDraft(id: string): void {
  const row = db.prepare('SELECT finding_id FROM drafts WHERE id = ?').get(id) as { finding_id: string | null } | undefined;
  db.prepare('DELETE FROM drafts WHERE id = ?').run(id);
  if (row?.finding_id) db.prepare(`UPDATE findings SET status = 'open' WHERE id = ?`).run(row.finding_id);
}

export function getReviewBody(repo: string, number: number): string {
  const r = db.prepare('SELECT body FROM review_bodies WHERE repo = ? AND number = ?').get(repo, number) as { body: string } | undefined;
  return r?.body ?? '';
}

export function setReviewBody(repo: string, number: number, body: string): void {
  db.prepare(
    `INSERT INTO review_bodies (repo, number, body) VALUES (?, ?, ?) ON CONFLICT(repo, number) DO UPDATE SET body = excluded.body`,
  ).run(repo, number, body);
}

export async function submitReview(
  repo: string,
  number: number,
  input: { event: 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES'; body: string; headSha: string },
): Promise<{ url: string; comments: number; movedToBody: number }> {
  const { owner, name } = splitRepo(repo);
  // Comments added on github.com come in first; the pending review then makes way for this one.
  await clearPendingForSubmit(repo, number);
  const drafts = listDrafts(repo, number);
  const anchors = await getAnchors(repo, number, input.headSha);
  const payload = buildReviewPayload(drafts, input.body, anchors, { repo, headSha: input.headSha });
  if (input.event !== 'APPROVE' && !payload.body && payload.comments.length === 0) {
    throw httpError(400, 'Nothing to submit: add a comment or a review body.');
  }
  let res;
  try {
    res = await forRepo(repo).rest.pulls.createReview({
      owner,
      repo: name,
      pull_number: number,
      commit_id: input.headSha,
      event: input.event,
      body: payload.body || undefined,
      comments: payload.comments.length ? payload.comments : undefined,
    });
  } catch (err) {
    if (/one pending review/i.test((err as Error).message)) {
      throw httpError(
        409,
        'You have a pending review on this PR on github.com, and GitHub allows only one. Turn on "Keep drafts in your pending review on GitHub" in Settings to bring it in here, or submit or discard it there.',
      );
    }
    throw err;
  }
  // Only what went out: a draft added or a body edited while submitting stays for the next review.
  const sent = drafts.map((d) => d.id);
  const posted = drafts.flatMap((d) => (d.findingId ? [d.findingId] : []));
  const marks = sent.map(() => '?').join(', ');
  if (sent.length) db.prepare(`DELETE FROM drafts WHERE id IN (${marks})`).run(...sent);
  if (posted.length) db.prepare(`UPDATE findings SET status = 'posted' WHERE id IN (${posted.map(() => '?').join(', ')})`).run(...posted);
  db.prepare('DELETE FROM review_bodies WHERE repo = ? AND number = ? AND body = ?').run(repo, number, input.body);
  invalidatePrDetail(repo, number);
  markSeen(repo, number, input.headSha);
  await refreshPr(repo, number).catch(() => {});
  return { url: res.data.html_url, comments: payload.comments.length, movedToBody: payload.movedToBody };
}
