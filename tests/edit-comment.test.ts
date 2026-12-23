import { describe, expect, it } from 'vitest';
import { editProblem } from '../server/github/actions.ts';

const mine = { __typename: 'PullRequestReview', body: 'Looks good.', viewerDidAuthor: true };

describe('editing a submitted comment', () => {
  it.each(['PullRequestReview', 'PullRequestReviewComment', 'IssueComment'])('allows your own %s when its text is unchanged on GitHub', (type) => {
    expect(editProblem({ ...mine, __typename: type }, 'Looks good.')).toBeNull();
  });

  it("refuses someone else's comment, even though GitHub lets maintainers edit it", () => {
    expect(editProblem({ ...mine, viewerDidAuthor: false }, 'Looks good.')?.status).toBe(403);
  });

  it('refuses to overwrite a comment that changed on GitHub in the meantime', () => {
    expect(editProblem({ ...mine, body: 'Looks good, one nit.' }, 'Looks good.')?.status).toBe(409);
  });

  it('says so when the comment was deleted', () => {
    expect(editProblem(null, 'Looks good.')?.status).toBe(404);
  });

  it('refuses the PR itself, whose description is not a comment', () => {
    expect(editProblem({ ...mine, __typename: 'PullRequest' }, 'Looks good.')?.status).toBe(404);
  });
});
