// `pnpm demo`: the real app on a made-up GitHub. No account, no network, and a database of its own
// that is deleted when it stops.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { serve } from '@hono/node-server';
import { demoFetch } from './github.ts';

const PORT = Number(process.env.COCKPIT_DEMO_PORT) || 4318;
const stateDir = mkdtempSync(join(tmpdir(), 'cockpit-demo-'));

// Before the server's modules load: they read these on import.
Object.assign(process.env, {
  COCKPIT_STATE_DIR: stateDir,
  XDG_STATE_HOME: stateDir,
  GITHUB_TOKEN: 'demo',
  NODE_ENV: 'production',
  PATH: `${join(import.meta.dirname, 'bin')}${delimiter}${process.env.PATH}`,
});
delete process.env.COCKPIT_DB;
globalThis.fetch = demoFetch as typeof fetch;

const { app } = await import('../server/app.ts');
const { stopAllRuns } = await import('../server/claude/runner.ts');
const { seed } = await import('./seed.ts');
seed();

const COLORS = ['#7c3aed', '#0f766e', '#b45309', '#be185d', '#1d4ed8', '#4d7c0f'];

function avatar(login: string): Response {
  const color = COLORS[[...login].reduce((n, c) => n + c.charCodeAt(0), 0) % COLORS.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="${color}"/><text x="20" y="27" font-family="system-ui, sans-serif" font-size="20" font-weight="600" fill="#fff" text-anchor="middle">${login[0].toUpperCase()}</text></svg>`;
  return new Response(svg, { headers: { 'content-type': 'image/svg+xml' } });
}

const server = serve(
  {
    port: PORT,
    hostname: '127.0.0.1',
    fetch: (req, env) => {
      const login = /^\/demo\/avatar\/([\w-]+)\.svg$/.exec(new URL(req.url).pathname)?.[1];
      return login ? avatar(login) : app.fetch(req, env);
    },
  },
  (info) => console.log(`PR Cockpit demo on http://127.0.0.1:${info.port}`),
);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    stopAllRuns('Interrupted (demo stopped)');
    server.close();
    rmSync(stateDir, { recursive: true, force: true });
    process.exit(0);
  });
}
