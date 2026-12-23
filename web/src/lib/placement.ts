// Wording for comments GitHub can't show inline on all their lines.
import { linesLabel, type Placement } from '../../../shared/diff.ts';
import { hasSuggestion } from '../../../shared/suggestion.ts';
import type { Draft } from '../../../shared/types.ts';

export type Spot = Pick<Draft, 'path' | 'side' | 'line' | 'startLine'>;

/** Why a comment won't be inline on all its lines, and what happens to its suggestion. */
export function placementText(placement: Exclude<Placement, 'inline'>, spot: Spot, suggestion: boolean): string {
  const lines = linesLabel(spot.line!, spot.startLine);
  const where =
    placement === 'body'
      ? `${lines[0].toUpperCase()}${lines.slice(1)} ${spot.startLine && spot.startLine < spot.line! ? 'are' : 'is'} outside the diff, so this goes into the review body instead of inline.`
      : `${lines[0].toUpperCase()}${lines.slice(1)} are only partly in the diff or span two parts of it, so this goes on line ${spot.line} alone.`;
  return suggestion ? `${where} The suggested code is posted as a plain code block: the author can’t apply it in one click.` : where;
}

/** The state of a pending comment that is not (fully) in the pending review on GitHub, if any. */
export function draftNotice(draft: Draft, placement: Placement | null): { label: string; title: string } | null {
  if (draft.ghCommentId) {
    return draft.syncError
      ? { label: 'edit only here', title: `GitHub still has the previous text: ${draft.syncError}. Submitting posts the text shown here.` }
      : null;
  }
  if (placement && placement !== 'inline') {
    return { label: placement === 'body' ? 'in review body' : `on line ${draft.line} only`, title: placementText(placement, draft, hasSuggestion(draft.body)) };
  }
  if (!draft.syncError) return null;
  return { label: 'only here', title: `Not in your pending review on GitHub: ${draft.syncError}. It is posted when you submit.` };
}
