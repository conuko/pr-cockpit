import { describe, expect, it } from 'vitest';
import { app } from '../server/app.ts';
import { triageRows } from '../server/triage.ts';

const LOCAL = { host: '127.0.0.1:4317' };
const call = (path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) =>
  app.request(`http://127.0.0.1:4317${path}`, {
    method: init.method ?? 'GET',
    headers: { ...LOCAL, 'content-type': 'application/json', ...(init.method && init.method !== 'GET' ? { 'x-cockpit': '1' } : {}), ...init.headers },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });

describe('local-only guard', () => {
  it('refuses a request for another host name (DNS rebinding)', async () => {
    const res = await call('/api/health', { headers: { host: 'evil.example:4317' } });

    expect(res.status).toBe(403);
  });

  it('refuses a cross-site page', async () => {
    const res = await call('/api/health', { headers: { origin: 'https://evil.example' } });

    expect(res.status).toBe(403);
  });

  it('refuses a cross-site request that sends no origin, like an image tag', async () => {
    const res = await call('/api/health', { headers: { 'sec-fetch-site': 'cross-site' } });

    expect(res.status).toBe(403);
  });

  it('refuses to be framed by another page', async () => {
    const res = await call('/api/health');

    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  });

  it('refuses a change without the X-Cockpit header, which a plain form cannot send', async () => {
    const res = await call('/api/pr/acme/shop/7/triage', { method: 'POST', body: { pinned: true }, headers: { 'x-cockpit': '' } });

    expect(res.status).toBe(403);
    expect(triageRows().has('acme/shop#7')).toBe(false);
  });
});

describe('triage route', () => {
  it('pins a PR', async () => {
    const res = await call('/api/pr/acme/shop/7/triage', { method: 'POST', body: { pinned: true } });

    expect(res.status).toBe(200);
    expect(triageRows().get('acme/shop#7')?.pinned).toBe(1);
  });

  it('answers 400 to a snooze in the past', async () => {
    const res = await call('/api/pr/acme/shop/7/triage', { method: 'POST', body: { snooze: { until: '2001-01-01T00:00:00Z' } } });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: expect.stringMatching(/future/) });
  });

  it('answers 400 to a PR number that is not one', async () => {
    const res = await call('/api/pr/acme/shop/abc/triage', { method: 'POST', body: { pinned: true } });

    expect(res.status).toBe(400);
  });
});

describe('history route', () => {
  it.each([
    ['a state other than merged or closed', 'state=open'],
    ['a repository that would add its own search terms', 'state=merged&repo=acme/shop%20is:open'],
    ['a cursor it did not hand out', 'state=merged&cursor=bm9wZQ'],
  ])('answers 400 to %s', async (_what, query) => {
    const res = await call(`/api/inbox/history?${query}`);

    expect(res.status).toBe(400);
  });
});

describe('settings route', () => {
  it('saves filters and rejects one without a query', async () => {
    const ok = await call('/api/settings', { method: 'PUT', body: { savedFilters: [{ name: 'Mine', query: 'is:mine' }] } });
    const bad = await call('/api/settings', { method: 'PUT', body: { savedFilters: [{ name: 'Empty', query: ' ' }] } });

    expect(((await ok.json()) as { savedFilters: unknown }).savedFilters).toEqual([{ name: 'Mine', query: 'is:mine' }]);
    expect(bad.status).toBe(400);
  });
});

describe('Claude routes', () => {
  it('reports spend over the asked range and refuses an open-ended one', async () => {
    const ok = await call('/api/claude/spend?days=7');
    const bad = await call('/api/claude/spend?days=100000');

    expect(((await ok.json()) as { byDay: unknown[] }).byDay).toHaveLength(7);
    expect(bad.status).toBe(400);
  });

  it('refuses to explain a check it cannot name', async () => {
    const res = await call('/api/pr/acme/shop/7/claude/ci', { method: 'POST', body: { key: 'rm -rf /' } });

    expect(res.status).toBe(400);
  });

  it('refuses an empty draft before touching GitHub', async () => {
    const res = await call('/api/pr/acme/shop/7/drafts', { method: 'POST', body: { path: 'a.ts', line: 1, side: 'RIGHT', body: '  ' } });

    expect(res.status).toBe(400);
  });
});

describe('comment edit route', () => {
  it('refuses to blank out a submitted comment', async () => {
    const res = await call('/api/pr/acme/shop/7/comments/PRR_1', { method: 'PUT', body: { body: '  \n', previous: 'Looks good.' } });

    expect(res.status).toBe(400);
  });

  it('refuses an edit that does not say which text it started from, since it could overwrite a newer one', async () => {
    const res = await call('/api/pr/acme/shop/7/comments/PRR_1', { method: 'PUT', body: { body: 'Looks great.' } });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: expect.stringMatching(/previous/) });
  });
});

describe('request checks', () => {
  it.each([
    ['a diff head that is not a commit', 'GET', '/api/pr/acme/shop/7/diff?head=main...evil&baseSha=abcdef1', undefined],
    ['an unknown diff range', 'GET', '/api/pr/acme/shop/7/diff?range=everything&head=abcdef1&baseSha=abcdef2', undefined],
    ['a file ref that is not a commit', 'GET', '/api/pr/acme/shop/7/file?path=a.ts&ref=..%2Fmain', undefined],
    ['a job id that is not a number', 'GET', '/api/pr/acme/shop/7/jobs/abc/log', undefined],
    ['a repository name with a space', 'GET', '/api/pr/acme/shop%20x/7', undefined],
    ['a comment without text', 'POST', '/api/pr/acme/shop/7/comment', {}],
    ['a reply without text', 'POST', '/api/pr/acme/shop/7/threads/T_1/reply', { body: '  ' }],
    ['a chat message without text', 'POST', '/api/pr/acme/shop/7/chat', { message: '' }],
  ])('answers 400 to %s', async (_, method, path, body) => {
    const res = await call(path, { method, body });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: expect.any(String) });
  });

  it('answers 404 as JSON to an API path that does not exist', async () => {
    const res = await call('/api/nope');

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found' });
  });

  it('answers 404 to a change of a repository that is not tracked', async () => {
    const res = await call('/api/repos/acme/unknown', { method: 'PUT', body: { localPath: null } });

    expect(res.status).toBe(404);
  });
});
