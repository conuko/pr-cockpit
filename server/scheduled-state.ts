// Read-only view of the scheduled-pr-review skill's state file.
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { BotState } from '../shared/types.ts';

interface StateFile {
  project?: string;
  prs?: Record<string, { last_reviewed_sha?: string; rounds?: number; findings?: { key: string; severity: string; posted: boolean }[] }>;
}

const cache = new Map<string, { mtimeMs: number; data: StateFile | null }>();

function stateDir(): string {
  return join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'scheduled-pr-review');
}

function load(repo: string): StateFile | null {
  const file = join(stateDir(), `${encodeURIComponent(`github.com/${repo}`)}.json`);
  let mtimeMs: number;
  try {
    mtimeMs = statSync(file).mtimeMs;
  } catch {
    return null;
  }
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === mtimeMs) return hit.data;
  let data: StateFile | null = null;
  try {
    data = JSON.parse(readFileSync(file, 'utf8')) as StateFile;
    if (data.project && data.project !== `github.com/${repo}`) data = null;
  } catch {
    data = null;
  }
  cache.set(file, { mtimeMs, data });
  return data;
}

export function botStateFor(repo: string, number: number): BotState | null {
  const entry = load(repo)?.prs?.[String(number)];
  if (!entry) return null;
  return {
    rounds: entry.rounds ?? 0,
    lastReviewedSha: entry.last_reviewed_sha ?? '',
    postedFindings: (entry.findings ?? []).filter((f) => f.posted).length,
  };
}

export function botFindingsFor(repo: string, number: number): { key: string; severity: string; posted: boolean }[] {
  return load(repo)?.prs?.[String(number)]?.findings ?? [];
}
