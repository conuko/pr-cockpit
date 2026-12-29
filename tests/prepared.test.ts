import { beforeEach, describe, expect, it } from 'vitest';
import { preparedLookup } from '../server/claude/prepared.ts';
import { db } from '../server/db.ts';
import type { Prepared } from '../shared/types.ts';
import { preparedChips } from '../web/src/lib/prepared.ts';

const at = (headSha: string) => preparedLookup()({ repo: 'acme/shop', number: 7, headSha });

describe('preparedLookup', () => {
  beforeEach(() => {
    db.exec('DELETE FROM findings; DELETE FROM claude_runs; DELETE FROM summaries;');
    db.exec(`INSERT INTO claude_runs (id, repo, number, kind, head_sha, status, started_at) VALUES ('r1', 'acme/shop', 7, 'review', 'c2', 'done', '2026-12-10')`);
    const finding = db.prepare(`INSERT INTO findings (id, run_id, repo, number, idx, severity, title, status) VALUES (?, 'r1', 'acme/shop', 7, 1, ?, 'x', ?)`);
    finding.run('a', 'P1', 'open');
    finding.run('b', 'P2', 'dismissed');
    finding.run('c', 'P2', 'fixed');
    finding.run('d', 'P2', 'accepted');
  });

  it('counts the findings that still stand', () => {
    expect(at('c2')?.findings).toEqual({ P0: 0, P1: 1, P2: 1, P3: 0 });
  });

  it('has nothing for a newer commit than the one that was reviewed', () => {
    expect(at('c3')).toBeNull();
  });

  it('says when Claude is at work, but not for a chat', () => {
    db.exec(`INSERT INTO claude_runs (id, repo, number, kind, status, started_at) VALUES ('r2', 'acme/shop', 7, 'chat', 'running', '2026-12-11')`);
    expect(at('c2')?.running).toBe(false);

    db.exec(`UPDATE claude_runs SET kind = 'review' WHERE id = 'r2'`);
    expect(at('c2')?.running).toBe(true);
  });
});

describe('preparedChips', () => {
  const labels = (p: Partial<Prepared>) => preparedChips({ findings: null, brief: null, running: false, ...p }).map((c) => c.label);

  it.each([
    [{ P0: 0, P1: 1, P2: 2, P3: 4 }, '1 P1 · 2 P2'],
    [{ P0: 0, P1: 0, P2: 0, P3: 4 }, 'only minor findings'],
    [{ P0: 0, P1: 0, P2: 0, P3: 0 }, 'no findings'],
  ])('sums up findings %o as "%s"', (findings, label) => {
    expect(labels({ findings })).toEqual([label]);
  });

  it('says how many comments were addressed, and leaves that out when there were none', () => {
    expect(labels({ brief: { addressed: 3, comments: 4, newConcerns: 1 } })).toEqual(['3 of 4 addressed', '1 new concern']);
    expect(labels({ brief: { addressed: 0, comments: 0, newConcerns: 0 } })).toEqual([]);
  });
});
