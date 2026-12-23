import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, saveSettings } from '../server/db.ts';
import { ENV_ACCOUNT } from '../server/github/client.ts';
import { forgetRepo, getInbox, rememberAccount } from '../server/github/inbox.ts';
import { setTriage } from '../server/triage.ts';
import { makePr, ME, T, withChecks } from './fixtures/pr.ts';

/** GitHub with no open or recently closed PRs, and one merged long ago: number 7 in any repository. */
function github({ pinnedFails = false } = {}) {
  const old = withChecks(makePr({ state: 'MERGED', mergedAt: '2024-03-01T10:00:00Z', updatedAt: '2024-03-01T10:00:00Z' }), 'FAILURE');
  const none = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] };
  const answers: Record<string, () => unknown> = {
    Viewer: () => ({ viewer: { login: ME, avatarUrl: '' } }),
    ViewerTeams: () => ({ viewer: { organizations: { nodes: [] } } }),
    OpenPrs: () => ({ repository: { pullRequests: none } }),
    OpenFingerprint: () => ({ repository: { pullRequests: none } }),
    InvolvedFingerprint: () => ({ involves: none, requested: none, reviewed: none }),
    RecentClosed: () => ({ search: none }),
    PrsByNumber: () => ({ repository: { pr7: old } }),
  };
  return vi.fn(async (_url: string, init: { body: string }) => {
    const name = /query (\w+)/.exec(JSON.parse(init.body).query)![1];
    if (name === 'PrsByNumber' && pinnedFails) return Response.json({ message: 'Bad gateway' }, { status: 502 });
    return Response.json({ data: answers[name]() });
  });
}

const track = (repo: string) => db.prepare('INSERT INTO repos (full_name, added_at, account) VALUES (?, ?, ?)').run(repo, T(1), ENV_ACCOUNT);
const untrack = (repo: string) => {
  db.prepare('DELETE FROM repos WHERE full_name = ?').run(repo);
  forgetRepo(repo);
};

beforeEach(() => {
  vi.stubEnv('GITHUB_TOKEN', 'test-token');
  vi.stubGlobal('fetch', github());
  vi.spyOn(console, 'error').mockImplementation(() => {});
  track('acme/shop');
  setTriage('acme/shop', 7, { pinned: true });
});

afterEach(() => {
  untrack('acme/shop');
  setTriage('acme/shop', 7, { pinned: false });
  saveSettings({ involvedAccounts: [] });
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('pinned PRs in the inbox', () => {
  it('keeps a pinned PR that was merged long before the recent days, without asking anything of the viewer', async () => {
    const { items } = await getInbox();

    expect(items).toMatchObject([{ repo: 'acme/shop', number: 7, section: 'merged', triage: { pinned: true }, reasons: [] }]);
  });

  it('drops it once it is unpinned', async () => {
    await getInbox();
    setTriage('acme/shop', 7, { pinned: false });

    expect((await getInbox()).items).toEqual([]);
  });

  it('keeps showing it when GitHub fails on a later refresh', async () => {
    await getInbox();
    vi.stubGlobal('fetch', github({ pinnedFails: true }));

    expect((await getInbox(true)).items.map((i) => i.number)).toEqual([7]);
  });

  it('leaves it out when its repository no longer feeds the inbox', async () => {
    untrack('acme/shop');

    expect((await getInbox()).items).toEqual([]);
  });

  it('finds it through an account whose own PRs feed the inbox, with the repository not added', async () => {
    untrack('acme/shop');
    rememberAccount(['acme/shop'], ENV_ACCOUNT);
    saveSettings({ involvedAccounts: [ENV_ACCOUNT] });

    expect((await getInbox()).items).toMatchObject([{ repo: 'acme/shop', number: 7, account: ENV_ACCOUNT }]);
  });
});
