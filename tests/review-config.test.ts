import { describe, expect, it } from 'vitest';
import { claudeConfigChanges } from '../server/claude/review.ts';

describe('claudeConfigChanges', () => {
  it('flags files that would configure Claude or npm in the worktree', () => {
    const paths = ['.claude/settings.json', 'CLAUDE.md', 'apps/web/.mcp.json', 'packages/ui/.npmrc', '.agents/skills/x/SKILL.md'];

    expect(claudeConfigChanges(paths)).toEqual(paths);
  });

  it('ignores ordinary files whose names only mention Claude', () => {
    expect(claudeConfigChanges(['src/claude.ts', 'docs/claude-guide.md', 'src/.claudeignore.ts'])).toEqual([]);
  });
});
