import type { Prepared, Tone } from '../../../shared/types';

export interface PreparedChip {
  label: string;
  tone: Tone;
  title: string;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** What Claude has ready for a PR, in a few words. Minor findings are only named when there is nothing else. */
export function preparedChips(p: Prepared): PreparedChip[] {
  const chips: PreparedChip[] = [];
  if (p.findings) {
    const f = p.findings;
    const parts = (['P0', 'P1', 'P2'] as const).filter((s) => f[s] > 0).map((s) => `${f[s]} ${s}`);
    chips.push({
      label: parts.length ? parts.join(' · ') : f.P3 ? 'only minor findings' : 'no findings',
      tone: f.P0 || f.P1 ? 'danger' : f.P2 ? 'attention' : 'success',
      title: "Claude's review of the current commit",
    });
  }
  if (p.brief && p.brief.comments > 0) {
    const all = p.brief.addressed === p.brief.comments;
    chips.push({ label: `${p.brief.addressed} of ${p.brief.comments} addressed`, tone: all ? 'success' : 'attention', title: 'Your comments, checked by Claude against the current commit' });
  }
  if (p.brief && p.brief.newConcerns > 0) {
    chips.push({ label: plural(p.brief.newConcerns, 'new concern'), tone: 'attention', title: 'Noticed by Claude in what changed since your review' });
  }
  return chips;
}
