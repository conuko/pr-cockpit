/**
 * Text written by other people (titles, descriptions, comments, code, logs), marked as data for
 * Claude. A closing tag inside that text would end the block early, so that the rest reads like
 * instructions: any pr-data tag in it is defused.
 */
export function prData(text: string | string[]): string {
  const joined = typeof text === 'string' ? text : text.join('\n');
  return `<pr-data>\n${joined.replace(/<(?=\s*\/?\s*pr-data)/gi, '&lt;')}\n</pr-data>`;
}
