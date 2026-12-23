import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../server/db.ts';
import { interdiff, parseGitDiff } from '../server/git/interdiff.ts';

describe('parseGitDiff', () => {
  it('reads renames, new files and binary files from git diff output', () => {
    const out = [
      'diff --git a/src/old.ts b/src/new.ts',
      'similarity index 90%',
      'rename from src/old.ts',
      'rename to src/new.ts',
      '--- a/src/old.ts',
      '+++ b/src/new.ts',
      '@@ -1,2 +1,2 @@',
      ' const a = 1;',
      '-const b = 2;',
      '+const b = 3;',
      'diff --git a/docs/a.md b/docs/a.md',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/docs/a.md',
      '@@ -0,0 +1 @@',
      '+# Docs',
      'diff --git a/logo.png b/logo.png',
      'Binary files a/logo.png and b/logo.png differ',
    ].join('\n');

    const files = parseGitDiff(out);

    expect(files.map((f) => [f.path, f.previousPath, f.status, f.additions, f.deletions])).toEqual([
      ['src/new.ts', 'src/old.ts', 'renamed', 1, 1],
      ['docs/a.md', null, 'added', 1, 0],
      ['logo.png', null, 'modified', 0, 0],
    ]);
    expect(files[0].patch?.startsWith('@@ -1,2 +1,2 @@')).toBe(true);
    expect(files[2].patch).toBeNull();
  });
});

// A real repository with a local "GitHub" remote: the author rebases after the review.
describe('interdiff after a rebase', () => {
  let root: string;
  let reviewed: string;
  let head: string;
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  const write = (dir: string, file: string, text: string) => writeFileSync(join(dir, file), text);

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'cockpit-interdiff-'));
    const remote = join(root, 'acme', 'shop.git');
    const work = join(root, 'work');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
    execFileSync('git', ['init', '-q', '-b', 'main', work]);
    git(work, 'remote', 'add', 'origin', remote);
    write(work, 'basket.ts', 'export const total = 1;\n');
    write(work, 'readme.md', 'Shop\n');
    git(work, 'add', '.');
    git(work, 'commit', '-q', '-m', 'base');
    git(work, 'push', '-q', 'origin', 'main');
    // The PR as reviewed.
    git(work, 'checkout', '-q', '-b', 'feat');
    write(work, 'basket.ts', 'export const total = 2;\n');
    git(work, 'commit', '-q', '-am', 'feat v1');
    reviewed = git(work, 'rev-parse', 'HEAD');
    git(work, 'push', '-q', 'origin', `HEAD:refs/pull/7/head`);
    // main moves on, the author rebases and changes the PR again.
    git(work, 'checkout', '-q', 'main');
    write(work, 'readme.md', 'Shop, now with hours\n');
    git(work, 'commit', '-q', '-am', 'docs');
    git(work, 'push', '-q', 'origin', 'main');
    git(work, 'checkout', '-q', '-b', 'feat2');
    write(work, 'basket.ts', 'export const total = 3;\n');
    git(work, 'commit', '-q', '-am', 'feat v2');
    head = git(work, 'rev-parse', 'HEAD');
    git(work, 'push', '-q', '-f', 'origin', `HEAD:refs/pull/7/head`);
    db.prepare('INSERT OR REPLACE INTO repos (full_name, local_path, added_at) VALUES (?, ?, ?)').run('acme/shop', work, new Date().toISOString());
  });
  afterAll(() => {
    db.prepare('DELETE FROM repos WHERE full_name = ?').run('acme/shop');
    rmSync(root, { recursive: true, force: true });
  });

  it("shows only the author's change since the review, not what the base branch gained", async () => {
    const res = await interdiff('acme/shop', 7, { reviewed, head, baseRef: 'main', prPaths: ['basket.ts'] });

    expect(res?.rebased).toBe(true);
    expect(res?.files.map((f) => f.path)).toEqual(['basket.ts']);
    expect(res?.files[0].patch).toContain('-export const total = 2;');
    expect(res?.files[0].patch).toContain('+export const total = 3;');
  });
});
