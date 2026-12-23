import { describe, expect, it } from 'vitest';
import { anchorableLines, isAnchorable, nearestAnchor, parsePatch } from '../shared/diff.ts';

const PATCH = ['@@ -10,3 +10,4 @@ export function total() {', ' const a = 1;', '-const b = 2;', '+const b = 3;', '+const c = 4;', ' return a + b;', '\\ No newline at end of file'].join('\n');

describe('parsePatch', () => {
  it('numbers old and new lines from the hunk header', () => {
    const lines = parsePatch(PATCH)[0].lines.filter((l) => l.type !== 'hunk');

    expect(lines.map((l) => [l.type, l.oldNo, l.newNo])).toEqual([
      ['ctx', 10, 10],
      ['del', 11, null],
      ['add', null, 11],
      ['add', null, 12],
      ['ctx', 12, 13],
      ['meta', null, null],
    ]);
  });
});

describe('comment anchoring', () => {
  const anchor = anchorableLines(PATCH);

  it('allows comments on new and context lines on the right, and on deletions on the left', () => {
    expect(anchor).toEqual({ right: [10, 11, 12, 13], left: [11] });
    expect(isAnchorable(anchor, 'RIGHT', 12)).toBe(true);
    expect(isAnchorable(anchor, 'RIGHT', 14)).toBe(false);
    expect(isAnchorable(anchor, 'LEFT', 10)).toBe(false);
  });

  it('finds the closest commentable line within the allowed distance only', () => {
    expect(nearestAnchor(anchor, 15)).toBe(13);
    expect(nearestAnchor(anchor, 20)).toBeNull();
  });
});
