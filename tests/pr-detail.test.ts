import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPrDetail, invalidatePrDetail } from '../server/github/pr.ts';
import { makePr, ME, T } from './fixtures/pr.ts';

const lastPage = { hasNextPage: false, endCursor: '' };
const morePages = { hasNextPage: true, endCursor: 'c1' };
const thread = (id: string) => ({
  id, isResolved: false, isOutdated: false, path: 'src/basket.ts', line: 3, startLine: null, originalLine: 3, diffSide: 'RIGHT', subjectType: 'LINE',
  viewerCanResolve: true, viewerCanUnresolve: false, viewerCanReply: true,
  comments: { nodes: [{ id: `${id}_c`, databaseId: 1, state: 'SUBMITTED', body: 'Why?', bodyHTML: '<p>Why?</p>', createdAt: T(3), diffHunk: '', url: '', viewerCanUpdate: false, author: { login: 'bob' }, pullRequestReview: null }] },
});
const check = (name: string, conclusion: string) => ({
  __typename: 'CheckRun', id: name, databaseId: 1, name, status: 'COMPLETED', conclusion, startedAt: T(2), completedAt: T(2), detailsUrl: null, title: null, checkSuite: null,
});
const checks = (pageInfo: typeof lastPage, ...nodes: unknown[]) => ({ nodes: [{ commit: { oid: 'c2', statusCheckRollup: { state: 'FAILURE', contexts: { pageInfo, nodes } } } }] });

function github(found = true) {
  const detail = {
    ...makePr(), body: '', bodyHTML: '', baseRefOid: 'b1', closingIssuesReferences: { nodes: [] }, allCommits: { nodes: [] },
    files: { pageInfo: lastPage, nodes: [] },
    timeline: { pageInfo: lastPage, nodes: [] },
    detailThreads: { pageInfo: morePages, nodes: [thread('TH_first')] },
    checksCommit: checks(morePages, check('lint', 'SUCCESS')),
  };
  const answers: Record<string, unknown> = {
    Viewer: { viewer: { login: ME, avatarUrl: '' } },
    ViewerTeams: { viewer: { organizations: { nodes: [] } } },
    PrDetail: { repository: { pullRequest: found ? detail : null } },
    PrThreads: { repository: { pullRequest: { detailThreads: { pageInfo: lastPage, nodes: [thread('TH_later')] } } } },
    PrChecks: { repository: { pullRequest: { checksCommit: checks(lastPage, check('e2e', 'FAILURE')) } } },
  };
  return async (_url: string, init: { body: string }) => Response.json({ data: answers[/query (\w+)/.exec(JSON.parse(init.body).query)![1]] });
}

beforeEach(() => {
  vi.stubEnv('GITHUB_TOKEN', 'test-token');
  vi.stubGlobal('fetch', github());
});
afterEach(() => {
  invalidatePrDetail('acme/shop');
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('getPrDetail', () => {
  it('loads review threads and checks beyond the first page', async () => {
    const d = await getPrDetail('acme/shop', 7);

    expect(d.threads.map((t) => t.id)).toEqual(['TH_first', 'TH_later']);
    expect(d.checks.filter((c) => c.state === 'failure').map((c) => c.name)).toEqual(['e2e']);
  });

  it('answers 404 for a PR that does not exist', async () => {
    vi.stubGlobal('fetch', github(false));

    await expect(getPrDetail('acme/shop', 7)).rejects.toMatchObject({ status: 404 });
  });
});
