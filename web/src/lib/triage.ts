import { useMutation, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import type { HistoryPage, InboxResponse, PrListItem, Triage } from '../../../shared/types';
import { api } from './api';

export interface TriagePatch {
  pinned?: boolean;
  muted?: boolean;
  snooze?: { until: string | null } | null;
}

/** Snooze choices, computed when the menu opens. */
export function snoozePresets(now = new Date()): { label: string; until: string | null }[] {
  const at9 = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 9, 0, 0, 0);
  const tomorrow = at9(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  const daysToMonday = ((8 - now.getDay()) % 7) || 7;
  const monday = at9(new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysToMonday));
  return [
    { label: 'For an hour', until: new Date(now.getTime() + 3_600_000).toISOString() },
    { label: 'Until tomorrow, 9:00', until: tomorrow.toISOString() },
    { label: 'Until Monday, 9:00', until: monday.toISOString() },
    { label: 'Until it changes', until: null },
  ];
}

/** The triage the server will report after `patch`, so the inbox can update before it answers. */
export function applyTriage(t: Triage, patch: TriagePatch, now = new Date()): Triage {
  const next = { ...t };
  if (patch.pinned !== undefined) next.pinned = patch.pinned;
  if (patch.muted !== undefined) next.muted = patch.muted;
  if (patch.snooze !== undefined) {
    next.snoozed = !!patch.snooze;
    next.snoozedAt = patch.snooze ? now.toISOString() : null;
    next.snoozedUntil = patch.snooze?.until ?? null;
    next.woke = false;
  }
  return next;
}

/** Pin, mute or snooze a PR, updating the inbox at once and rolling back if the server refuses. */
export function useTriage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ item, patch }: { item: Pick<PrListItem, 'repo' | 'number'>; patch: TriagePatch }) => api.triage(item.repo, item.number, patch),
    onMutate: async ({ item, patch }) => {
      await qc.cancelQueries({ queryKey: ['inbox'] });
      const before = qc.getQueryData<InboxResponse>(['inbox']);
      const historyBefore = qc.getQueriesData<InfiniteData<HistoryPage>>({ queryKey: ['history'] });
      const patched = (items: PrListItem[]) =>
        items.map((i) =>
          i.repo === item.repo && i.number === item.number
            ? { ...i, triage: applyTriage(i.triage, patch), reasons: patch.snooze !== undefined ? i.reasons.filter((r) => r.kind !== 'woke') : i.reasons }
            : i,
        );
      if (before) qc.setQueryData<InboxResponse>(['inbox'], { ...before, items: patched(before.items) });
      // Loaded history is not polled, so this is also what keeps it right afterwards.
      qc.setQueriesData<InfiniteData<HistoryPage>>({ queryKey: ['history'] }, (h) => h && { ...h, pages: h.pages.map((p) => ({ ...p, items: patched(p.items) })) });
      return { before, historyBefore };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.before) qc.setQueryData(['inbox'], ctx.before);
      for (const [key, data] of ctx?.historyBefore ?? []) qc.setQueryData(key, data);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['inbox'] }),
  });
}

/** Whether a PR counts as waiting on the viewer: not muted or snoozed away. */
export function isActive(i: PrListItem): boolean {
  return !i.triage.muted && !i.triage.snoozed;
}
