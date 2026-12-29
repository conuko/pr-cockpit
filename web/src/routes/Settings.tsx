import { BellIcon, PersonIcon, RepoIcon, SparkleFillIcon, TrashIcon } from '@primer/octicons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState, type ReactNode } from 'react';
import type { AutoKind, AutoPr, Settings } from '../../../shared/types';
import { Avatar, ErrorBanner, Spinner } from '../components/ui';
import { ModelPicker } from '../components/ModelPicker';
import { CHOICE_KEYS } from '../../../shared/claude';
import { api } from '../lib/api';
import { notificationsSupported, requestNotifications } from '../lib/notify';
import { Link, prUrl } from '../lib/router';
import { timeAgo } from '../lib/time';

export function SettingsPage() {
  const qc = useQueryClient();
  const repos = useQuery({ queryKey: ['repos'], queryFn: api.repos });
  const settings = useQuery({ queryKey: ['settings'], queryFn: api.settings });
  const claude = useQuery({ queryKey: ['claude-status'], queryFn: () => api.claudeStatus() });
  const accounts = useQuery({ queryKey: ['accounts'], queryFn: api.accounts });
  const usesToken = accounts.data?.some((a) => a.login === 'GITHUB_TOKEN');
  const inbox = useQuery({ queryKey: ['inbox'], queryFn: () => api.inbox(), enabled: false });
  const avatarOf = new Map((inbox.data?.accounts ?? []).map((a) => [a.login, a.avatarUrl]));
  const [newRepo, setNewRepo] = useState('');
  const [newRepoAccount, setNewRepoAccount] = useState('');
  const [draft, setDraft] = useState<Settings | null>(null);
  const [perm, setPerm] = useState(notificationsSupported() ? Notification.permission : 'unsupported');

  useEffect(() => {
    if (settings.data) setDraft(settings.data);
  }, [settings.data]);

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['repos'] });
    qc.invalidateQueries({ queryKey: ['inbox'] });
  };
  const add = useMutation({
    mutationFn: (name: string) => api.addRepo(name, newRepoAccount),
    onSuccess: () => {
      setNewRepo('');
      invalidate();
    },
  });
  const remove = useMutation({ mutationFn: (name: string) => api.removeRepo(name), onSuccess: invalidate });
  const setPath = useMutation({ mutationFn: ({ name, path }: { name: string; path: string | null }) => api.setRepoPath(name, path), onSuccess: invalidate });
  const detect = useMutation({ mutationFn: (name: string) => api.detectRepoPath(name), onSuccess: invalidate });
  const setAccount = useMutation({
    mutationFn: ({ name, account }: { name: string; account: string }) => api.setRepoAccount(name, account),
    onSuccess: invalidate,
  });
  const save = useMutation({
    mutationFn: (s: Partial<Settings>) => api.saveSettings(s),
    onSuccess: (s) => {
      qc.setQueryData(['settings'], s);
      qc.invalidateQueries({ queryKey: ['inbox'] });
      qc.invalidateQueries({ queryKey: ['auto-status'] });
    },
  });

  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setDraft((d) => (d ? { ...d, [k]: v } : d));
  const dirty = draft && settings.data && JSON.stringify(draft) !== JSON.stringify(settings.data);

  return (
    <div className="max-w-[900px] mx-auto px-4 sm:px-6 py-8 flex flex-col gap-8">
      <h1 className="text-2xl font-semibold">Settings</h1>

      <Section
        title="GitHub accounts"
        icon={<PersonIcon size={16} />}
        description="Accounts signed in with the GitHub CLI. Each repository is read, and reviewed, with its own account, so several accounts work side by side."
      >
        <ErrorBanner error={accounts.error} className="mb-3" />
        <div className="box divide-y divide-line-muted">
          {accounts.data?.map((a) => (
            <label key={a.login} className="px-4 py-3 flex flex-wrap items-center gap-3 cursor-pointer">
              <Avatar src={avatarOf.get(a.login)} login={a.login} size={24} />
              <span className="font-semibold text-sm">{a.login}</span>
              {a.active && !usesToken && <span className="chip text-fg-muted bg-neutral">active in gh</span>}
              <span className="ml-auto flex items-center gap-2 text-sm">
                <span className="text-fg-muted">Show every open PR that involves me, from all repositories</span>
                <input
                  type="checkbox"
                  checked={draft?.involvedAccounts.includes(a.login) ?? false}
                  disabled={!draft}
                  onChange={(e) =>
                    draft &&
                    set(
                      'involvedAccounts',
                      e.target.checked ? [...draft.involvedAccounts, a.login] : draft.involvedAccounts.filter((x) => x !== a.login),
                    )
                  }
                />
              </span>
            </label>
          ))}
          {accounts.isLoading && <Loading>Reading your GitHub accounts…</Loading>}
          {accounts.data?.length === 0 && (
            <div className="px-4 py-3 text-sm text-fg-muted">
              No account signed in. Install the <a href="https://cli.github.com" target="_blank" rel="noreferrer">GitHub CLI</a> (2.81.0 or newer) and run <code>gh auth login</code>.
            </div>
          )}
        </div>
        <p className="mt-2 text-xs text-fg-muted">
          "Involves me" means PRs you opened, were asked to review (directly or through a team), reviewed, commented on or were mentioned in.{' '}
          {usesToken ? (
            <>The server was started with <code>GITHUB_TOKEN</code>, so it uses only that token and ignores the GitHub CLI.</>
          ) : (
            <>To add an account, run <code>gh auth login</code> in a terminal, then reload this page.</>
          )}
        </p>
      </Section>

      <Section title="Repositories" icon={<RepoIcon size={16} />} description="Every open pull request in these repositories shows in the inbox. The local clone is used for Claude reviews and chat.">
        <form
          className="flex flex-wrap gap-2 mb-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (newRepo.trim()) add.mutate(newRepo.trim());
          }}
        >
          <label className="flex-1 min-w-[240px]">
            <span className="sr-only">Repository</span>
            <input className="input w-full mono" placeholder="owner/name or https://github.com/owner/name" value={newRepo} onChange={(e) => setNewRepo(e.target.value)} />
          </label>
          {(accounts.data?.length ?? 0) > 1 && (
            <label>
              <span className="sr-only">Account for the new repository</span>
              <select className="input !h-8" value={newRepoAccount} onChange={(e) => setNewRepoAccount(e.target.value)}>
                <option value="">Any account that can read it</option>
                {accounts.data?.map((a) => (
                  <option key={a.login} value={a.login}>
                    {a.login}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button className="btn btn-md btn-primary" type="submit" disabled={add.isPending || !newRepo.trim()}>
            {add.isPending ? <Spinner size={14} /> : null} Add repository
          </button>
        </form>
        <ErrorBanner error={repos.error || add.error || remove.error || setPath.error || detect.error || setAccount.error} className="mb-3" />
        <div className="box divide-y divide-line-muted">
          {repos.isLoading && <Loading>Loading repositories…</Loading>}
          {repos.data?.length === 0 && <div className="px-4 py-3 text-sm text-fg-muted">No repositories yet.</div>}
          {repos.data?.map((r) => (
            <RepoRow
              key={r.full_name}
              name={r.full_name}
              localPath={r.local_path}
              account={r.account}
              accounts={(accounts.data ?? []).map((a) => a.login)}
              onAccount={(account) => setAccount.mutate({ name: r.full_name, account })}
              onSave={(path) => setPath.mutate({ name: r.full_name, path })}
              onDetect={() => detect.mutate(r.full_name)}
              onRemove={() => {
                if (window.confirm(`Remove ${r.full_name} from the cockpit? Your drafts and Claude runs stay stored.`)) remove.mutate(r.full_name);
              }}
              detecting={detect.isPending && detect.variables === r.full_name}
            />
          ))}
        </div>
      </Section>

      <ErrorBanner error={settings.error} />
      {!draft && settings.isLoading && <Loading>Loading settings…</Loading>}
      {draft && (
        <>
          <Section title="Inbox" icon={<BellIcon size={16} />}>
            <Field label="Poll interval (seconds)" hint="A cheap change check runs this often; only changed PRs are fetched in full.">
              {(id) => <input {...id} type="number" min={30} max={900} className="input w-28" value={draft.pollSeconds} onChange={(e) => set('pollSeconds', Number(e.target.value))} />}
            </Field>
            <Field label="Merged / closed history (days)" hint="What the inbox keeps up to date by itself. Older PRs load with the button under Merged and Closed.">
              {(id) => <input {...id} type="number" min={1} max={60} className="input w-28" value={draft.recentDays} onChange={(e) => set('recentDays', Number(e.target.value))} />}
            </Field>
            <Field
              label="Treat marked comments as automated"
              hint="For a script or scheduled agent that reviews from your account: its reviews don't count as yours, so the PR still shows as needing your review."
            >
              {(id) => <input {...id} type="checkbox" checked={draft.treatBotAsAutomated} onChange={(e) => set('treatBotAsAutomated', e.target.checked)} />}
            </Field>
            <Field label="Bot marker" hint="The text such an automated review contains, for example a hidden HTML comment.">
              {(id) => <input {...id} className="input w-full max-w-80 mono" value={draft.botMarker} onChange={(e) => set('botMarker', e.target.value)} />}
            </Field>
            <Field label="Project roots" hint="Folders searched for local clones (one per line).">
              {(id) => (
                <textarea
                  {...id}
                  className="textarea mono !min-h-0"
                  rows={3}
                  value={draft.projectRoots.join('\n')}
                  // Kept as typed, blank lines included: cleaned when saved.
                  onChange={(e) => set('projectRoots', e.target.value.split('\n'))}
                />
              )}
            </Field>
            <Field label="Browser notifications" hint="New review requests, PRs ready for re-review, and changes requested on your PRs, while a PR Cockpit tab is open.">
              {(id) => (
              <div className="flex flex-wrap items-center gap-3">
                <input {...id} type="checkbox" checked={draft.notifications} onChange={(e) => set('notifications', e.target.checked)} />
                {perm === 'default' && (
                  <button type="button" className="btn" onClick={async () => setPerm(await requestNotifications())}>
                    Allow browser notifications
                  </button>
                )}
                {perm === 'denied' && <span className="text-xs text-attention">Blocked in the browser settings for this site.</span>}
              </div>
              )}
            </Field>
            <Field
              label="System notifications"
              hint="The same notifications from the server, through macOS Notification Center (notify-send on Linux), with no tab open. Replaces the browser ones while on."
            >
              {(id) => <input {...id} type="checkbox" checked={draft.nativeNotifications} onChange={(e) => set('nativeNotifications', e.target.checked)} />}
            </Field>
            <Field
              label="Keep drafts in your pending review on GitHub"
              hint="Pending comments are also saved as your pending review on github.com, so you see them there, and comments you start there show up here. Only you see a pending review until you submit it."
            >
              {(id) => <input {...id} type="checkbox" checked={draft.syncPendingReview} onChange={(e) => set('syncPendingReview', e.target.checked)} />}
            </Field>
          </Section>

          <Section
            title="Claude"
            icon={<SparkleFillIcon size={16} className="text-claude" />}
            description="Runs your local Claude Code CLI. These are the defaults; changing the model next to a Claude button changes them too. Default uses Claude Code's own choice."
          >
            <div className="mb-3 text-sm">
              {claude.data ? (
                claude.data.loggedIn ? (
                  <span className="text-success">Claude Code {claude.data.version} is signed in ({claude.data.authMethod}).</span>
                ) : (
                  <span className="text-attention">{claude.data.message}</span>
                )
              ) : claude.error ? (
                <ErrorBanner error={claude.error} />
              ) : (
                <Spinner size={14} />
              )}
            </div>
            {(
              [
                ['review', 'Review with Claude', 'Quick and full reviews. Higher effort finds more, but takes longer.'],
                ['summary', 'Summaries & re-review briefs', 'Summarize and Since my review.'],
                ['chat', 'Chat', 'The chat panel and every Ask Claude button: files, lines, threads, findings and failed checks.'],
              ] as const
            ).map(([feature, label, hint]) => {
              const k = CHOICE_KEYS[feature];
              return (
                <Field key={feature} label={label} hint={hint}>
                  <ModelPicker
                    bordered
                    label={`Model for ${label.toLowerCase()}`}
                    value={{ model: draft[k.model], effort: draft[k.effort] }}
                    onChange={(c) => setDraft((d) => (d ? { ...d, [k.model]: c.model, [k.effort]: c.effort } : d))}
                  />
                </Field>
              );
            })}
          </Section>

          <Section
            title="Automatic reviews"
            icon={<SparkleFillIcon size={16} className="text-claude" />}
            description="Claude prepares PRs while this server runs: a summary and a quick review when your review is requested by name, and a re-review brief and a review of what changed when a PR you reviewed gets new commits. It starts 30 minutes after the last push, once CI is done. Nothing is posted to GitHub."
          >
            <Field label="Prepare PRs automatically" hint="Uses the models above, and your Claude plan or API credits like any other run.">
              {(id) => <input {...id} type="checkbox" checked={draft.autoReview} onChange={(e) => set('autoReview', e.target.checked)} />}
            </Field>
            <Field label="Daily limit (US dollars)" hint="No automatic run starts after this. The last one can go over it, because a run's cost is only known at its end.">
              {(id) => <input {...id} type="number" min={1} max={100} className="input w-28" value={draft.autoDailyLimitUsd} onChange={(e) => set('autoDailyLimitUsd', Number(e.target.value))} />}
            </Field>
            {settings.data?.autoReview && <AutoReviewStatus />}
          </Section>

          <div className="sticky bottom-0 py-3 bg-canvas border-t border-line-muted flex items-center gap-3">
            <button type="button" className="btn btn-md btn-primary" disabled={!dirty || save.isPending} onClick={() => draft && save.mutate({ ...draft, projectRoots: draft.projectRoots.map((r) => r.trim()).filter(Boolean) })}>
              {save.isPending && <Spinner size={14} />} Save settings
            </button>
            {save.isSuccess && !dirty && <span className="text-sm text-success">Saved.</span>}
            <ErrorBanner error={save.error} />
          </div>
        </>
      )}
    </div>
  );
}

const AUTO_LABEL: Record<AutoKind, string> = { summary: 'summary', rereview: 're-review brief', review: 'review' };

/** What automatic reviews are doing now, and why a PR has none yet. */
function AutoReviewStatus() {
  const status = useQuery({ queryKey: ['auto-status'], queryFn: api.autoStatus, refetchInterval: 10_000 });
  const s = status.data;
  if (!s) return status.error ? <ErrorBanner error={status.error} /> : <Loading>Reading the status…</Loading>;
  const atLimit = s.spentTodayUsd >= s.limitUsd;
  const line = (p: AutoPr, note: string) => (
    <li key={`${p.repo}#${p.number} ${note}`} className="px-4 py-2 flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-sm">
      <Link to={prUrl(p.repo, p.number)} className="min-w-0 truncate max-w-full">
        <span className="mono text-xs text-fg-muted">
          {p.repo.split('/')[1]}#{p.number}
        </span>{' '}
        {p.title}
      </Link>
      <span className="ml-auto text-xs text-fg-muted">{note}</span>
    </li>
  );
  return (
    <div className="box mt-2">
      <p className="px-4 py-2.5 text-sm" role="status">
        <span className="font-semibold">
          ${s.spentTodayUsd.toFixed(2)} of ${s.limitUsd} today
        </span>
        {s.stopped ? (
          <span className="text-attention">
            {' '}
            · {s.stopped.until ? `paused, goes on ${timeAgo(s.stopped.until)}: ` : ''}
            {s.stopped.reason}
          </span>
        ) : atLimit ? (
          <span className="text-attention"> · daily limit reached, goes on tomorrow</span>
        ) : !s.checkedAt ? (
          <span className="text-fg-muted"> · starts when the inbox is read next</span>
        ) : (
          !s.current && !s.queued.length && !s.waiting.length && <span className="text-fg-muted"> · everything that waits for you is prepared</span>
        )}
      </p>
      {(s.current || s.queued.length > 0 || s.waiting.length > 0 || s.byHand.length > 0) && (
        <ul className="border-t border-line-muted divide-y divide-line-muted">
          {s.current && line(s.current, `${AUTO_LABEL[s.current.kind]} is running`)}
          {s.queued.filter((q) => !(s.current && q.repo === s.current.repo && q.number === s.current.number && q.kind === s.current.kind)).map((q) => line(q, `${AUTO_LABEL[q.kind]} queued`))}
          {s.waiting.map((w) => line(w, w.reason))}
          {s.byHand.map((w) => line(w, `start it yourself · ${w.reason}`))}
        </ul>
      )}
    </div>
  );
}

function Section({ title, icon, description, children }: { title: string; icon?: ReactNode; description?: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="flex items-center gap-2 text-lg font-semibold pb-2 mb-3 border-b border-line-muted">
        {icon}
        {title}
      </h2>
      {description && <p className="text-sm text-fg-muted mb-3">{description}</p>}
      {children}
    </section>
  );
}

function Loading({ children }: { children: ReactNode }) {
  return (
    <div className="px-4 py-3 text-sm text-fg-muted flex items-center gap-2" role="status">
      <Spinner size={14} /> {children}
    </div>
  );
}

type ControlProps = { id: string; 'aria-describedby'?: string };

/** A setting: pass a function to get the props that tie its control to the label and hint. */
function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode | ((control: ControlProps) => ReactNode) }) {
  const id = useId();
  const hintId = `${id}-hint`;
  const control = typeof children === 'function';
  return (
    <div className="grid grid-cols-1 sm:grid-cols-[260px_minmax(0,1fr)] gap-x-4 gap-y-2 py-2.5 items-start">
      <div>
        {control ? (
          <label htmlFor={id} className="text-sm font-medium">
            {label}
          </label>
        ) : (
          <div className="text-sm font-medium">{label}</div>
        )}
        {hint && (
          <div id={hintId} className="text-xs text-fg-muted mt-0.5">
            {hint}
          </div>
        )}
      </div>
      <div className="pt-0.5 min-w-0">{control ? children({ id, 'aria-describedby': hint ? hintId : undefined }) : children}</div>
    </div>
  );
}

function RepoRow({
  name,
  localPath,
  account,
  accounts,
  onAccount,
  onSave,
  onDetect,
  onRemove,
  detecting,
}: {
  name: string;
  localPath: string | null;
  account: string | null;
  accounts: string[];
  onAccount: (a: string) => void;
  onSave: (p: string | null) => void;
  onDetect: () => void;
  onRemove: () => void;
  detecting: boolean;
}) {
  const [path, setPath] = useState(localPath ?? '');
  useEffect(() => setPath(localPath ?? ''), [localPath]);
  return (
    <div className="px-4 py-3 flex flex-wrap items-center gap-3">
      <RepoIcon size={16} className="text-fg-muted" />
      <a href={`https://github.com/${name}`} target="_blank" rel="noreferrer" className="font-semibold text-sm w-60 truncate">
        {name}
      </a>
      {accounts.length > 1 && (
        <label>
          <span className="sr-only">GitHub account for {name}</span>
          <select className="input !h-8 !text-xs" value={account ?? ''} onChange={(e) => e.target.value && onAccount(e.target.value)}>
            {!account && <option value="">No account</option>}
            {accounts.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="flex-1 min-w-[220px]">
        <span className="sr-only">Local clone of {name}</span>
        <input className="input w-full mono !text-xs" placeholder="Local clone path (auto-detected)" value={path} onChange={(e) => setPath(e.target.value)} onBlur={() => path !== (localPath ?? '') && onSave(path || null)} />
      </label>
      <button type="button" className="btn" onClick={onDetect} disabled={detecting}>
        {detecting && <Spinner size={12} />} Detect
      </button>
      <button type="button" className="btn btn-danger btn-icon" onClick={onRemove} aria-label={`Remove ${name}`}>
        <TrashIcon size={14} />
      </button>
    </div>
  );
}
