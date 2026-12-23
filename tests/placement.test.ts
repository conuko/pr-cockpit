import { describe, expect, it } from 'vitest';
import type { Draft } from '../shared/types.ts';
import { draftNotice } from '../web/src/lib/placement.ts';

function draft(over: Partial<Draft>): Draft {
  return { id: 'd', repo: 'acme/shop', number: 7, path: 'src/a.ts', line: 317, startLine: 311, side: 'RIGHT', body: 'Rename this.', source: 'me', findingId: null, createdAt: '', ghCommentId: null, syncError: null, ...over };
}

describe('notice on a pending comment', () => {
  it('says a comment outside the diff goes into the review body, rather than showing the sync error it causes', () => {
    const notice = draftNotice(draft({ syncError: 'GitHub did not create the comment' }), 'body');

    expect(notice?.label).toBe('in review body');
    expect(notice?.title).toMatch(/^Lines 311–317 are outside the diff/);
  });

  it('warns that a suggestion cannot be applied in one click there', () => {
    const notice = draftNotice(draft({ body: '```suggestion\nconst a = 1;\n```' }), 'body');

    expect(notice?.title).toMatch(/can’t apply it in one click/);
  });

  it('shows a failed sync for a comment that will be inline', () => {
    expect(draftNotice(draft({ syncError: 'Bad gateway' }), 'inline')).toMatchObject({ label: 'only here', title: expect.stringContaining('Bad gateway') });
  });

  it('stays quiet for a comment that is on GitHub', () => {
    expect(draftNotice(draft({ ghCommentId: 'PRRC_1' }), 'inline')).toBeNull();
  });
});
