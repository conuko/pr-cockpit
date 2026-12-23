// Keyboard movement between things on a page (hunks, threads, findings), driven by DOM markers:
// elements carry data-nav="<kind>", and the last one jumped to is the cursor for the next jump.

const cursors = new Map<string, Element>();

function visibleTop(): number {
  const header = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--header-h')) || 56;
  return header + 48;
}

/** Move to the next (+1) or previous (-1) element of a kind; false when there is none that way. */
export function jump(kind: string, dir: 1 | -1, root: ParentNode = document): boolean {
  const all = [...root.querySelectorAll<HTMLElement>(`[data-nav="${kind}"]`)].filter((el) => el.getClientRects().length > 0);
  if (!all.length) return false;
  const cursor = cursors.get(kind);
  let idx: number;
  const top = visibleTop();
  const onScreen = (el: Element) => {
    const r = el.getBoundingClientRect();
    return r.bottom > top && r.top < window.innerHeight;
  };
  if (cursor && cursor.isConnected && onScreen(cursor)) {
    idx = all.indexOf(cursor as HTMLElement) + dir;
  } else {
    // No cursor in view: start from what is on screen.
    idx = dir === 1 ? all.findIndex((el) => el.getBoundingClientRect().top > top + 1) : findLastIndex(all, (el) => el.getBoundingClientRect().top < top - 1);
  }
  const el = all[idx];
  if (!el) return false;
  focusEl(kind, el);
  return true;
}

function findLastIndex<T>(a: T[], p: (x: T) => boolean): number {
  for (let i = a.length - 1; i >= 0; i--) if (p(a[i])) return i;
  return -1;
}

function focusEl(kind: string, el: HTMLElement) {
  cursors.get(kind)?.removeAttribute('data-nav-current');
  cursors.set(kind, el);
  el.setAttribute('data-nav-current', '');
  el.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  // Focus without a second scroll, so screen readers follow and Enter acts on it.
  if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
  el.focus({ preventScroll: true });
}

/** The element of a kind the user is at: the focused one, else the last jumped to, if on screen. */
export function current(kind: string): HTMLElement | null {
  const focused = document.activeElement?.closest<HTMLElement>(`[data-nav="${kind}"]`);
  if (focused) return focused;
  const c = cursors.get(kind);
  if (c?.isConnected) {
    const r = c.getBoundingClientRect();
    if (r.bottom > 0 && r.top < window.innerHeight) return c as HTMLElement;
  }
  return null;
}
