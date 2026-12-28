import { serve } from '@hono/node-server';
import { pruneOldData } from './db.ts';
import { app } from './app.ts';
import { sweepWorktrees } from './git/checkout.ts';
import { reapStaleRuns, stopAllRuns } from './claude/runner.ts';
import { startPolling, stopPolling } from './poll.ts';

const PORT = Number(process.env.COCKPIT_PORT ?? 4317);
const HOST = '127.0.0.1';
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error(`COCKPIT_PORT must be a port number, not "${process.env.COCKPIT_PORT}".`);
  process.exit(1);
}

const server = serve({ fetch: app.fetch, port: PORT, hostname: HOST }, (info) => {
  console.log(`PR Cockpit${process.env.NODE_ENV === 'production' ? '' : ' API'} on http://${HOST}:${info.port}`);
  // Clean up after an earlier process only once this one owns the port.
  void (async () => {
    try {
      const killed = await reapStaleRuns();
      const swept = await sweepWorktrees();
      pruneOldData();
      if (killed || swept) console.log(`Stopped ${killed} leftover Claude run${killed === 1 ? '' : 's'}, removed ${swept} leftover worktree${swept === 1 ? '' : 's'}`);
    } catch (err) {
      console.error('Startup cleanup failed:', (err as Error).message);
    }
    // Only now: the cleanup removes every checkout it finds, and must not meet one of an automatic review.
    startPolling();
  })();
});

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code !== 'EADDRINUSE') throw err;
  console.error(
    `Port ${PORT} is already in use (\`lsof -iTCP:${PORT} -sTCP:LISTEN\` shows by what). If it is another PR Cockpit server, stop it: two of them would share one database and end each other's Claude runs. If it is another program, start with COCKPIT_PORT=<another port>.`,
  );
  process.exit(1);
});

// Stop Claude runs with the server (Ctrl-C, `node --watch` restarts), so none keeps running unseen.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    stopAllRuns('Interrupted (server stopped)');
    stopPolling();
    server.close();
    process.exit(0);
  });
}
