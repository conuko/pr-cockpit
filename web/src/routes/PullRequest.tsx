import {
  BellSlashIcon,
  ChecklistIcon,
  ClockIcon,
  CommentDiscussionIcon,
  CopyIcon,
  FileDiffIcon,
  GitCommitIcon,
  LinkExternalIcon,
  PinIcon,
  SparkleFillIcon,
  SyncIcon,
} from '@primer/octicons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ChatDrawer, type ChatSeed } from '../components/ChatDrawer';
import { ReviewComposer } from '../components/ReviewComposer';
import { cx, ErrorBanner, PrStateBadge, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { Link, navigate, prUrl } from '../lib/router';
import { usePaletteCommands, type PaletteCommand } from '../lib/commands';
import { useInbox } from '../lib/inbox';
import { current, jump } from '../lib/keynav';
import { snoozePresets, useTriage } from '../lib/triage';
import { useClaudeChoice } from '../lib/useClaudeChoice';
import { MOD } from '../lib/platform';
import { useShortcuts } from '../lib/shortcuts';
import { Checks } from './pr/Checks';
import { Commits } from './pr/Commits';
import { PrContext, type PrCtx } from './pr/context';
import { Conversation } from './pr/Conversation';
import { Files } from './pr/Files';
import { Sidebar } from './pr/Sidebar';

type Tab = 'conversation' | 'commits' | 'checks' | 'files';

export function PullRequest({ repo, number, tab }: { repo: string; number: number; tab: Tab }) {
  const qc = useQueryClient();
  const detail = useQuery({ queryKey: ['pr', repo, number], queryFn: () => api.pr(repo, number), refetchInterval: 60_000 });
  const drafts = useQuery({ queryKey: ['drafts', repo, number], queryFn: () => api.drafts(repo, number) });
  const claude = useQuery({
    queryKey: ['claude', repo, number],
    queryFn: () => api.claude(repo, number),
    refetchInterval: (q) => (q.state.data?.runs.some((r) => r.status === 'running') ? 4000 : 60_000), // the server may start one by itself
  });
  const [chatOpen, setChatOpen] = useState(() => localStorage.getItem('cockpit.chatOpen') === '1');
  const [seed, setSeed] = useState<ChatSeed | null>(null);

  useEffect(() => {
    localStorage.setItem('cockpit.chatOpen', chatOpen ? '1' : '0');
  }, [chatOpen]);

  // Opening the PR marks it as seen (clears the unread dot in the inbox).
  const headSha = detail.data?.item.headSha;
  const anchors = useQuery({
    queryKey: ['anchors', repo, number, headSha],
    queryFn: () => api.anchors(repo, number, headSha!),
    enabled: !!headSha,
    staleTime: Infinity, // a commit's diff doesn't change
  });
  useEffect(() => {
    if (!headSha) return;
    api.seen(repo, number, headSha).then(() => qc.invalidateQueries({ queryKey: ['inbox'] }));
  }, [repo, number, headSha, qc]);

  const invalidate = useCallback<PrCtx['invalidate']>(
    (what = ['pr', 'drafts', 'claude', 'inbox']) => {
      for (const w of what) qc.invalidateQueries({ queryKey: w === 'inbox' ? ['inbox'] : [w, repo, number] });
    },
    [qc, repo, number],
  );

  const ask = useCallback<PrCtx['ask']>((message, context, autoSend = false) => {
    setChatOpen(true);
    setSeed({ message, context, autoSend, nonce: Date.now() });
  }, []);

  useShortcuts({
    c: () => setChatOpen((o) => !o),
    'g c': () => navigate(prUrl(repo, number)),
    'g f': () => navigate(prUrl(repo, number, 'files')),
    'g k': () => navigate(prUrl(repo, number, 'checks')),
    o: () => detail.data && window.open(detail.data.item.url, '_blank', 'noopener'),
    n: () => jump('thread', 1),
    N: () => jump('thread', -1),
    f: () => jump('finding', 1),
    F: () => jump('finding', -1),
    x: () => current('thread')?.dispatchEvent(new CustomEvent('cockpit:resolve')),
  });

  // ⌘K actions for this PR.
  const inboxItem = useInbox().data?.items.find((i) => i.repo === repo && i.number === number);
  const triage = useTriage();
  const [summaryChoice] = useClaudeChoice('summary');
  const [reviewChoice] = useClaudeChoice('review');
  const startRun = useMutation({
    mutationFn: (what: 'summary' | 'rereview' | 'quick' | 'full') =>
      what === 'summary'
        ? api.startSummary(repo, number, summaryChoice)
        : what === 'rereview'
          ? api.startRereview(repo, number, summaryChoice)
          : api.startReview(repo, number, what, reviewChoice),
    onSuccess: () => {
      invalidate(['claude']);
      navigate(prUrl(repo, number));
    },
  });
  const copy = (text: string) => void navigator.clipboard?.writeText(text);
  const it0 = detail.data?.item;
  const g = it0 ? `#${it0.number} ${it0.title.length > 40 ? `${it0.title.slice(0, 40)}…` : it0.title}` : `#${number}`;
  const commands: PaletteCommand[] = it0
    ? [
        { id: 'review-quick', group: g, label: 'Review with Claude: quick', icon: <SparkleFillIcon size={16} className="text-claude" />, keywords: 'claude review', run: () => startRun.mutate('quick') },
        ...(detail.data!.authorCanBeTrusted
          ? [{ id: 'review-full', group: g, label: 'Review with Claude: full (several agents)', icon: <SparkleFillIcon size={16} className="text-claude" />, keywords: 'claude review', run: () => startRun.mutate('full') }]
          : []),
        { id: 'summary', group: g, label: 'Summarize with Claude', icon: <SparkleFillIcon size={16} className="text-claude" />, keywords: 'claude summary', run: () => startRun.mutate('summary') },
        ...(it0.myLastReview
          ? [{ id: 'rereview', group: g, label: 'What changed since my review (Claude)', icon: <SparkleFillIcon size={16} className="text-claude" />, keywords: 'claude rereview brief', run: () => startRun.mutate('rereview') }]
          : []),
        { id: 'chat', group: g, label: chatOpen ? 'Close the chat' : 'Chat with Claude', icon: <SparkleFillIcon size={16} className="text-claude" />, shortcut: 'c', run: () => setChatOpen((o) => !o) },
        { id: 'tab-conversation', group: g, label: 'Show the conversation', icon: <CommentDiscussionIcon size={16} />, shortcut: 'g c', run: () => navigate(prUrl(repo, number)) },
        { id: 'tab-files', group: g, label: 'Show files changed', icon: <FileDiffIcon size={16} />, shortcut: 'g f', run: () => navigate(prUrl(repo, number, 'files')) },
        ...(it0.myLastReview
          ? [{ id: 'tab-since', group: g, label: 'Show changes since my review', icon: <FileDiffIcon size={16} />, run: () => navigate(`${prUrl(repo, number, 'files')}?range=since_review`) }]
          : []),
        { id: 'tab-checks', group: g, label: 'Show checks', icon: <ChecklistIcon size={16} />, shortcut: 'g k', run: () => navigate(prUrl(repo, number, 'checks')) },
        { id: 'tab-commits', group: g, label: 'Show commits', icon: <GitCommitIcon size={16} />, run: () => navigate(prUrl(repo, number, 'commits')) },
        { id: 'github', group: g, label: 'Open on GitHub', icon: <LinkExternalIcon size={16} />, shortcut: 'o', run: () => window.open(it0.url, '_blank', 'noopener') },
        { id: 'copy-branch', group: g, label: `Copy branch name (${it0.headRefName})`, icon: <CopyIcon size={16} />, run: () => copy(it0.headRefName) },
        { id: 'copy-link', group: g, label: 'Copy link to the PR on GitHub', icon: <CopyIcon size={16} />, run: () => copy(it0.url) },
        { id: 'reload', group: g, label: 'Reload this PR', icon: <SyncIcon size={16} />, run: () => invalidate() },
        ...(inboxItem
          ? [
              { id: 'pin', group: g, label: inboxItem.triage.pinned ? 'Unpin from the inbox' : 'Pin to the top of the inbox', icon: <PinIcon size={16} />, run: () => triage.mutate({ item: inboxItem, patch: { pinned: !inboxItem.triage.pinned } }) },
              { id: 'mute', group: g, label: inboxItem.triage.muted ? 'Unmute' : 'Mute: hide it and stop notifications', icon: <BellSlashIcon size={16} />, run: () => triage.mutate({ item: inboxItem, patch: { muted: !inboxItem.triage.muted } }) },
              ...(inboxItem.triage.snoozed
                ? [{ id: 'wake', group: g, label: 'Wake from snooze', icon: <ClockIcon size={16} />, run: () => triage.mutate({ item: inboxItem, patch: { snooze: null } }) }]
                : inboxItem.state === 'OPEN'
                  ? snoozePresets().map((p, i) => ({
                      id: `snooze-${i}`,
                      group: g,
                      label: `Snooze ${p.label.charAt(0).toLowerCase()}${p.label.slice(1)}`,
                      icon: <ClockIcon size={16} />,
                      run: () => triage.mutate({ item: inboxItem, patch: { snooze: { until: snoozePresets()[i].until } } }),
                    }))
                  : []),
            ]
          : []),
      ]
    : [];
  usePaletteCommands(commands);

  const ctx = useMemo<PrCtx | null>(() => {
    if (!detail.data) return null;
    const c = claude.data;
    const stale = (sha: string | null | undefined) => !!sha && sha !== detail.data!.item.headSha;
    return {
      repo,
      number,
      detail: detail.data,
      drafts: drafts.data?.drafts ?? [],
      claude: c,
      findings: (c?.findings ?? []).filter((f) => f.status !== 'dismissed'),
      rereview: c?.rereview && !stale(c.rereview.headSha) ? c.rereview.json : null,
      anchors: anchors.data,
      ask,
      invalidate,
    };
  }, [detail.data, drafts.data, claude.data, anchors.data, repo, number, ask, invalidate]);

  if (detail.isLoading) {
    return (
      <div className="flex items-center justify-center gap-2 py-24 text-fg-muted">
        <Spinner /> Loading {repo}#{number}…
      </div>
    );
  }
  if (detail.error || !ctx) {
    return (
      <div className="max-w-[900px] mx-auto p-8">
        <ErrorBanner error={detail.error ?? 'Pull request not found'} />
        <Link to="/" className="inline-block mt-4 text-sm">
          ← Back to the inbox
        </Link>
      </div>
    );
  }

  const d = ctx.detail;
  const it = d.item;
  const commitCount = `${d.commits.length} commit${d.commits.length === 1 ? '' : 's'}`;
  const failing = d.checks.filter((c) => c.state === 'failure').length;
  const tabs: { id: Tab; label: string; icon: ReactNode; count?: number; tone?: string; countLabel?: string }[] = [
    { id: 'conversation', label: 'Conversation', icon: <CommentDiscussionIcon size={16} />, count: d.timeline.filter((t) => t.type === 'comment' || t.type === 'review').length },
    { id: 'commits', label: 'Commits', icon: <GitCommitIcon size={16} />, count: d.commits.length },
    // A red badge counts the failing checks, not all of them.
    failing
      ? { id: 'checks', label: 'Checks', icon: <ChecklistIcon size={16} />, count: failing, tone: '!bg-danger-emphasis !text-white', countLabel: `${failing} of ${d.checks.length} checks failing` }
      : { id: 'checks', label: 'Checks', icon: <ChecklistIcon size={16} />, count: d.checks.length, countLabel: `${d.checks.length} checks` },
    { id: 'files', label: 'Files changed', icon: <FileDiffIcon size={16} />, count: it.changedFiles },
  ];

  return (
    <PrContext.Provider value={ctx}>
      <div style={{ paddingRight: chatOpen ? 'var(--chat-push)' : undefined }} className="transition-[padding] duration-200">
        <div className={cx('mx-auto px-6 pt-5', tab === 'files' ? 'max-w-none' : 'max-w-[1280px]')}>
          <div className="flex items-start gap-x-4 gap-y-2 flex-wrap">
            <h1 className="text-[26px] leading-tight font-normal min-w-[min(100%,420px)] flex-1 break-words">
              <span className="font-semibold">{it.title}</span> <span className="text-fg-muted font-light">#{it.number}</span>
            </h1>
            <div className="flex items-center gap-2 shrink-0 pt-1">
              <button
                type="button"
                className={cx('btn', chatOpen ? 'btn-claude' : '')}
                onClick={() => setChatOpen((o) => !o)}
                aria-pressed={chatOpen}
                title="Chat with Claude about this PR (c)"
              >
                <SparkleFillIcon size={14} className="text-claude" /> Chat
              </button>
              <ReviewComposer />
              <a className="btn" href={it.url} target="_blank" rel="noreferrer" title="Open on GitHub (o)">
                <LinkExternalIcon size={14} /> GitHub
              </a>
            </div>
          </div>
          <div className="flex items-center gap-2 mt-2 pb-4 text-sm text-fg-muted flex-wrap">
            <PrStateBadge item={it} />
            <span>
              {/* The author may not be the one who merged it. */}
              {it.state === 'MERGED' ? `${commitCount} by ` : ''}
              <span className="font-semibold text-fg">{it.author.login}</span>
              {it.state === 'MERGED' ? ' merged into' : ` ${it.state === 'OPEN' ? 'wants' : 'wanted'} to merge ${commitCount} into`}
            </span>
            <BranchChip name={it.baseRefName} />
            <span>from</span>
            <BranchChip name={it.headRefName} />
            {it.isCrossRepository && <span className="chip text-attention bg-attention-bg">fork</span>}
          </div>

          {(startRun.error || triage.error) && <ErrorBanner error={startRun.error || triage.error} className="mb-3" />}
          <nav className="@container flex items-end gap-1 border-b border-line -mx-6 px-6 overflow-x-auto overflow-y-hidden [scrollbar-width:none]" aria-label="Pull request">
            {tabs.map((t) => (
              <Link
                key={t.id}
                to={prUrl(repo, number, t.id)}
                aria-current={tab === t.id ? 'page' : undefined}
                className={cx(
                  'relative flex items-center gap-2 h-11 px-3 text-sm whitespace-nowrap hover:no-underline rounded-t-md',
                  tab === t.id ? 'text-fg font-semibold' : 'text-fg-muted hover:text-fg',
                )}
              >
                {t.icon}
                {t.label}
                {t.count !== undefined && (
                  <span className={cx('counter', t.tone)} title={t.countLabel} aria-label={t.countLabel}>
                    {t.count}
                  </span>
                )}
                {tab === t.id && <span className="absolute left-2 right-2 bottom-0 h-0.5 rounded-full bg-severe" aria-hidden />}
              </Link>
            ))}
            <span className="ml-auto self-center text-xs text-fg-muted whitespace-nowrap hidden @min-[900px]:inline pb-1">
              <kbd>c</kbd> chat · <kbd>g</kbd> <kbd>f</kbd> files · <kbd>{MOD}K</kbd> actions · <kbd>?</kbd> keys
            </span>
          </nav>
        </div>

        {tab === 'files' ? (
          <Files />
        ) : (
          <div className="max-w-[1280px] mx-auto px-6 py-6 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_296px] gap-8 items-start">
            <div className="min-w-0">
              {tab === 'conversation' && <Conversation />}
              {tab === 'commits' && <Commits />}
              {tab === 'checks' && <Checks />}
            </div>
            <Sidebar />
          </div>
        )}
      </div>
      <ChatDrawer open={chatOpen} onClose={() => setChatOpen(false)} seed={seed} />
    </PrContext.Provider>
  );
}

export function BranchChip({ name }: { name: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="mono inline-flex items-center gap-1 px-1.5 h-6 rounded-md bg-accent-bg text-accent hover:underline max-w-[360px]"
      title={`Copy ${name}`}
      onClick={() => {
        navigator.clipboard?.writeText(name);
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      }}
    >
      <span className="truncate">{name}</span>
      {copied ? <span className="text-success">✓</span> : <CopyIcon size={12} className="opacity-60" />}
    </button>
  );
}
