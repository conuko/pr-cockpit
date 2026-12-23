import { useEffect, useRef } from 'react';
import { MOD } from '../lib/platform';

type Group = { id: 'global' | 'inbox' | 'pr' | 'files'; title: string; keys: [string, string][] };

const GROUPS: Group[] = [
  {
    id: 'global',
    title: 'Everywhere',
    keys: [
      [`${MOD} K`, 'Jump to a pull request or action'],
      ['g i', 'Go to the inbox'],
      ['g s', 'Go to settings'],
      ['?', 'Show this list'],
    ],
  },
  {
    id: 'inbox',
    title: 'Inbox',
    keys: [
      ['j / k', 'Next / previous pull request'],
      ['↵', 'Open the pull request'],
      ['o', 'Open it on GitHub'],
      ['p', 'Pin or unpin'],
      ['s', 'Snooze, or wake a snoozed one'],
      ['m', 'Mute or unmute'],
      ['r', 'Refresh'],
      ['/', 'Filter'],
    ],
  },
  {
    id: 'pr',
    title: 'Pull request',
    keys: [
      ['g c', 'Conversation'],
      ['g f', 'Files changed'],
      ['g k', 'Checks'],
      ['c', 'Chat with Claude'],
      ['o', 'Open on GitHub'],
      ['n / N', 'Next / previous thread or pending comment'],
      ['f / F', 'Next / previous Claude finding'],
      ['x', 'Resolve or unresolve the thread you are at'],
    ],
  },
  {
    id: 'files',
    title: 'Files changed',
    keys: [
      ['j / k', 'Next / previous hunk'],
      ['] / [', 'Next / previous file'],
      ['v', 'Mark the file you are in as viewed, or not'],
      ['Esc', 'Clear the line selection'],
      ['↑ ↓ ↵', 'On a line: move, then start a comment'],
    ],
  },
];

/** The `?` sheet: every keyboard shortcut, the ones for the current page first. */
export function ShortcutSheet({ open, onClose, page }: { open: boolean; onClose: () => void; page: 'inbox' | 'pr' | 'files' | 'other' }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  const here = page === 'files' ? ['files', 'pr'] : page === 'pr' ? ['pr'] : page === 'inbox' ? ['inbox'] : [];
  const ordered = [...GROUPS].sort((a, b) => Number(here.includes(b.id)) - Number(here.includes(a.id)) || Number(b.id === 'global') - Number(a.id === 'global'));

  return (
    <dialog ref={ref} aria-labelledby="shortcuts-title" {...({ closedby: 'any' } as object)} onClose={onClose} className="w-[min(760px,94vw)] mt-[10vh] mx-auto">
      {open && (
        <div className="p-5">
          <div className="flex items-center mb-4">
            <h2 id="shortcuts-title" className="text-base font-semibold">
              Keyboard shortcuts
            </h2>
            <button type="button" className="btn btn-invisible ml-auto" onClick={onClose} autoFocus>
              Close <kbd>Esc</kbd>
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-5">
            {ordered.map((g) => (
              <section key={g.id} aria-labelledby={`keys-${g.id}`}>
                <h3 id={`keys-${g.id}`} className="text-xs font-semibold text-fg-muted mb-1.5 flex items-center gap-2">
                  {g.title}
                  {here.includes(g.id) && <span className="chip text-accent bg-accent-bg">this page</span>}
                </h3>
                <dl className="flex flex-col">
                  {g.keys.map(([k, what]) => (
                    <div key={k} className="flex items-center justify-between gap-4 py-1 border-b border-line-muted last:border-b-0 text-sm">
                      <dt className="text-fg-muted">{what}</dt>
                      <dd className="shrink-0 flex gap-1">
                        {k.split(' ').map((part, i, all) => (part === '/' && all.length > 1 ? <span key={i} className="text-fg-muted">/</span> : <kbd key={i}>{part}</kbd>))}
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
        </div>
      )}
    </dialog>
  );
}
