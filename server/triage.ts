// Inbox triage: pin, mute and snooze. Local to this tool; nothing goes to GitHub.
import { db, nowIso } from './db.ts';
import { httpError } from './errors.ts';
import { NO_TRIAGE, type Triage } from '../shared/types.ts';

export interface TriageRow {
  repo: string;
  number: number;
  pinned: number;
  muted: number;
  snoozed_at: string | null;
  snooze_until: string | null;
}

export function triageRows(): Map<string, TriageRow> {
  const rows = db.prepare('SELECT * FROM pr_triage').all() as unknown as TriageRow[];
  return new Map(rows.map((r) => [`${r.repo}#${r.number}`, r]));
}

/**
 * A PR's triage as the inbox shows it. A snooze lasts until its time is up or the PR changes
 * (new commits, comments, reviews), whichever comes first. Pure, exported for tests.
 */
export function triageFor(row: TriageRow | undefined, updatedAt: string, now = Date.now()): Triage {
  if (!row) return NO_TRIAGE;
  let snoozed = false;
  let woke = false;
  if (row.snoozed_at) {
    const timeUp = row.snooze_until !== null && Date.parse(row.snooze_until) <= now;
    const changed = updatedAt > row.snoozed_at;
    snoozed = !timeUp && !changed;
    woke = !snoozed;
  }
  return { pinned: !!row.pinned, muted: !!row.muted, snoozed, snoozedAt: row.snoozed_at, snoozedUntil: row.snooze_until, woke };
}

export interface TriagePatch {
  pinned?: boolean;
  muted?: boolean;
  /** `{ until: null }` snoozes until the PR changes; `null` ends the snooze. */
  snooze?: { until: string | null } | null;
}

export function setTriage(repo: string, number: number, patch: TriagePatch): void {
  if ('pinned' in patch && typeof patch.pinned !== 'boolean') throw httpError(400, 'pinned must be true or false');
  if ('muted' in patch && typeof patch.muted !== 'boolean') throw httpError(400, 'muted must be true or false');
  const snooze = patch.snooze;
  if (snooze) {
    const until = snooze.until;
    if (until !== null && (typeof until !== 'string' || Number.isNaN(Date.parse(until)) || Date.parse(until) <= Date.now())) {
      throw httpError(400, 'snooze.until must be a time in the future, or null to snooze until the PR changes');
    }
  }
  db.prepare('INSERT OR IGNORE INTO pr_triage (repo, number) VALUES (?, ?)').run(repo, number);
  if (patch.pinned !== undefined) db.prepare('UPDATE pr_triage SET pinned = ? WHERE repo = ? AND number = ?').run(patch.pinned ? 1 : 0, repo, number);
  if (patch.muted !== undefined) db.prepare('UPDATE pr_triage SET muted = ? WHERE repo = ? AND number = ?').run(patch.muted ? 1 : 0, repo, number);
  if (snooze !== undefined) {
    db.prepare('UPDATE pr_triage SET snoozed_at = ?, snooze_until = ? WHERE repo = ? AND number = ?').run(
      snooze ? nowIso() : null,
      snooze ? (snooze.until ? new Date(snooze.until).toISOString() : null) : null,
      repo,
      number,
    );
  }
  db.prepare('DELETE FROM pr_triage WHERE repo = ? AND number = ? AND pinned = 0 AND muted = 0 AND snoozed_at IS NULL').run(repo, number);
}

/** Opening a PR whose snooze already ended clears it, so it stops showing as "back from snooze". */
export function clearEndedSnooze(repo: string, number: number, updatedAt: string | null): void {
  const row = db.prepare('SELECT * FROM pr_triage WHERE repo = ? AND number = ?').get(repo, number) as TriageRow | undefined;
  if (!row?.snoozed_at) return;
  if (triageFor(row, updatedAt ?? row.snoozed_at).woke) setTriage(repo, number, { snooze: null });
}
