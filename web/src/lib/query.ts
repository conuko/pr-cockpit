import type { PrListItem } from '../../../shared/types';

/**
 * Inbox filter. Free text matches title, number, author, branch and labels; qualifiers narrow further:
 * author:, label:, repo:, base:, reviewer:, account:, is:draft|unread|mine|failing|requested|pinned|snoozed|muted|waiting.
 */
export function matchesQuery(item: PrListItem, q: string): boolean {
  const tokens = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  for (const t of tokens) {
    const [k, ...rest] = t.split(':');
    const v = rest.join(':');
    if (v) {
      if (k === 'author' && !item.author.login.toLowerCase().includes(v)) return false;
      if (k === 'label' && !item.labels.some((l) => l.name.toLowerCase().includes(v))) return false;
      if (k === 'repo' && !item.repo.toLowerCase().includes(v)) return false;
      if (k === 'base' && item.baseRefName.toLowerCase() !== v) return false;
      if (k === 'is') {
        if (v === 'draft' && !item.isDraft) return false;
        if (v === 'unread' && !item.unread) return false;
        if (v === 'mine' && !item.viewerIsAuthor) return false;
        if (v === 'failing' && item.ci !== 'failure') return false;
        if (v === 'requested' && !item.requestedFromMe) return false;
        if (v === 'pinned' && !item.triage.pinned) return false;
        if (v === 'snoozed' && !item.triage.snoozed) return false;
        if (v === 'muted' && !item.triage.muted) return false;
        if (v === 'waiting' && !item.waitingSince) return false;
      }
      if (k === 'account' && item.account.toLowerCase() !== v) return false;
      if (k === 'reviewer' && !item.reviewers.some((r) => r.login.toLowerCase().includes(v))) return false;
      continue;
    }
    const hay = `${item.title} #${item.number} ${item.number} ${item.author.login} ${item.headRefName} ${item.labels.map((l) => l.name).join(' ')}`.toLowerCase();
    if (!hay.includes(t)) return false;
  }
  return true;
}
