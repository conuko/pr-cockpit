// Which inbox changes deserve a notification. Shared by the browser and the server notifier.
import type { InboxResponse, PrListItem } from './types.ts';

export interface InboxChange {
  item: PrListItem;
  title: string;
  body: string;
}

const key = (i: PrListItem) => `${i.repo}#${i.number}`;

/** PRs that now need the viewer, comparing two inbox snapshots. Muted and snoozed PRs stay quiet. */
export function inboxChanges(prev: InboxResponse, next: InboxResponse): InboxChange[] {
  const before = new Map(prev.items.map((i) => [key(i), i]));
  const out: InboxChange[] = [];
  for (const item of next.items) {
    if (item.triage.muted || item.triage.snoozed) continue;
    const old = before.get(key(item));
    const label = `${item.repo.split('/')[1]}#${item.number}`;
    if (item.section === 'needs_review' && old?.section !== 'needs_review') {
      out.push({ item, title: `Review requested · ${label}`, body: `${item.author.login}: ${item.title}` });
    } else if (item.section === 'rereview' && old?.section !== 'rereview') {
      const why = item.reasons.slice(0, 3).map((r) => r.label).join(' · ');
      out.push({ item, title: `Ready for re-review · ${label}`, body: why ? `${item.title}\n${why}` : item.title });
    } else if (item.viewerIsAuthor && item.reviewDecision === 'CHANGES_REQUESTED' && old && old.reviewDecision !== 'CHANGES_REQUESTED') {
      out.push({ item, title: `Changes requested · ${label}`, body: item.title });
    } else if (item.viewerIsAuthor && item.section === 'ready_to_merge' && old && old.section !== 'ready_to_merge') {
      out.push({ item, title: `Ready to merge · ${label}`, body: item.title });
    } else if (item.triage.woke && old && !old.triage.woke) {
      out.push({ item, title: `Back from snooze · ${label}`, body: item.title });
    }
  }
  return out;
}
