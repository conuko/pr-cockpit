// The built web app. Files are read on every request, so a new build shows up without a restart.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';

export function webApp(dist: string): Hono {
  const web = new Hono();
  web.use(
    '/*',
    serveStatic({
      root: dist,
      // Asset names carry a hash of their content; everything else must be asked for again.
      onFound: (path, c) => c.header('Cache-Control', path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'),
    }),
  );
  // An asset of an earlier build. The page's HTML in its place would leave a blank screen.
  web.get('/assets/*', (c) => c.text('Not found', 404));
  web.get('*', async (c) => {
    const html = await readFile(join(dist, 'index.html'), 'utf8').catch(() => null);
    if (html === null) return c.text('The web app is not built yet. Run `pnpm build`, then reload this page.', 503);
    return c.html(html, 200, { 'Cache-Control': 'no-cache' });
  });
  return web;
}
