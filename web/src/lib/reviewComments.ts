// Claude marks proposed review comments in chat answers as ```review-comment path=… line=…``` blocks.

export interface ReviewCommentBlock {
  kind: 'rc';
  path: string;
  line: number | null;
  startLine: number | null;
  side: 'LEFT' | 'RIGHT';
  body: string;
}
export type Segment = { kind: 'md'; text: string } | ReviewCommentBlock;

/** Split an answer into markdown and ```review-comment path=… line=…``` blocks. */
export function splitReviewComments(text: string): Segment[] {
  const out: Segment[] = [];
  const re = /```review-comment([^\n]*)\n([\s\S]*?)(?:```|$)/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push({ kind: 'md', text: text.slice(last, m.index) });
    const attrs: Record<string, string> = {};
    for (const a of m[1].matchAll(/(\w+)=("([^"]*)"|\S+)/g)) attrs[a[1]] = a[3] ?? a[2];
    out.push({
      kind: 'rc',
      path: attrs.path ?? '',
      line: attrs.line ? Number(attrs.line) : null,
      startLine: attrs.start_line || attrs.startLine ? Number(attrs.start_line ?? attrs.startLine) : null,
      side: attrs.side === 'LEFT' ? 'LEFT' : 'RIGHT',
      body: m[2].replace(/\n$/, ''),
    });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: 'md', text: text.slice(last) });
  return out;
}
