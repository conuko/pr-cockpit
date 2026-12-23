import { createContext, useContext } from 'react';
import type { Draft, Finding, PrDetail, RereviewBrief } from '../../../../shared/types';
import type { ClaudeOverview } from '../../lib/api';

export interface PrCtx {
  repo: string;
  number: number;
  detail: PrDetail;
  drafts: Draft[];
  claude: ClaudeOverview | undefined;
  findings: Finding[]; // open/accepted findings of the latest done review run
  rereview: RereviewBrief | null;
  /** The lines of each file a comment can go on, by path; undefined until loaded. */
  anchors: Record<string, { right: number[]; left: number[] }> | undefined;
  ask: (message: string, context?: string, autoSend?: boolean) => void;
  invalidate: (what?: ('pr' | 'drafts' | 'claude' | 'inbox')[]) => void;
}

export const PrContext = createContext<PrCtx | null>(null);

export function usePr(): PrCtx {
  const c = useContext(PrContext);
  if (!c) throw new Error('usePr outside PrContext');
  return c;
}
