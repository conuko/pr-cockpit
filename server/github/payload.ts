// Pure: turns pending drafts into the REST review payload. No I/O, so it is unit-tested.
import { placeComment } from '../../shared/diff.ts';
import { suggestionAsCode } from '../../shared/suggestion.ts';
import type { Draft } from '../../shared/types.ts';

export interface ReviewComment {
  path: string;
  body: string;
  line: number;
  side: 'LEFT' | 'RIGHT';
  start_line?: number;
  start_side?: 'LEFT' | 'RIGHT';
}

/** The draft's file and lines as a heading, linked to the reviewed commit. */
function heading(d: Draft, at: { repo: string; headSha: string }): string {
  if (!d.path) return '';
  const start = d.line && d.startLine && d.startLine < d.line ? d.startLine : null;
  const where = `\`${d.path}${d.line ? `:${start ? `${start}-` : ''}${d.line}` : ''}\``;
  // LEFT counts lines of the old version, which the head commit doesn't have.
  if (d.side === 'LEFT') return `**${where}** (old version)`;
  // Markdown files open rendered, without line numbers, unless asked for the source.
  const plain = d.line && /\.(md|mdx|markdown)$/i.test(d.path) ? '?plain=1' : '';
  const hash = d.line ? `#${start ? `L${start}-` : ''}L${d.line}` : '';
  return `**[${where}](https://github.com/${at.repo}/blob/${at.headSha}/${d.path.split('/').map(encodeURIComponent).join('/')}${plain}${hash})**`;
}

/**
 * Build the REST payload: drafts on lines GitHub can anchor become inline comments, the rest go
 * into the body. A suggestion that would not replace exactly its lines there becomes plain code.
 */
export function buildReviewPayload(
  drafts: Draft[],
  body: string,
  anchors: Record<string, { right: number[]; left: number[] }>,
  at: { repo: string; headSha: string },
): { comments: ReviewComment[]; body: string; movedToBody: number } {
  const comments: ReviewComment[] = [];
  const extra: string[] = [];
  for (const d of drafts) {
    const place = d.path && d.line ? placeComment(anchors[d.path], d.side, d.line, d.startLine) : 'body';
    const text = place === 'inline' ? d.body : suggestionAsCode(d.body, d);
    if (d.path && d.line && place !== 'body') {
      const c: ReviewComment = { path: d.path, body: text, line: d.line, side: d.side };
      if (place === 'inline' && d.startLine && d.startLine < d.line) {
        c.start_line = d.startLine;
        c.start_side = d.side;
      }
      comments.push(c);
    } else {
      extra.push([heading(d, at), text].filter(Boolean).join('\n\n'));
    }
  }
  const fullBody = [body.trim(), ...extra].filter(Boolean).join('\n\n---\n\n');
  return { comments, body: fullBody, movedToBody: extra.length };
}
