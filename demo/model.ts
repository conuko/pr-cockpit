// What GitHub would know about the demo pull requests: commits, file contents, diffs and line numbers.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DemoPr } from './data.ts';

type Snapshot = Record<string, string>;

export interface FileChange {
  filename: string;
  status: 'added' | 'removed' | 'modified';
  additions: number;
  deletions: number;
  patch: string;
}

const START = Date.now();
export const ago = (hours: number): string => new Date(START - hours * 3_600_000).toISOString();

export const sha = (...parts: (string | number)[]): string => createHash('sha1').update(parts.join('/')).digest('hex');
export const baseSha = (pr: DemoPr): string => sha(pr.repo, pr.number, 'base');
export const commitSha = (pr: DemoPr, i: number): string => sha(pr.repo, pr.number, i);
export const headSha = (pr: DemoPr): string => commitSha(pr, pr.commits.length - 1);

/** The files after commit `i`; -1 is the base branch. */
export function snapshot(pr: DemoPr, i: number): Snapshot {
  const files: Snapshot = { ...pr.base };
  for (const commit of pr.commits.slice(0, i + 1)) {
    for (const [path, content] of Object.entries(commit.changes)) {
      if (content === null) delete files[path];
      else files[path] = content;
    }
  }
  return files;
}

/** Which snapshot a commit SHA stands for, or null for a commit of another pull request. */
export function snapshotIndex(pr: DemoPr, ref: string): number | null {
  if (ref === baseSha(pr)) return -1;
  const i = pr.commits.findIndex((_, n) => commitSha(pr, n) === ref);
  return i === -1 ? null : i;
}

function patchOf(before: string, after: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'cockpit-demo-diff-'));
  try {
    writeFileSync(join(dir, 'a'), before);
    writeFileSync(join(dir, 'b'), after);
    try {
      execFileSync('git', ['diff', '--no-index', '--no-color', '--no-ext-diff', '-U3', 'a', 'b'], { cwd: dir, encoding: 'utf8' });
      return '';
    } catch (err) {
      const out = String((err as { stdout?: string }).stdout ?? ''); // exit code 1: the files differ
      return out.slice(out.indexOf('@@')).trimEnd();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const diffs = new Map<string, FileChange[]>();

export function diff(pr: DemoPr, from: number, to: number): FileChange[] {
  const key = [pr.repo, pr.number, from, to].join('/');
  const hit = diffs.get(key);
  if (hit) return hit;
  const a = snapshot(pr, from);
  const b = snapshot(pr, to);
  const out: FileChange[] = [];
  for (const path of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    if (a[path] === b[path]) continue;
    const patch = patchOf(a[path] ?? '', b[path] ?? '');
    const lines = patch.split('\n');
    out.push({
      filename: path,
      status: a[path] === undefined ? 'added' : b[path] === undefined ? 'removed' : 'modified',
      additions: lines.filter((l) => l.startsWith('+')).length,
      deletions: lines.filter((l) => l.startsWith('-')).length,
      patch,
    });
  }
  diffs.set(key, out);
  return out;
}

export const fullDiff = (pr: DemoPr): FileChange[] => diff(pr, -1, pr.commits.length - 1);

/** The 1-based line that holds `text`, or null when it is not in the file. */
export function lineOf(content: string | undefined, text: string): number | null {
  const i = content?.split('\n').findIndex((l) => l.includes(text)) ?? -1;
  return i === -1 ? null : i + 1;
}

/** The end of the hunk that leads to a line, as GitHub quotes it above a comment. */
export function hunkTo(patch: string | undefined, line: number | null): string {
  let current = 0;
  const seen: string[] = [];
  for (const l of patch?.split('\n') ?? []) {
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(l);
    if (m) {
      current = Number(m[1]) - 1;
      seen.length = 0;
    } else if (!l.startsWith('-')) current++;
    seen.push(l);
    if (!m && current === line && !l.startsWith('-')) break;
  }
  return seen.join('\n');
}

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Just enough markdown for the demo's own texts. */
export function html(markdown: string): string {
  if (!markdown) return '';
  const inline = (s: string) => escape(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  return markdown
    .split(/\n{2,}/)
    .map((block) => {
      const heading = /^(#{1,6}) (.+)$/.exec(block);
      if (heading) return `<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`;
      const lines = block.split('\n');
      if (!lines.every((l) => l.startsWith('- '))) return `<p>${lines.map(inline).join('<br>')}</p>`;
      const items = lines.map((l) => {
        const task = /^- \[([ x])\] (.+)$/.exec(l);
        if (!task) return `<li>${inline(l.slice(2))}</li>`;
        return `<li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" disabled${task[1] === 'x' ? ' checked' : ''}> ${inline(task[2])}</li>`;
      });
      return `<ul${lines[0].startsWith('- [') ? ' class="contains-task-list"' : ''}>${items.join('')}</ul>`;
    })
    .join('\n');
}
