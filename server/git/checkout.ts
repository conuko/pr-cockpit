import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { db, expandHome, getSettings } from '../db.ts';

const exec = promisify(execFile);

export async function git(cwd: string, args: string[], timeoutMs = 120_000): Promise<string> {
  const { stdout } = await exec('git', ['-C', cwd, ...args], {
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  return stdout.trim();
}

/** owner/name from any GitHub remote URL, including SSH host aliases like git@github-work:owner/name.git */
export function repoFromRemote(url: string): string | null {
  const m = /[:/]([^/:]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url.trim());
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : null;
}

async function remotesOf(dir: string): Promise<{ name: string; repo: string }[]> {
  try {
    const out = await git(dir, ['remote', '-v'], 10_000);
    const seen = new Map<string, string>();
    for (const line of out.split('\n')) {
      const [name, url] = line.split(/\s+/);
      const repo = url ? repoFromRemote(url) : null;
      if (name && repo && !seen.has(name)) seen.set(name, repo);
    }
    return [...seen].map(([name, repo]) => ({ name, repo }));
  } catch {
    return [];
  }
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.nuxt', '.output', 'vendor', '.venv', 'coverage', '.cache', '.turbo']);

async function findGitDirs(root: string, depth: number, out: string[]): Promise<void> {
  if (depth < 0) return;
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return;
  }
  if (entries.some((e) => e.name === '.git')) {
    out.push(root);
    return;
  }
  await Promise.all(
    entries
      .filter((e) => e.isDirectory() && !SKIP_DIRS.has(e.name) && !e.name.startsWith('.'))
      .map((e) => findGitDirs(join(root, e.name), depth - 1, out)),
  );
}

export async function detectLocalClone(repo: string): Promise<string | null> {
  const want = repo.toLowerCase();
  const dirs: string[] = [];
  for (const root of getSettings().projectRoots) await findGitDirs(expandHome(root), 3, dirs);
  for (const d of dirs) {
    const remotes = await remotesOf(d);
    if (remotes.some((r) => r.repo === want)) return d;
  }
  return null;
}

export async function resolveClone(repo: string): Promise<{ path: string; remote: string } | null> {
  const row = db.prepare('SELECT local_path FROM repos WHERE full_name = ?').get(repo) as { local_path: string | null } | undefined;
  let path = row?.local_path ?? null;
  if (path) {
    try {
      await stat(join(path, '.git'));
    } catch {
      path = null;
    }
  }
  if (!path) {
    path = await detectLocalClone(repo);
    if (path) db.prepare('UPDATE repos SET local_path = ? WHERE full_name = ?').run(path, repo);
  }
  if (!path) return null;
  const remote = (await remotesOf(path)).find((r) => r.repo === repo.toLowerCase());
  return remote ? { path, remote: remote.name } : null;
}

/** Fetch the PR head and base into the clone without touching its working tree. */
export async function fetchPr(clone: { path: string; remote: string }, number: number, baseRef: string): Promise<void> {
  await git(clone.path, ['fetch', '--no-tags', '--quiet', clone.remote, `+refs/pull/${number}/head:refs/remotes/${clone.remote}/pr/${number}`, `+refs/heads/${baseRef}:refs/remotes/${clone.remote}/${baseRef}`], 300_000);
}

export async function hasCommit(clonePath: string, sha: string): Promise<boolean> {
  try {
    await git(clonePath, ['cat-file', '-e', `${sha}^{commit}`], 10_000);
    return true;
  } catch {
    return false;
  }
}

export interface Worktree {
  path: string;
  parent: string;
  clone: string;
}

export async function addWorktree(clonePath: string, sha: string, number: number): Promise<Worktree> {
  const parent = await mkdtemp(join(tmpdir(), WORKTREE_PREFIX));
  const path = join(parent, `pr-${number}`);
  await git(clonePath, ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--detach', path, sha], 300_000);
  return { path, parent, clone: clonePath };
}

export async function removeWorktree(wt: Worktree): Promise<void> {
  try {
    await git(wt.clone, ['worktree', 'remove', '--force', wt.path], 60_000);
  } catch {
    /* fall through to rm */
  }
  await rm(wt.parent, { recursive: true, force: true });
  try {
    await git(wt.clone, ['worktree', 'prune'], 30_000);
  } catch {
    /* ignore */
  }
}

const WORKTREE_PREFIX = 'pr-cockpit-';

/**
 * Remove review worktrees left behind by an earlier server process (crash, kill, restart mid-run).
 * Call only at startup, before any review starts.
 */
export async function sweepWorktrees(root = tmpdir()): Promise<number> {
  let removed = 0;
  let entries: string[];
  try {
    // mkdtemp names: the prefix plus six random characters. Other pr-cockpit-* folders aren't ours.
    entries = (await readdir(root)).filter((n) => /^pr-cockpit-[A-Za-z0-9]{6}$/.test(n));
  } catch {
    return 0;
  }
  for (const dir of entries) {
    const parent = join(root, dir);
    let subs: string[];
    try {
      subs = await readdir(parent);
    } catch {
      continue;
    }
    // Only what addWorktree and a review create: pr-<number> worktrees and the npm folder.
    if (!subs.every((n) => /^pr-\d+$/.test(n) || n === 'npm')) continue;
    let clone: string | null = null;
    for (const sub of subs.filter((n) => n.startsWith('pr-'))) {
      // A worktree's .git file reads "gitdir: <clone>/.git/worktrees/<name>".
      const m = /^gitdir:\s*(.+?)\/\.git\/worktrees\//m.exec(await readFile(join(parent, sub, '.git'), 'utf8').catch(() => ''));
      if (m) clone = m[1];
    }
    await rm(parent, { recursive: true, force: true }).catch(() => {});
    if (clone) await git(clone, ['worktree', 'prune'], 30_000).catch(() => {});
    removed++;
  }
  return removed;
}
