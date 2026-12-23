import { describe, expect, it } from 'vitest';
import { chatArgs } from '../server/claude/chat.ts';
import { reviewArgs } from '../server/claude/review.ts';

const choice = { model: '', effort: '' };
/** The values after `flag`, up to the next flag. */
function values(args: string[], flag: string): string[] {
  const i = args.indexOf(flag);
  if (i < 0) return [];
  const end = args.findIndex((a, j) => j > i && a.startsWith('--'));
  return args.slice(i + 1, end < 0 ? undefined : end);
}
const sandbox = (args: string[]) => JSON.parse(values(args, '--settings')[0]).sandbox;

describe('reviewArgs', () => {
  it('ignores the PR\'s own Claude settings and MCP servers and never asks for permission', () => {
    const args = reviewArgs({ trusted: false, npmDir: '/tmp/npm', choice });

    expect(values(args, '--setting-sources')).toEqual(['user']);
    expect(args).toContain('--strict-mcp-config');
    expect(values(args, '--permission-mode')).toEqual(['dontAsk']);
  });

  it('keeps an external author\'s PR offline, with no npx tools', () => {
    const args = reviewArgs({ trusted: false, npmDir: '/tmp/npm', choice });

    expect(sandbox(args).network.allowedDomains).toEqual([]);
    expect(values(args, '--allowed-tools').some((t) => t.includes('npx'))).toBe(false);
  });

  it('lets a collaborator\'s PR reach only the npm registry, for the pinned Fallow', () => {
    const args = reviewArgs({ trusted: true, npmDir: '/tmp/npm', choice });

    expect(sandbox(args).network.allowedDomains).toEqual(['registry.npmjs.org']);
    expect(values(args, '--allowed-tools')).toContain('Bash(npx -y fallow@3.38.1:*)');
  });

  it('allows no file writes and no pushes', () => {
    const args = reviewArgs({ trusted: true, npmDir: '/tmp/npm', choice });
    const allowed = values(args, '--allowed-tools');

    expect(allowed.some((t) => /^(Write|Edit|NotebookEdit)\b/.test(t) || t === 'Bash')).toBe(false);
    expect(values(args, '--disallowed-tools')).toEqual(expect.arrayContaining(['Write', 'Edit']));
    expect(values(args, '--disallowed-tools').some((t) => t.includes('git push'))).toBe(true);
  });
});

describe('chatArgs', () => {
  it('loads only the user\'s and the clone\'s untracked settings, in a sandbox with no network', () => {
    const args = chatArgs(choice);

    expect(values(args, '--setting-sources')).toEqual(['user,local']);
    expect(sandbox(args)).toMatchObject({ enabled: true, failIfUnavailable: true, network: { allowedDomains: [] } });
  });

  it('can read and search but not write', () => {
    const allowed = values(chatArgs(choice), '--allowed-tools');

    expect(allowed).toEqual(expect.arrayContaining(['Read', 'Grep', 'Glob']));
    expect(allowed.some((t) => /^(Write|Edit)/.test(t))).toBe(false);
  });
});
