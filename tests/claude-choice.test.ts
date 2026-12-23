import { describe, expect, it } from 'vitest';
import { modelArgs, modelLabel, parseClaudeChoice } from '../shared/claude.ts';

const saved = { model: 'claude-sonnet-5-5', effort: 'low' };

describe('parseClaudeChoice', () => {
  it('uses the saved choice for whatever the request leaves out', () => {
    expect(parseClaudeChoice({}, saved)).toEqual(saved);
    expect(parseClaudeChoice({ effort: 'max' }, saved)).toEqual({ model: 'claude-sonnet-5-5', effort: 'max' });
  });

  it('takes the requested model, including the Claude Code default', () => {
    expect(parseClaudeChoice({ model: 'claude-opus-5-5', effort: 'xhigh' }, saved)).toEqual({ model: 'claude-opus-5-5', effort: 'xhigh' });
    expect(parseClaudeChoice({ model: '', effort: '' }, saved)).toEqual({ model: '', effort: '' });
  });

  it('refuses a model that would be read as another claude flag', () => {
    expect(() => parseClaudeChoice({ model: '--dangerously-skip-permissions' }, saved)).toThrow(/Unknown model/);
    expect(() => parseClaudeChoice({ model: 'opus --tools Bash' }, saved)).toThrow(/Unknown model/);
  });

  it('refuses an effort Claude Code does not know', () => {
    expect(() => parseClaudeChoice({ effort: 'ultra' }, saved)).toThrow(/Unknown effort/);
  });
});

describe('modelArgs', () => {
  it('passes only what was chosen, so the defaults stay with Claude Code', () => {
    expect(modelArgs({ model: 'claude-haiku-5-5', effort: 'low' })).toEqual(['--model', 'claude-haiku-5-5', '--effort', 'low']);
    expect(modelArgs({ model: '', effort: '' })).toEqual([]);
  });
});

describe('modelLabel', () => {
  it('names the model Claude reports, including context-window and dated variants', () => {
    expect(modelLabel('claude-opus-5-5[1m]')).toBe('Opus 5.5');
    expect(modelLabel('claude-sonnet-4-5-20250929')).toBe('Sonnet 4.5');
    expect(modelLabel('claude-fable-5')).toBe('Fable 5');
    expect(modelLabel('')).toBe('Default');
  });
});
