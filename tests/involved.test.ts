import { describe, expect, it } from 'vitest';
import { planInvolved, type InvolvedNode } from '../server/github/inbox.ts';

function node(id: string, repo: string, over: Partial<InvolvedNode> = {}): InvolvedNode {
  return {
    id,
    number: Number(id.replace(/\D/g, '')) || 1,
    updatedAt: '2026-12-20T10:00:00Z',
    headRefOid: 'abc',
    mergeable: 'MERGEABLE',
    reviewDecision: null,
    state: 'OPEN',
    repository: { nameWithOwner: repo },
    headCommit: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
    ...over,
  };
}
const fingerprint = (n: InvolvedNode) => [n.updatedAt, n.headRefOid, n.mergeable ?? '', n.reviewDecision ?? '', 'SUCCESS'].join('|');

describe('planInvolved', () => {
  it('merges the searches into one set of open PRs, skipping duplicates, closed PRs and non-PR hits', () => {
    const a = node('PR_1', 'acme/site');
    const results = [a, node('PR_2', 'acme/app'), a, node('PR_3', 'acme/app', { state: 'MERGED' }), {}];

    const { open } = planInvolved(results, new Map(), new Set(), false);

    expect([...open.keys()]).toEqual(['PR_1', 'PR_2']);
  });

  it('leaves out repositories that are tracked on their own, whatever the letter case', () => {
    const { open } = planInvolved([node('PR_1', 'Acme/Shop'), node('PR_2', 'acme/app')], new Map(), new Set(['acme/shop']), false);

    expect([...open.keys()]).toEqual(['PR_2']);
  });

  it('fetches again only PRs that changed since the last poll, and reports the ones that dropped out', () => {
    const same = node('PR_1', 'acme/site');
    const moved = node('PR_2', 'acme/site');
    const known = new Map([
      ['PR_1', fingerprint(same)],
      ['PR_2', fingerprint({ ...moved, headRefOid: 'old' })],
      ['PR_9', 'gone'],
    ]);

    const { changed, gone } = planInvolved([same, moved], known, new Set(), false);

    expect(changed).toEqual(['PR_2']);
    expect(gone).toEqual(['PR_9']);
  });

  it('fetches every PR on a full refresh', () => {
    const n = node('PR_1', 'acme/site');

    expect(planInvolved([n], new Map([['PR_1', fingerprint(n)]]), new Set(), true).changed).toEqual(['PR_1']);
  });
});
