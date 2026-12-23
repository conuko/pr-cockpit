import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { sweepWorktrees } from '../server/git/checkout.ts';

const roots: string[] = [];
function scratchRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'sweep-test-'));
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

describe('sweepWorktrees', () => {
  it('removes a review worktree folder left by an earlier run', async () => {
    const root = scratchRoot();
    mkdirSync(join(root, 'pr-cockpit-a1B2c3', 'pr-540'), { recursive: true });
    mkdirSync(join(root, 'pr-cockpit-a1B2c3', 'npm'));

    await sweepWorktrees(root);

    expect(existsSync(join(root, 'pr-cockpit-a1B2c3'))).toBe(false);
  });

  it('keeps folders that only share the prefix or hold other files', async () => {
    const root = scratchRoot();
    mkdirSync(join(root, 'pr-cockpit-test'));
    mkdirSync(join(root, 'pr-cockpit-x9Y8z7'));
    writeFileSync(join(root, 'pr-cockpit-x9Y8z7', 'notes.txt'), 'mine');

    await sweepWorktrees(root);

    expect(existsSync(join(root, 'pr-cockpit-test'))).toBe(true);
    expect(existsSync(join(root, 'pr-cockpit-x9Y8z7', 'notes.txt'))).toBe(true);
  });
});
