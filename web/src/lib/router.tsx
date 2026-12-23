import { useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from 'react';

type Listener = () => void;
const listeners = new Set<Listener>();

function subscribe(l: Listener) {
  listeners.add(l);
  window.addEventListener('popstate', l);
  return () => {
    listeners.delete(l);
    window.removeEventListener('popstate', l);
  };
}

const snapshot = () => window.location.pathname + window.location.search;

export function navigate(to: string, opts: { replace?: boolean } = {}) {
  if (to === snapshot()) return;
  if (opts.replace) window.history.replaceState(null, '', to);
  else window.history.pushState(null, '', to);
  for (const l of listeners) l();
  if (!opts.replace) window.scrollTo({ top: 0 });
}

export function useLocation(): { path: string; query: URLSearchParams } {
  const loc = useSyncExternalStore(subscribe, snapshot);
  const [path, search = ''] = loc.split('?');
  return { path, query: new URLSearchParams(search) };
}

export type Route =
  | { name: 'inbox' }
  | { name: 'settings' }
  | { name: 'spend' }
  | { name: 'pr'; repo: string; number: number; tab: 'conversation' | 'commits' | 'checks' | 'files' }
  | { name: 'notfound' };

export function matchRoute(path: string): Route {
  if (path === '/' || path === '') return { name: 'inbox' };
  if (path === '/settings') return { name: 'settings' };
  if (path === '/spend') return { name: 'spend' };
  const m = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/(commits|checks|files))?\/?$/.exec(path);
  if (m) return { name: 'pr', repo: `${m[1]}/${m[2]}`, number: Number(m[3]), tab: (m[4] as 'commits') ?? 'conversation' };
  return { name: 'notfound' };
}

export function prUrl(repo: string, number: number, tab?: string) {
  return `/${repo}/pull/${number}${tab && tab !== 'conversation' ? `/${tab}` : ''}`;
}

export function Link({ to, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) {
  return (
    <a
      href={to}
      onClick={(e: MouseEvent<HTMLAnchorElement>) => {
        onClick?.(e);
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        navigate(to);
      }}
      {...rest}
    />
  );
}
