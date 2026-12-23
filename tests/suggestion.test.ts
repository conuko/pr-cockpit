import { describe, expect, it } from 'vitest';
import { hasSuggestion, suggestionAsCode, withSuggestion } from '../shared/suggestion.ts';

describe('withSuggestion', () => {
  it('appends a suggestion block that replaces the commented lines', () => {
    expect(withSuggestion('Use the constant.', 'const MAX = 10;\n')).toBe('Use the constant.\n\n```suggestion\nconst MAX = 10;\n```');
  });

  it('uses a longer fence when the code has backticks of its own', () => {
    const body = withSuggestion('Escape it.', 'const md = "```js";');

    expect(body).toContain('````suggestion\nconst md = "```js";\n````');
  });

  it('keeps an empty replacement, which deletes the lines', () => {
    expect(hasSuggestion(withSuggestion('Remove this.', ''))).toBe(true);
  });

  it('leaves the body alone without a suggestion', () => {
    expect(withSuggestion('Looks good.', null)).toBe('Looks good.');
  });
});

describe('suggestionAsCode', () => {
  const at = { path: 'src/a.ts', line: 12, startLine: 10 };

  it('says to delete the lines when the suggestion is empty', () => {
    expect(suggestionAsCode(withSuggestion('Unused.', ''), at)).toBe('Unused.\n\nDelete lines 10–12.');
  });

  it('converts a comment written on github.com, which has Windows line endings', () => {
    const text = suggestionAsCode('Fix:\r\n```suggestion\r\nconst a = 1;\r\n```\r\nThanks', at);

    expect(hasSuggestion(text)).toBe(false);
    expect(text).toMatch(/Replace lines 10–12 with:\n\n```ts\nconst a = 1;\r\n```\r\nThanks$/);
  });

  it('leaves other code blocks alone', () => {
    const body = 'Like this:\n\n```ts\nconst a = 1;\n```';

    expect(suggestionAsCode(body, at)).toBe(body);
  });
});
