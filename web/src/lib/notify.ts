import type { InboxResponse, PrListItem } from '../../../shared/types';
import { inboxChanges } from '../../../shared/notify';
import { prUrl, navigate } from './router';

export function notificationsSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export async function requestNotifications(): Promise<NotificationPermission | 'unsupported'> {
  if (!notificationsSupported()) return 'unsupported';
  if (Notification.permission === 'default') return Notification.requestPermission();
  return Notification.permission;
}

function show(title: string, body: string, item: PrListItem) {
  const n = new Notification(title, { body, tag: `${item.repo}#${item.number}`, icon: item.author.avatarUrl || undefined });
  n.onclick = () => {
    window.focus();
    navigate(prUrl(item.repo, item.number));
    n.close();
  };
}

/** Compare two inbox snapshots and notify about PRs that now need the viewer. */
export function notifyChanges(prev: InboxResponse, next: InboxResponse): void {
  if (!notificationsSupported() || Notification.permission !== 'granted') return;
  for (const c of inboxChanges(prev, next)) show(c.title, c.body, c.item);
}
