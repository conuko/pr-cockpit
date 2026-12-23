// GitHub "suggested change" blocks, shared by the server (accepting a finding) and the web app.
import { linesLabel } from './diff.ts';

/** A comment body with a ```suggestion block that replaces the commented lines with `code`. */
export function withSuggestion(body: string, code: string | null | undefined): string {
  if (code == null) return body;
  const lines = code.replace(/\r\n/g, '\n').replace(/\n+$/, '');
  // A fence longer than any backtick run inside the code, so code with ``` can't close it early.
  const longest = Math.max(2, ...[...lines.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${body.trim()}\n\n${fence}suggestion\n${lines}\n${fence}`.trim();
}

/** Whether a body already carries a suggestion block. */
export function hasSuggestion(body: string): boolean {
  return /^`{3,}suggestion\s*$/m.test(body);
}

/**
 * The body with its suggestion blocks as plain code that says which lines to replace. GitHub can
 * only apply a suggestion from an inline comment on exactly those lines; anywhere else it shows a
 * bare code block.
 */
export function suggestionAsCode(body: string, at: { path: string | null; line: number | null; startLine: number | null }): string {
  const lines = at.line ? linesLabel(at.line, at.startLine) : null;
  const lang = /\.([a-z0-9]+)$/i.exec(at.path ?? '')?.[1] ?? '';
  return body.replace(/^(`{3,})suggestion[ \t]*\r?\n([\s\S]*?)^\1[ \t]*$/gm, (_, fence: string, code: string) => {
    if (!code.trim()) return lines ? `Delete ${lines}.` : 'Delete this code.';
    return `${lines ? `Replace ${lines} with:` : 'Suggested code:'}\n\n${fence}${lang}\n${code}${fence}`;
  });
}
