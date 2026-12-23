// Minimal unified-diff hunk parser (GitHub `patch` fields carry hunks without file headers).

export type DiffLineType = 'add' | 'del' | 'ctx' | 'hunk' | 'meta';

export interface DiffLine {
  type: DiffLineType;
  oldNo: number | null;
  newNo: number | null;
  content: string; // without the leading +/-/space
}

export interface Hunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

export function parsePatch(patch: string | null | undefined): Hunk[] {
  if (!patch) return [];
  const hunks: Hunk[] = [];
  let cur: Hunk | null = null;
  let oldNo = 0;
  let newNo = 0;
  const lines = patch.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const m = HUNK_RE.exec(raw);
    if (m) {
      cur = {
        header: raw,
        oldStart: Number(m[1]),
        oldLines: m[2] === undefined ? 1 : Number(m[2]),
        newStart: Number(m[3]),
        newLines: m[4] === undefined ? 1 : Number(m[4]),
        lines: [{ type: 'hunk', oldNo: null, newNo: null, content: raw }],
      };
      hunks.push(cur);
      oldNo = cur.oldStart;
      newNo = cur.newStart;
      continue;
    }
    if (!cur) continue;
    if (raw.startsWith('\\')) {
      cur.lines.push({ type: 'meta', oldNo: null, newNo: null, content: raw });
      continue;
    }
    // A trailing empty string after the final newline is not a line.
    if (raw === '' && i === lines.length - 1) continue;
    const sign = raw[0];
    const content = raw.slice(1);
    if (sign === '+') cur.lines.push({ type: 'add', oldNo: null, newNo: newNo++, content });
    else if (sign === '-') cur.lines.push({ type: 'del', oldNo: oldNo++, newNo: null, content });
    else cur.lines.push({ type: 'ctx', oldNo: oldNo++, newNo: newNo++, content });
  }
  return hunks;
}

/** Lines a review comment can be anchored to in this patch: RIGHT = new-side line numbers, LEFT = old-side numbers of deletions/context. */
export function anchorableLines(patch: string | null | undefined): { right: number[]; left: number[] } {
  const right: number[] = [];
  const left: number[] = [];
  for (const h of parsePatch(patch)) {
    for (const l of h.lines) {
      if (l.newNo !== null) right.push(l.newNo);
      if (l.type === 'del' && l.oldNo !== null) left.push(l.oldNo);
    }
  }
  return { right, left };
}

export function isAnchorable(
  anchor: { right: number[]; left: number[] } | undefined,
  side: 'LEFT' | 'RIGHT',
  line: number,
): boolean {
  if (!anchor) return false;
  const list = side === 'RIGHT' ? anchor.right : anchor.left;
  // lists are ascending
  let lo = 0;
  let hi = list.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid] === line) return true;
    if (list[mid] < line) lo = mid + 1;
    else hi = mid - 1;
  }
  return false;
}

/**
 * How a review can carry a comment, since GitHub's API only takes lines that are in the diff:
 * `inline` on all its lines, `last-line` when its range starts outside the diff (or in another
 * hunk), or `body` when even its last line is outside.
 */
export type Placement = 'inline' | 'last-line' | 'body';

export function placeComment(
  anchor: { right: number[]; left: number[] } | undefined,
  side: 'LEFT' | 'RIGHT',
  line: number,
  startLine: number | null,
): Placement {
  if (!isAnchorable(anchor, side, line)) return 'body';
  if (!startLine || startLine >= line) return 'inline';
  if (!isAnchorable(anchor, side, startLine)) return 'last-line';
  // A hunk holds every new line it spans, so a gap means the range crosses into another hunk.
  // LEFT lists deletions only, where a gap can also be a context line.
  if (side === 'RIGHT') for (let l = startLine + 1; l < line; l++) if (!isAnchorable(anchor, side, l)) return 'last-line';
  return 'inline';
}

/** "line 12" or "lines 10–12". */
export function linesLabel(line: number, startLine: number | null): string {
  return startLine && startLine < line ? `lines ${startLine}–${line}` : `line ${line}`;
}

/** Nearest anchorable RIGHT line to `line` within `maxDistance`, or null. */
export function nearestAnchor(anchor: { right: number[]; left: number[] } | undefined, line: number, maxDistance = 3): number | null {
  if (!anchor) return null;
  let best: number | null = null;
  for (const l of anchor.right) {
    const d = Math.abs(l - line);
    if (d <= maxDistance && (best === null || d < Math.abs(best - line))) best = l;
  }
  return best;
}
