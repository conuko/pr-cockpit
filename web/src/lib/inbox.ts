import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { PrListItem } from '../../../shared/types';
import { api } from './api';

export function useInbox() {
  const settings = useQuery({ queryKey: ['settings'], queryFn: api.settings });
  return useQuery({
    queryKey: ['inbox'],
    queryFn: () => api.inbox(),
    refetchInterval: (settings.data?.pollSeconds ?? 90) * 1000,
    refetchIntervalInBackground: true,
    staleTime: 20_000,
  });
}

/**
 * Merged or closed PRs of any age, for one repository or account when given. Nothing loads by
 * itself: each `fetchNextPage()` gets one more page, the first one included.
 */
export function useHistory(state: 'merged' | 'closed', repo: string | null, account: string | null) {
  return useInfiniteQuery({
    queryKey: ['history', state, repo, account],
    queryFn: ({ pageParam }) => api.history({ state, repo, account, cursor: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    enabled: false,
    // Loaded pages stay while you read a PR and come back.
    gcTime: Infinity,
  });
}

/** The inbox plus loaded history. A PR in both keeps the inbox's version, which is polled. */
export function withHistory(items: PrListItem[], history: PrListItem[]): PrListItem[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  for (const i of history) if (!byId.has(i.id)) byId.set(i.id, i);
  return [...byId.values()];
}
