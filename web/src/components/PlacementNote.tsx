import { InfoIcon } from '@primer/octicons-react';
import { placeComment, type Placement } from '../../../shared/diff';
import { placementText, type Spot } from '../lib/placement';
import { usePr } from '../routes/pr/context';

/** Where submitting puts a comment, or null when it is not on a line or the diff hasn't loaded. */
export function usePlacement({ path, side, line, startLine }: Spot): Placement | null {
  const { anchors } = usePr();
  return anchors && path && line ? placeComment(anchors[path], side, line, startLine) : null;
}

/** Tells you before you add a comment that GitHub can't show it inline on its lines. */
export function PlacementNote({ spot, suggestion }: { spot: Spot; suggestion: boolean }) {
  const placement = usePlacement(spot);
  if (!placement || placement === 'inline') return null;
  return (
    <p className="text-xs text-attention flex items-start gap-1.5">
      <InfoIcon size={12} className="mt-0.5 shrink-0" />
      <span>{placementText(placement, spot, suggestion)}</span>
    </p>
  );
}
