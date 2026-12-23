import { describe, expect, it } from 'vitest';
import { anchorableLines } from '../shared/diff.ts';
import type { Draft } from '../shared/types.ts';
import { buildReviewPayload } from '../server/github/payload.ts';

const PATCH = ['@@ -10,3 +10,4 @@', ' const a = 1;', '-const b = 2;', '+const b = 3;', '+const c = 4;', ' return a + b;'].join('\n');
const SECOND_HUNK = ['@@ -30,2 +31,2 @@', ' let d = 5;', '-let e = 6;', '+let e = 7;'].join('\n');
const anchors = { 'src/a.ts': anchorableLines(`${PATCH}\n${SECOND_HUNK}`) };
const at = { repo: 'acme/shop', headSha: 'abc123' };
const SUGGESTION = 'Use a constant.\n\n```suggestion\nconst MAX = 10;\n```';

function draft(over: Partial<Draft>): Draft {
  return { id: 'd', repo: 'acme/shop', number: 7, path: 'src/a.ts', line: 12, startLine: null, side: 'RIGHT', body: 'Rename this.', source: 'me', findingId: null, createdAt: '', ghCommentId: null, syncError: null, ...over };
}

describe('buildReviewPayload', () => {
  it('sends drafts on diff lines as inline comments, keeping their line range and suggestion', () => {
    const { comments, movedToBody } = buildReviewPayload([draft({ startLine: 11, body: SUGGESTION })], '', anchors, at);

    expect(comments).toEqual([{ path: 'src/a.ts', body: SUGGESTION, line: 12, side: 'RIGHT', start_line: 11, start_side: 'RIGHT' }]);
    expect(movedToBody).toBe(0);
  });

  it('moves drafts GitHub cannot anchor into the review body, naming where they belong', () => {
    const drafts = [draft({ line: 40, body: 'Missing null check.' }), draft({ path: null, line: null, body: 'Nice cleanup overall.' })];

    const { comments, body, movedToBody } = buildReviewPayload(drafts, 'Thanks!', anchors, at);

    expect(comments).toEqual([]);
    expect(movedToBody).toBe(2);
    expect(body).toBe('Thanks!\n\n---\n\n**[`src/a.ts:40`](https://github.com/acme/shop/blob/abc123/src/a.ts#L40)**\n\nMissing null check.\n\n---\n\nNice cleanup overall.');
  });

  it('names every line a suggestion outside the diff replaces, since nobody can apply it there', () => {
    const { body } = buildReviewPayload([draft({ startLine: 38, line: 40, body: SUGGESTION })], '', anchors, at);

    expect(body).toBe(
      '**[`src/a.ts:38-40`](https://github.com/acme/shop/blob/abc123/src/a.ts#L38-L40)**\n\nUse a constant.\n\nReplace lines 38–40 with:\n\n```ts\nconst MAX = 10;\n```',
    );
  });

  it.each([
    ['starts outside the diff', { startLine: 5, line: 12 }],
    ['spans two hunks, which GitHub refuses', { startLine: 11, line: 32 }],
  ])('comments on the last line only when the range %s, without a suggestion that would replace just that line', (_, range) => {
    const { comments } = buildReviewPayload([draft({ ...range, body: SUGGESTION })], '', anchors, at);

    expect(comments).toEqual([
      { path: 'src/a.ts', line: range.line, side: 'RIGHT', body: `Use a constant.\n\nReplace lines ${range.startLine}–${range.line} with:\n\n\`\`\`ts\nconst MAX = 10;\n\`\`\`` },
    ]);
  });

  it('does not link lines of the old version, which the reviewed commit no longer has', () => {
    const { body } = buildReviewPayload([draft({ side: 'LEFT', line: 40 })], '', anchors, at);

    expect(body).toBe('**`src/a.ts:40`** (old version)\n\nRename this.');
  });

  it('links to the source of a Markdown file, where lines have numbers', () => {
    const { body } = buildReviewPayload([draft({ path: 'docs/set up.md', line: 3 })], '', anchors, at);

    expect(body).toContain('/blob/abc123/docs/set%20up.md?plain=1#L3)');
  });
});
