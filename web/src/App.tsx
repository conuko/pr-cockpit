import { AlertIcon, GearIcon, GitPullRequestIcon, SearchIcon, SparkleFillIcon, SyncIcon } from '@primer/octicons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { InboxResponse } from '../../shared/types';
import { CommandPalette } from './components/CommandPalette';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ShortcutSheet } from './components/ShortcutSheet';
import { usePageCommands } from './lib/commands';
import { useInbox } from './lib/inbox';
import { isActive } from './lib/triage';
import { SpendPage } from './routes/Spend';
import { Avatar, cx, Spinner } from './components/ui';
import { api } from './lib/api';
import { notifyChanges } from './lib/notify';
import { Link, matchRoute, navigate, useLocation } from './lib/router';
import { MOD } from './lib/platform';
import { useShortcuts } from './lib/shortcuts';
import { Inbox } from './routes/Inbox';
import { PullRequest } from './routes/PullRequest';
import { SettingsPage } from './routes/Settings';

export function App() {
  const { path } = useLocation();
  const route = matchRoute(path);
  const inbox = useInbox();
  const qc = useQueryClient();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const pageCommands = usePageCommands();
  const claude = useQuery({ queryKey: ['claude-status'], queryFn: () => api.claudeStatus(), staleTime: 60_000 });
  const settings = useQuery({ queryKey: ['settings'], queryFn: api.settings });
  const prev = useRef<InboxResponse | null>(null);

  useEffect(() => {
    if (!inbox.data) return;
    // The server notifies on its own when native notifications are on: don't show both.
    if (prev.current && settings.data?.notifications && !settings.data.nativeNotifications) notifyChanges(prev.current, inbox.data);
    prev.current = inbox.data;
  }, [inbox.data, settings.data?.notifications, settings.data?.nativeNotifications]);

  // A manual refresh reloads every PR (a few seconds), so it shows progress and errors,
  // and ignores clicks while one runs instead of starting another full reload.
  // Set synchronously: the mutation's own pending state only updates after a render, too late for quick repeat clicks.
  const refreshInFlight = useRef(false);
  const refreshNow = useMutation({
    mutationFn: () => api.inbox(true),
    onSuccess: (data) => qc.setQueryData(['inbox'], data),
    onSettled: () => {
      refreshInFlight.current = false;
    },
  });
  const refresh = () => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    refreshNow.mutate();
  };
  const refreshing = refreshNow.isPending || inbox.isFetching;
  const refreshError = refreshNow.error ? (refreshNow.error as Error).message : null;

  useShortcuts({
    'mod+k': () => setPaletteOpen(true),
    'g i': () => navigate('/'),
    'g s': () => navigate('/settings'),
    '?': () => setKeysOpen(true),
  });

  const pending = inbox.data?.items.filter((i) => (i.section === 'needs_review' || i.section === 'rereview') && isActive(i)).length ?? 0;
  useEffect(() => {
    document.title = pending ? `(${pending}) PR Cockpit` : 'PR Cockpit';
  }, [pending]);

  return (
    <div className="min-h-screen flex flex-col">
      <header
        className="sticky top-0 z-30 flex items-center gap-2 sm:gap-3 px-3 sm:px-4 border-b border-line"
        style={{ height: 'var(--header-h)', background: 'var(--bgColor-inset)' }}
      >
        <Link to="/" className="flex items-center gap-2 text-fg hover:no-underline shrink-0" aria-label="PR Cockpit inbox">
          <GitPullRequestIcon size={20} className="text-success" />
          <span className="font-semibold tracking-tight hidden sm:inline">PR Cockpit</span>
        </Link>
        <nav className="flex items-center gap-1 sm:ml-2" aria-label="Main">
          <HeaderLink to="/" active={route.name === 'inbox'}>
            Inbox
            {pending > 0 && <span className="counter ml-1.5 !bg-accent-emphasis !text-white">{pending}</span>}
          </HeaderLink>
          <HeaderLink to="/spend" active={route.name === 'spend'}>
            Spend
          </HeaderLink>
          <HeaderLink to="/settings" active={route.name === 'settings'}>
            Settings
          </HeaderLink>
        </nav>
        <button
          type="button"
          onClick={() => setPaletteOpen(true)}
          aria-label="Jump to a pull request or action"
          className="ml-auto flex items-center justify-center sm:justify-start gap-2 h-8 w-8 sm:w-[min(360px,40vw)] min-w-0 px-2.5 rounded-md border border-line bg-canvas text-fg-muted text-sm hover:border-fg-muted/50"
        >
          <SearchIcon size={14} />
          <span className="truncate hidden sm:inline">Jump to a pull request or action…</span>
          <kbd className="ml-auto hidden sm:inline">{MOD}K</kbd>
        </button>
        <div className="flex items-center gap-1 sm:gap-2 shrink-0">
          <ClaudeStatusDot status={claude.data} onRecheck={() => void qc.fetchQuery({ queryKey: ['claude-status'], queryFn: () => api.claudeStatus(true), staleTime: 0 }).catch(() => {})} />
          <button
            type="button"
            className={cx('btn btn-invisible', refreshError ? '!text-danger sm:!px-2' : 'btn-icon')}
            onClick={refresh}
            aria-disabled={refreshNow.isPending || undefined}
            aria-label={refreshError ? 'Refresh failed. Try again' : refreshNow.isPending ? 'Refreshing' : 'Refresh'}
            title={refreshError ? `Refresh failed: ${refreshError}\nClick to try again.` : refreshNow.isPending ? 'Refreshing all pull requests…' : 'Refresh now (r)'}
          >
            {refreshing ? <Spinner size={14} /> : refreshError ? <AlertIcon size={16} /> : <SyncIcon size={16} />}
            {refreshError && !refreshing && <span className="hidden sm:inline">Refresh failed</span>}
          </button>
          <span className="sr-only" role="status">
            {refreshNow.isPending ? 'Refreshing pull requests' : refreshError ? `Refresh failed: ${refreshError}` : refreshNow.isSuccess ? 'Pull requests updated' : ''}
          </span>
          <Link to="/settings" className="btn btn-invisible btn-icon !hidden sm:!inline-flex" aria-label="Settings">
            <GearIcon size={16} />
          </Link>
          {inbox.data && (
            <span className="hidden sm:flex -space-x-1.5" title={`GitHub: ${inbox.data.accounts.filter((a) => a.avatarUrl).map((a) => a.login).join(', ')}`}>
              {inbox.data.accounts
                .filter((a) => a.avatarUrl)
                .map((a) => (
                  <span key={a.login} className="rounded-full ring-2 ring-[var(--bgColor-inset)]">
                    <Avatar src={a.avatarUrl} login={a.login} size={24} />
                  </span>
                ))}
            </span>
          )}
        </div>
      </header>

      <main className="flex-1 min-h-0">
        <ErrorBoundary page={path}>
          {route.name === 'inbox' && <Inbox inbox={inbox} onRefresh={refresh} />}
          {route.name === 'pr' && <PullRequest key={`${route.repo}#${route.number}`} repo={route.repo} number={route.number} tab={route.tab} />}
          {route.name === 'settings' && <SettingsPage />}
          {route.name === 'spend' && <SpendPage />}
          {route.name === 'notfound' && (
            <div className="p-8 text-fg-muted">
              Page not found. <Link to="/">Back to the inbox</Link>
            </div>
          )}
        </ErrorBoundary>
      </main>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        items={inbox.data?.items ?? []}
        onRefresh={refresh}
        commands={pageCommands}
        onShortcuts={() => setKeysOpen(true)}
      />
      <ShortcutSheet
        open={keysOpen}
        onClose={() => setKeysOpen(false)}
        page={route.name === 'inbox' ? 'inbox' : route.name === 'pr' ? (route.tab === 'files' ? 'files' : 'pr') : 'other'}
      />
    </div>
  );
}

