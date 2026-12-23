// The PR's own changes since a review, after a force push: the commit you reviewed against the
// head, limited to files the PR touches. GitHub's compare API only diffs from the merge base, which
// after a rebase drags in everything the base branch gained, so this needs a local clone.
import type { DiffFile } from '../../shared/types.ts';
import { fetchPr, git, hasCommit, resolveClone } from './checkout.ts';

/** Parse `git diff` output into files with header-less hunks, like GitHub's file list. Pure. */
export function parseGitDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  const blocks = text.split(/^(?=diff --git )/m).filter((b) => b.startsWith('diff --git '));
  for (const block of blocks) {
    const lines = block.replace(/\n$/, '').split('\n');
    let from: string | null = null;
    let to: string | null = null;
    let status = 'modified';
    let hunkStart = lines.findIndex((l) => l.startsWith('@@'));
    if (hunkStart < 0) hunkStart = lines.length;
    for (const l of lines.slice(1, hunkStart)) {
      if (l.startsWith('new file mode')) status = 'added';
      else if (l.startsWith('deleted file mode')) status = 'removed';
      else if (l.startsWith('rename from ')) (from = l.slice(12)), (status = 'renamed');
      else if (l.startsWith('rename to ')) to = l.slice(10);
      else if (l.startsWith('--- ')) from = l === '--- /dev/null' ? from : l.slice(6);
      else if (l.startsWith('+++ ')) to = l === '+++ /dev/null' ? to : l.slice(6);
    }
    if (!from && !to) {
      // Binary or mode-only change: the paths are only in the first line.
      const m = /^diff --git a\/(.+) b\/(.+)$/.exec(lines[0]);
      if (m) (from = m[1]), (to = m[2]);
    }
    const path = to ?? from;
    if (!path) continue;
    const hunks = lines.slice(hunkStart);
    let additions = 0;
    let deletions = 0;
    for (const l of hunks) {
      if (l.startsWith('+')) additions++;
      else if (l.startsWith('-')) deletions++;
    }
    files.push({
      path,
      previousPath: status === 'renamed' ? from : null,
      status,
      additions,
      deletions,
      patch: hunks.length ? hunks.join('\n') : null,
      sha: null,
    });
  }
  return files;
}

export interface Interdiff {
  files: DiffFile[];
  /** The base moved too (a rebase), so files it changed can show its lines as well. */
  rebased: boolean;
}

/**
 * Null when there is no local clone or the reviewed commit can't be fetched any more; the caller
 * then falls back to GitHub's merge-base diff.
 */
export async function interdiff(
  repo: string,
  number: number,
  opts: { reviewed: string; head: string; baseRef: string; prPaths: string[] },
): Promise<Interdiff | null> {
  const clone = await resolveClone(repo);
  if (!clone) return null;
  try {
    await fetchPr(clone, number, opts.baseRef);
    if (!(await hasCommit(clone.path, opts.reviewed))) await git(clone.path, ['fetch', '--no-tags', '--quiet', clone.remote, opts.reviewed], 120_000);
    if (!(await hasCommit(clone.path, opts.reviewed)) || !(await hasCommit(clone.path, opts.head))) return null;
  } catch {
    return null;
  }
  const baseTip = `refs/remotes/${clone.remote}/${opts.baseRef}`;
  const oldBase = await git(clone.path, ['merge-base', opts.reviewed, baseTip]);
  const newBase = await git(clone.path, ['merge-base', opts.head, baseTip]);
  const thenPaths = (await git(clone.path, ['diff', '--name-only', '-z', oldBase, opts.reviewed])).split('\0').filter(Boolean);
  const paths = [...new Set([...opts.prPaths, ...thenPaths])];
  if (!paths.length) return { files: [], rebased: oldBase !== newBase };
  const raw = await git(clone.path, ['-c', 'core.quotePath=false', 'diff', '--no-color', '--no-ext-diff', '-M', opts.reviewed, opts.head, '--', ...paths]);
  const files = parseGitDiff(raw);
  if (oldBase !== newBase) {
    const baseChanged = new Set((await git(clone.path, ['diff', '--name-only', '-z', oldBase, newBase, '--', ...paths])).split('\0').filter(Boolean));
    for (const f of files) {
      if (baseChanged.has(f.path) || (f.previousPath && baseChanged.has(f.previousPath))) {
        f.note = 'The base branch changed this file too since your review, so some lines here come from the rebase, not from the author.';
      }
    }
  }
  return { files, rebased: oldBase !== newBase };
}
