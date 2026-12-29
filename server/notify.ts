// Notifications from the server through the operating system, so they arrive with no tab open.
import { execFile } from 'node:child_process';
import { inboxChanges, type InboxChange } from '../shared/notify.ts';
import type { InboxResponse } from '../shared/types.ts';

let previous: InboxResponse | null = null;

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

/** Show what changed since the last inbox this got. The first one only sets the starting point. */
export function notifyChanges(next: InboxResponse): void {
  if (previous) for (const c of inboxChanges(previous, next).slice(0, 5)) show(c);
  previous = next;
}

/** While notifications are off: turning them back on must not replay what happened meanwhile. */
export function forgetInbox(): void {
  previous = null;
}
