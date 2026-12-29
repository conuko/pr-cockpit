import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Settings } from '../shared/types.ts';
import { CHOICE_KEYS, parseClaudeChoice, type ClaudeChoice, type ClaudeFeature } from '../shared/claude.ts';

export const STATE_DIR =
  process.env.COCKPIT_STATE_DIR ?? join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'pr-cockpit');

// Titles, comments and diffs of private repositories end up in here: for this user only.
mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
if (!process.env.COCKPIT_STATE_DIR) {
  try {
    chmodSync(STATE_DIR, 0o700); // folders made by an earlier version were readable by everyone
  } catch {
    // not ours to change
  }
}

export const db = new DatabaseSync(process.env.COCKPIT_DB ?? join(STATE_DIR, 'db.sqlite'));

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS repos (
  full_name TEXT PRIMARY KEY,
  local_path TEXT,
  added_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pr_seen (
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  seen_at TEXT NOT NULL,
  head_sha TEXT,
  PRIMARY KEY (repo, number)
);
CREATE TABLE IF NOT EXISTS drafts (
  id TEXT PRIMARY KEY,
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  path TEXT,
  line INTEGER,
  start_line INTEGER,
  side TEXT NOT NULL DEFAULT 'RIGHT',
  body TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'me',
  finding_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS drafts_pr ON drafts (repo, number);
CREATE TABLE IF NOT EXISTS review_bodies (
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (repo, number)
);
CREATE TABLE IF NOT EXISTS claude_runs (
  id TEXT PRIMARY KEY,
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  kind TEXT NOT NULL,
  mode TEXT,
  head_sha TEXT,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  session_id TEXT,
  cost_usd REAL,
  duration_ms INTEGER,
  error TEXT,
  result_json TEXT,
  report_md TEXT,
  events_json TEXT
);
CREATE INDEX IF NOT EXISTS runs_pr ON claude_runs (repo, number, kind);
CREATE TABLE IF NOT EXISTS findings (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES claude_runs(id) ON DELETE CASCADE,
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  idx INTEGER NOT NULL,
  severity TEXT NOT NULL,
  title TEXT NOT NULL,
  path TEXT,
  line INTEGER,
  start_line INTEGER,
  side TEXT NOT NULL DEFAULT 'RIGHT',
  symbol TEXT,
  axis TEXT,
  evidence TEXT,
  impact TEXT,
  recommendation TEXT,
  confidence TEXT,
  suggested_comment TEXT,
  status TEXT NOT NULL DEFAULT 'open'
);
CREATE INDEX IF NOT EXISTS findings_run ON findings (run_id);
CREATE TABLE IF NOT EXISTS summaries (
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  kind TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  base_sha TEXT NOT NULL DEFAULT '',
  json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (repo, number, kind, head_sha, base_sha)
);
CREATE TABLE IF NOT EXISTS chat_sessions (
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  session_id TEXT NOT NULL,
  cwd TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (repo, number)
);
CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL,
  run_id TEXT
);
CREATE INDEX IF NOT EXISTS chat_pr ON chat_messages (repo, number, created_at);
CREATE TABLE IF NOT EXISTS repo_accounts (
  full_name TEXT PRIMARY KEY,
  account TEXT NOT NULL
);
`);

// v3: runs record the model and effort they used.
const runCols = db.prepare('PRAGMA table_info(claude_runs)').all() as { name: string }[];
if (!runCols.some((c) => c.name === 'model')) db.exec('ALTER TABLE claude_runs ADD COLUMN model TEXT; ALTER TABLE claude_runs ADD COLUMN effort TEXT;');
// v4: the CLI's process id, so a restarted server can stop runs it lost track of.
if (!runCols.some((c) => c.name === 'pid')) db.exec('ALTER TABLE claude_runs ADD COLUMN pid INTEGER');

// v5: drafts mirror the viewer's pending review on GitHub.
const draftCols = db.prepare('PRAGMA table_info(drafts)').all() as { name: string }[];
if (!draftCols.some((c) => c.name === 'gh_comment_id')) {
  db.exec('ALTER TABLE drafts ADD COLUMN gh_comment_id TEXT; ALTER TABLE drafts ADD COLUMN gh_review_id TEXT; ALTER TABLE drafts ADD COLUMN sync_error TEXT;');
}
// v6: findings can carry a suggested change.
const findingCols = db.prepare('PRAGMA table_info(findings)').all() as { name: string }[];
if (!findingCols.some((c) => c.name === 'suggestion')) db.exec('ALTER TABLE findings ADD COLUMN suggestion TEXT');
// v7: inbox triage (pin, mute, snooze) per PR.
db.exec(`CREATE TABLE IF NOT EXISTS pr_triage (
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  muted INTEGER NOT NULL DEFAULT 0,
  snoozed_at TEXT,
  snooze_until TEXT,
  PRIMARY KEY (repo, number)
)`);
// v8: runs the server started by itself (automatic reviews).
if (!runCols.some((c) => c.name === 'started_by')) db.exec('ALTER TABLE claude_runs ADD COLUMN started_by TEXT');

// Findings drafted into a review that was later submitted lost their draft but kept "accepted".
db.exec(`UPDATE findings SET status = 'posted' WHERE status = 'accepted' AND id NOT IN (SELECT finding_id FROM drafts WHERE finding_id IS NOT NULL)`);

// v2: each tracked repository is read with one gh account.
const repoCols = db.prepare('PRAGMA table_info(repos)').all() as { name: string }[];
if (!repoCols.some((c) => c.name === 'account')) db.exec('ALTER TABLE repos ADD COLUMN account TEXT');

/** `~` and `~/x` as typed in Settings: only a shell expands them. */
export function expandHome(path: string): string {
  return path === '~' || path.startsWith('~/') ? join(homedir(), path.slice(1)) : path;
}

const ROOT_NAMES = new Set(['projects', 'code', 'dev', 'developer', 'development', 'src', 'repos', 'git', 'github', 'workspace']);

/** Folders in the home folder that usually hold checkouts, or ~/Projects when there is none. */
export function defaultProjectRoots(home = homedir()): string[] {
  let names: string[] = [];
  try {
    names = readdirSync(home, { withFileTypes: true })
      .filter((e) => e.isDirectory() && ROOT_NAMES.has(e.name.toLowerCase()))
      .map((e) => e.name)
      .sort();
  } catch {
    // unreadable home folder
  }
  return (names.length ? names : ['Projects']).map((n) => join(home, n));
}

export const DEFAULT_SETTINGS: Settings = {
  pollSeconds: 90,
  treatBotAsAutomated: true,
  botMarker: '<!-- scheduled-pr-review',
  projectRoots: defaultProjectRoots(),
  claudeModelReview: '',
  claudeModelSummary: '',
  claudeModelChat: '',
  claudeEffortReview: 'high',
  claudeEffortSummary: 'low',
  claudeEffortChat: 'medium',
  notifications: true,
  recentDays: 14,
  involvedAccounts: [],
  syncPendingReview: true,
  nativeNotifications: false,
  savedFilters: [],
  autoReview: false,
  autoDailyLimitUsd: 10,
};

export function getSettings(): Settings {
  const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
  const s: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const r of rows) {
    if (r.key in DEFAULT_SETTINGS) {
      try {
        s[r.key] = JSON.parse(r.value);
      } catch {
        /* ignore corrupt value */
      }
    }
  }
  return s as unknown as Settings;
}

function checkSettings(patch: Partial<Settings>): void {
  const int = (key: 'pollSeconds' | 'recentDays' | 'autoDailyLimitUsd', min: number, max: number) => {
    if (!(key in patch)) return;
    const v = patch[key];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new Error(`${key} must be a whole number from ${min} to ${max}`);
  };
  int('pollSeconds', 30, 900);
  int('recentDays', 1, 60);
  int('autoDailyLimitUsd', 1, 100);
  for (const key of ['treatBotAsAutomated', 'notifications', 'syncPendingReview', 'nativeNotifications', 'autoReview'] as const) {
    if (key in patch && typeof patch[key] !== 'boolean') throw new Error(`${key} must be true or false`);
  }
  if ('botMarker' in patch && typeof patch.botMarker !== 'string') throw new Error('botMarker must be text');
  for (const key of ['projectRoots', 'involvedAccounts'] as const) {
    if (key in patch && !(Array.isArray(patch[key]) && patch[key]!.every((x) => typeof x === 'string' && x.trim()))) {
      throw new Error(`${key} must be a list of names`);
    }
  }
  if ('savedFilters' in patch) {
    const f = patch.savedFilters;
    const ok =
      Array.isArray(f) &&
      f.length <= 20 &&
      f.every((x) => x && typeof x.name === 'string' && x.name.trim() && x.name.length <= 40 && typeof x.query === 'string' && x.query.trim() && x.query.length <= 300);
    if (!ok) throw new Error('savedFilters must be up to 20 filters, each with a name (40 characters at most) and a query');
  }
  // Model and effort end up as `claude` flags: validate them like a run request.
  for (const keys of Object.values(CHOICE_KEYS)) {
    if (keys.model in patch || keys.effort in patch) {
      parseClaudeChoice({ model: patch[keys.model], effort: patch[keys.effort] }, { model: '', effort: '' });
    }
  }
}

export function saveSettings(patch: Partial<Settings>): Settings {
  checkSettings(patch);
  const stmt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  for (const [k, v] of Object.entries(patch)) {
    if (k in DEFAULT_SETTINGS && v !== undefined) stmt.run(k, JSON.stringify(v));
  }
  return getSettings();
}

export interface RepoRow {
  full_name: string;
  local_path: string | null;
  added_at: string;
  account: string | null;
}

/** The saved model and effort for a Claude feature. */
export function savedChoice(feature: ClaudeFeature): ClaudeChoice {
  const s = getSettings();
  const k = CHOICE_KEYS[feature];
  return { model: s[k.model], effort: s[k.effort] };
}

export function listRepos(): RepoRow[] {
  return db.prepare('SELECT * FROM repos ORDER BY added_at').all() as unknown as RepoRow[];
}

export function nowIso(): string {
  return new Date().toISOString();
}

/**
 * Keep the database from growing without bound: drop run logs and summaries older than `days`.
 * Runs, findings, drafts and chats stay; only the bulky event logs and stale summaries go.
 */
export function pruneOldData(days = 90): void {
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
  db.prepare('UPDATE claude_runs SET events_json = NULL WHERE started_at < ? AND events_json IS NOT NULL').run(cutoff);
  // Keep the newest summary of each kind per PR, however old.
  db.prepare(
    `DELETE FROM summaries WHERE created_at < ? AND created_at < (
       SELECT MAX(s2.created_at) FROM summaries s2 WHERE s2.repo = summaries.repo AND s2.number = summaries.number AND s2.kind = summaries.kind
     )`,
  ).run(cutoff);
}
