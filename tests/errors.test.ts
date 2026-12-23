import { describe, expect, it } from 'vitest';
import { errorStatus, httpError } from '../server/errors.ts';
import { ghProblem } from '../server/github/client.ts';

describe('errorStatus', () => {
  it.each([
    ['its own status', httpError(409, 'Stale'), 409],
    ['404 for a repository GitHub GraphQL cannot find', Object.assign(new Error('x'), { errors: [{ type: 'NOT_FOUND' }] }), 404],
    ['403 for a token without access', Object.assign(new Error('x'), { errors: [{ type: 'FORBIDDEN' }] }), 403],
    ['500 for anything else', new Error('boom'), 500],
  ])('gives %s', (_, err, status) => {
    expect(errorStatus(err)).toBe(status);
  });
});

describe('ghProblem', () => {
  it('tells a missing gh, an outdated gh and a missing sign-in apart', () => {
    expect(ghProblem({ code: 'ENOENT' })).toContain('https://cli.github.com');
    expect(ghProblem({ code: 1, stderr: 'unknown flag: --json' })).toContain('2.81.0');
    expect(ghProblem({ code: 1, stderr: 'You are not logged into any GitHub hosts.' })).toContain('gh auth login');
  });
});