function HeaderLink({ to, active, children }: { to: string; active: boolean; children: ReactNode }) {
  return (
    <Link
      to={to}
      aria-current={active ? 'page' : undefined}
      className={cx(
        'flex items-center h-8 px-2 sm:px-2.5 rounded-md text-sm font-medium hover:no-underline',
        active ? 'text-fg bg-neutral' : 'text-fg-muted hover:text-fg hover:bg-neutral',
      )}
    >
      {children}
    </Link>
  );
}

function ClaudeStatusDot({ status, onRecheck }: { status?: { loggedIn: boolean; installed: boolean; message: string | null; version: string | null }; onRecheck: () => void }) {
  if (!status) return null;
  const ok = status.installed && status.loggedIn;
  const label = ok ? 'Claude ready' : status.installed ? 'Claude signed out' : 'Claude not installed';
  return (
    <button
      type="button"
      onClick={onRecheck}
      aria-label={`${label}. Check again`}
      className={cx('chip h-7 px-2.5 border', ok ? 'text-claude bg-claude-bg border-claude-line' : 'text-attention bg-attention-bg border-attention/40')}
      title={ok ? `Claude Code ${status.version ?? ''} ready. Click to re-check.` : `${status.message ?? 'Claude unavailable'} Click to re-check.`}
    >
      <SparkleFillIcon size={12} />
      <span className="hidden sm:inline">{label}</span>
    </button>
  );
}
