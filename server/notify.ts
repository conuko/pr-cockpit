// Notifications from the server through the operating system, so they arrive with no tab open.
import { execFile } from 'node:child_process';
import { getSettings } from './db.ts';
import { getInbox } from './github/inbox.ts';
import { inboxChanges, type InboxChange } from '../shared/notify.ts';
import type { InboxResponse } from '../shared/types.ts';

let previous: InboxResponse | null = null;
let timer: NodeJS.Timeout | null = null;
let running = false;

/** The command that shows one notification on this platform, or null where there is none. */
export function notifyCommand(platform: NodeJS.Platform, title: string, body: string): [string, string[]] | null {
  if (platform === 'darwin') {
    // Text goes in as arguments, never into the script, so quotes in a PR title can't break out.
    const script = ['on run argv', 'display notification (item 2 of argv) with title "PR Cockpit" subtitle (item 1 of argv)', 'end run'];
    return ['osascript', [...script.flatMap((l) => ['-e', l]), title, body]];
  }
  if (platform === 'linux') return ['notify-send', ['--app-name=PR Cockpit', '--', title, body]];
  return null;
}

function show(c: InboxChange): void {
  const cmd = notifyCommand(process.platform, c.title, c.body.split('\n')[0]);
  if (!cmd) return;
  execFile(cmd[0], cmd[1], { timeout: 10_000 }, (err) => {
    if (err) console.warn(`Notification failed: ${err.message}`);
  });
}

async function tick(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const next = await getInbox();
    if (previous) for (const c of inboxChanges(previous, next).slice(0, 5)) show(c);
    previous = next;
  } catch {
    // GitHub unreachable or signed out: try again on the next tick, keeping the last snapshot.
  } finally {
    running = false;
  }
}

/** Poll the inbox while native notifications are on; re-reads the settings on every round. */
export function startNotifier(): void {
  const schedule = () => {
    const s = getSettings();
    timer = setTimeout(async () => {
      if (getSettings().nativeNotifications) await tick();
      else previous = null; // turning it back on must not replay what happened meanwhile
      schedule();
    }, Math.max(30, s.pollSeconds) * 1000);
    timer.unref();
  };
  if (getSettings().nativeNotifications) void tick();
  schedule();
}

export function stopNotifier(): void {
  if (timer) clearTimeout(timer);
  timer = null;
}
