import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { webApp } from '../server/web.ts';

let dist: string;
const build = (asset: string) => {
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(join(dist, 'assets'), { recursive: true });
  writeFileSync(join(dist, 'assets', asset), 'export {}');
  writeFileSync(join(dist, 'index.html'), `<script src="/assets/${asset}"></script>`);
};

beforeEach(() => {
  dist = mkdtempSync(join(tmpdir(), 'cockpit-web-'));
});
afterEach(() => rmSync(dist, { recursive: true, force: true }));

describe('built web app', () => {
  it('opens a deep link with the current build after a rebuild, without a restart', async () => {
    build('index-old.js');
    const web = webApp(dist);
    await web.request('/acme/shop/pull/7');

    build('index-new.js');
    const res = await web.request('/acme/shop/pull/7');

    expect(await res.text()).toContain('index-new.js');
  });

  it('answers 404 for an asset of an earlier build instead of the page', async () => {
    build('index-new.js');

    const res = await webApp(dist).request('/assets/index-old.js');

    expect(res.status).toBe(404);
  });

  it('says how to build the app when that has not happened yet', async () => {
    const res = await webApp(join(dist, 'missing')).request('/');

    expect(res.status).toBe(503);
    expect(await res.text()).toContain('pnpm build');
  });
});
