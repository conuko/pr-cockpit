// Reads the inbox with no tab open, for system notifications and automatic reviews.
import { autoReview } from './claude/auto.ts';
import { getSettings } from './db.ts';
import { getInbox } from './github/inbox.ts';
import { forgetInbox, notifyChanges } from './notify.ts';

let timer: NodeJS.Timeout | null = null;
let started = false;
let reading = false;

async function tick(): Promise<void> {
  const { nativeNotifications, autoReview: auto } = getSettings();
  if (!nativeNotifications) forgetInbox();
  if (reading || !(nativeNotifications || auto)) return;
  reading = true;
  try {
    const inbox = await getInbox();
    if (nativeNotifications) notifyChanges(inbox);
    // Not awaited: a review takes minutes, and notifications must keep coming.
    if (auto) void autoReview(inbox).catch((err) => console.error('Automatic reviews:', (err as Error).message));
  } catch {
    // GitHub unreachable or signed out: try again on the next round, keeping the last snapshot.
  } finally {
    reading = false;
  }
}

/** Re-reads the settings on every round, so switching something on or off needs no restart. */
export function startPolling(): void {
  started = true;
  const schedule = () => {
    timer = setTimeout(
      () => {
        void tick().finally(() => {
          if (started) schedule();
        });
      },
      Math.max(30, getSettings().pollSeconds) * 1000,
    );
    timer.unref();
  };
  void tick();
  schedule();
}

/** After a change in Settings: don't make it wait for the next round. */
export function pollNow(): void {
  if (started) void tick();
}

export function stopPolling(): void {
  started = false;
  if (timer) clearTimeout(timer);
  timer = null;
}
