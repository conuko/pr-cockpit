import { useEffect, useRef } from 'react';

function isTyping(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  if (!t) return false;
  const tag = t.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable || !!t.closest('dialog[open]');
}

// Keys a focused control handles itself: a shortcut must not steal Enter from a button or the
// arrows from a menu.
const CONTROL_KEYS = new Set(['Enter', ' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']);
const CONTROL = 'a[href], button, summary, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="option"], [role="checkbox"], [role="radio"], [role="switch"], [role="combobox"], [role="listbox"], [role="slider"], [role="treeitem"]';

function controlOwnsKey(e: KeyboardEvent): boolean {
  if (!CONTROL_KEYS.has(e.key)) return false;
  const t = e.target as HTMLElement | null;
  return !!t && t !== document.body && !!t.closest(CONTROL);
}

type Handler = (e: KeyboardEvent) => void;
export type ShortcutMap = Record<string, Handler>;

/** Every map in use, the most recent last. All of them share one listener and one pending first key. */
const layers: { current: ShortcutMap }[] = [];
let prefix: string | null = null;
let timer: number | undefined;

/**
 * What a key means given all registered maps and the first key of a sequence, if one is pending. The
 * second key of a sequence never counts as a key of its own: "g s" opens Settings and must not also
 * snooze the selected PR with "s".
 */
export function resolveKey(maps: ShortcutMap[], pending: string | null, key: string): { run?: Handler; prefix?: string } {
  const find = (k: string) => maps.findLast((m) => k in m)?.[k];
  if (pending) return { run: find(`${pending} ${key}`) };
  if (maps.some((m) => Object.keys(m).some((k) => k.startsWith(`${key} `)))) return { prefix: key };
  return { run: find(key) };
}

function onKey(e: KeyboardEvent): void {
  const maps = layers.map((l) => l.current);
  if (e.metaKey || e.ctrlKey) {
    const { run } = resolveKey(maps, null, `mod+${e.key.toLowerCase()}`);
    if (run) {
      e.preventDefault();
      run(e);
    }
    return;
  }
  if (e.altKey || e.key === 'Shift' || isTyping(e) || controlOwnsKey(e)) return;
  const res = resolveKey(maps, prefix, e.key);
  window.clearTimeout(timer);
  prefix = res.prefix ?? null;
  if (prefix) timer = window.setTimeout(() => (prefix = null), 900);
  if (!res.run) return;
  // Never cancel Escape: dialogs and popovers close on it.
  if (e.key !== 'Escape') e.preventDefault();
  res.run(e);
}

/**
 * Register single keys and two-key sequences ("g i"). Handlers don't fire while typing in a field
 * or while a modal dialog is open, except keys prefixed with "mod+" (⌘ on macOS, Ctrl elsewhere).
 */
export function useShortcuts(map: ShortcutMap) {
  const ref = useRef(map);
  ref.current = map;
  useEffect(() => {
    if (!layers.length) window.addEventListener('keydown', onKey);
    layers.push(ref);
    return () => {
      layers.splice(layers.indexOf(ref), 1);
      if (!layers.length) window.removeEventListener('keydown', onKey);
    };
  }, []);
}
