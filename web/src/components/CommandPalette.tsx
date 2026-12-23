import { CreditCardIcon, GearIcon, InboxIcon, QuestionIcon, SyncIcon } from '@primer/octicons-react';
import { Command } from 'cmdk';
import { useEffect, useRef } from 'react';
import type { PrListItem } from '../../../shared/types';
import { SECTION_META } from '../../../shared/types';
import type { PaletteCommand } from '../lib/commands';
import { navigate, prUrl } from '../lib/router';
import { PrStateIcon } from './ui';

/** ⌘K palette. A native modal <dialog> (focus containment, Esc, top layer) hosting cmdk's list. */
export function CommandPalette({
  open,
  onClose,
  items,
  onRefresh,
  commands,
  onShortcuts,
}: {
  open: boolean;
  onClose: () => void;
  items: PrListItem[];
  onRefresh: () => void;
  /** Actions the current page offers, shown first. */
  commands: PaletteCommand[];
  onShortcuts: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      // showModal() focuses the dialog itself unless a child has a real autofocus attribute.
      d.querySelector<HTMLInputElement>('input')?.focus();
    }
    if (!open && d.open) d.close();
  }, [open]);

  // Light dismiss where <dialog closedby> is not supported (Safari).
  useEffect(() => {
    const d = ref.current;
    if (!d || 'closedBy' in HTMLDialogElement.prototype) return;
    let pressedOutside = false;
    const outside = (e: PointerEvent) => {
      const r = d.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const down = (e: PointerEvent) => (pressedOutside = outside(e));
    const up = (e: PointerEvent) => {
      if (pressedOutside && outside(e)) d.close();
    };
    d.addEventListener('pointerdown', down);
    d.addEventListener('pointerup', up);
    return () => {
      d.removeEventListener('pointerdown', down);
      d.removeEventListener('pointerup', up);
    };
  }, []);

  const go = (to: string) => {
    onClose();
    navigate(to);
  };

  const groups = [...new Set(commands.map((c) => c.group))];
  const open_ = items.filter((i) => i.state === 'OPEN');
  const closed = items.filter((i) => i.state !== 'OPEN');
  // PR numbers repeat across repositories: name the repository when there is more than one.
  const repos = [...new Set(items.map((i) => i.repo))];
  // The short name unless two owners have a repository of that name.
  const shortName = (repo: string) => {
    const name = repo.split('/')[1];
    return repos.filter((r) => r.split('/')[1] === name).length > 1 ? repo : name;
  };
  const repoTag = (repo: string) => (repos.length > 1 ? <span className="text-xs text-fg-muted shrink-0">{shortName(repo)}</span> : null);

  return (
    <dialog
      ref={ref}
      aria-label="Command palette"
      {...({ closedby: 'any' } as object)}
      onClose={onClose}
      className="w-[min(640px,92vw)] mt-[12vh] mx-auto"
    >
      {open && (
        <Command label="Command palette" className="flex flex-col max-h-[60vh]" loop>
          <Command.Input
            placeholder="Search pull requests by title, number, author or branch…"
            className="h-12 shrink-0 px-4 bg-transparent border-b border-line text-[15px] outline-none placeholder:text-fg-muted"
          />
          <Command.List className="overflow-y-auto p-2 cmdk-list">
            <Command.Empty className="px-3 py-6 text-center text-sm text-fg-muted">No matches.</Command.Empty>
            {groups.map((g) => (
              <Command.Group key={g} heading={g}>
                {commands
                  .filter((c) => c.group === g)
                  .map((c) => (
                    <Command.Item
                      key={c.id}
                      value={`${c.group} ${c.label} ${c.keywords ?? ''}`}
                      onSelect={() => {
                        onClose();
                        c.run();
                      }}
                    >
                      {c.icon}
                      <span className="truncate">{c.label}</span>
                      {c.shortcut && <kbd className="ml-auto shrink-0">{c.shortcut}</kbd>}
                    </Command.Item>
                  ))}
              </Command.Group>
            ))}
            <Command.Group heading="Actions">
              <Command.Item value="go inbox" onSelect={() => go('/')}>
                <InboxIcon size={16} /> Go to inbox <kbd className="ml-auto">g i</kbd>
              </Command.Item>
              <Command.Item value="refresh reload" onSelect={() => { onClose(); onRefresh(); }}>
                <SyncIcon size={16} /> Refresh all repositories
              </Command.Item>
              <Command.Item value="settings repositories" onSelect={() => go('/settings')}>
                <GearIcon size={16} /> Settings <kbd className="ml-auto">g s</kbd>
              </Command.Item>
              <Command.Item value="claude spend cost usage" onSelect={() => go('/spend')}>
                <CreditCardIcon size={16} /> Claude spend
              </Command.Item>
              <Command.Item value="keyboard shortcuts help keys" onSelect={() => { onClose(); onShortcuts(); }}>
                <QuestionIcon size={16} /> Keyboard shortcuts <kbd className="ml-auto">?</kbd>
              </Command.Item>
            </Command.Group>
            <Command.Group heading="Open pull requests">
              {open_.map((i) => (
                <Command.Item
                  key={`${i.repo}#${i.number}`}
                  value={`${i.number} ${i.title} ${i.author.login} ${i.headRefName} ${i.repo}`}
                  onSelect={() => go(prUrl(i.repo, i.number))}
                >
                  <PrStateIcon item={i} />
                  {repoTag(i.repo)}
                  <span className="mono text-fg-muted shrink-0">#{i.number}</span>
                  <span className="truncate">{i.title}</span>
                  <span className="ml-auto text-xs text-fg-muted shrink-0">{SECTION_META[i.section].label}</span>
                </Command.Item>
              ))}
            </Command.Group>
            {closed.length > 0 && (
              <Command.Group heading="Recently merged or closed">
                {closed.map((i) => (
                  <Command.Item
                    key={`${i.repo}#${i.number}`}
                    value={`${i.number} ${i.title} ${i.author.login} ${i.headRefName} ${i.repo} merged closed`}
                    onSelect={() => go(prUrl(i.repo, i.number))}
                  >
                    <PrStateIcon item={i} />
                    {repoTag(i.repo)}
                    <span className="mono text-fg-muted shrink-0">#{i.number}</span>
                    <span className="truncate">{i.title}</span>
                  </Command.Item>
                ))}
              </Command.Group>
            )}
          </Command.List>
        </Command>
      )}
    </dialog>
  );
}
