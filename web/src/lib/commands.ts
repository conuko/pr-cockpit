import { useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';

/** An action a page offers in the ⌘K palette, next to the global ones. */
export interface PaletteCommand {
  id: string;
  label: string;
  group: string;
  icon?: ReactNode;
  shortcut?: string;
  /** Extra words to match on. */
  keywords?: string;
  run: () => void;
}

let commands: PaletteCommand[] = [];
const owners = new Map<symbol, PaletteCommand[]>();
const listeners = new Set<() => void>();

function publish() {
  commands = [...owners.values()].flat();
  for (const l of listeners) l();
}

/** Offer commands while the calling component is mounted. The latest `run` always applies. */
export function usePaletteCommands(list: PaletteCommand[]) {
  const owner = useRef(Symbol('commands')).current;
  const latest = useRef(list);
  latest.current = list;
  const signature = list.map((c) => `${c.group}|${c.id}|${c.label}|${c.shortcut ?? ''}`).join('\n');
  useEffect(() => {
    owners.set(
      owner,
      latest.current.map((c) => ({ ...c, run: () => latest.current.find((x) => x.id === c.id)?.run() })),
    );
    publish();
    return () => {
      owners.delete(owner);
      publish();
    };
  }, [owner, signature]);
}

export function usePageCommands(): PaletteCommand[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => commands,
  );
}
