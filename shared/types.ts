// Types shared by the server and the web app.

export type Section =
  | 'rereview'
  | 'needs_review'
  | 'mine_action'
  | 'ready_to_merge'
  | 'waiting_author'
  | 'approved_by_me'
  | 'mine_waiting'
  | 'other'
  | 'draft'
  | 'merged'
  | 'closed';

export const SECTION_ORDER: Section[] = [
  'rereview',
  'needs_review',
  'mine_action',
  'ready_to_merge',
  'waiting_author',
  'approved_by_me',
  'mine_waiting',
  'other',
  'draft',
  'merged',
  'closed',
];

export const SECTION_META: Record<Section, { label: string; hint: string }> = {
  rereview: { label: 'Re-review', hint: 'You reviewed; the author pushed, replied or re-requested since' },
  needs_review: { label: 'Needs your review', hint: 'Review requested from you or your team, not reviewed yet' },
  mine_action: { label: 'Your PRs: action needed', hint: 'Changes requested, failing checks, conflicts or new comments' },
  ready_to_merge: { label: 'Ready to merge', hint: 'Approved, checks green, no conflicts' },
  waiting_author: { label: 'Waiting on author', hint: 'You reviewed; nothing changed since' },
  approved_by_me: { label: 'Approved by you', hint: 'Your latest review is an approval' },
  mine_waiting: { label: 'Your PRs: waiting', hint: 'Your PRs waiting for reviews' },
  other: { label: 'Other open', hint: 'Not requested from you and not reviewed by you' },
  draft: { label: 'Drafts', hint: 'Draft pull requests' },
  merged: { label: 'Merged', hint: 'Merged in the last {days} days' },
  closed: { label: 'Closed', hint: 'Closed without merge in the last {days} days' },
};

export type Tone = 'accent' | 'success' | 'danger' | 'attention' | 'done' | 'neutral' | 'severe' | 'claude';

export interface Reason {
  kind: string;
  label: string;
  tone: Tone;
}

export type CiState = 'success' | 'failure' | 'pending' | 'neutral' | 'none';

export type ReviewState = 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED' | 'PENDING' | 'REQUESTED';

export interface Actor {
  login: string;
  avatarUrl: string;
  isBot?: boolean;
}

export interface ReviewerStatus extends Actor {
  state: ReviewState;
  isTeam?: boolean;
  isMe?: boolean;
  bot?: boolean; // review came from scheduled-pr-review marker
}

export interface MyThreadStats {
  total: number;
  resolved: number;
  outdated: number;
  replied: number;
  untouched: number;
}

export interface BotState {
  rounds: number;
  lastReviewedSha: string;
  postedFindings: number;
}

export interface PrListItem {
  id: string;
  repo: string; // owner/name
  /** The gh account this PR is seen through; "me" in its sections is this account. */
  account: string;
  number: number;
  title: string;
  url: string;
  author: Actor;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  isDraft: boolean;
  isCrossRepository: boolean;
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  headRefName: string;
  baseRefName: string;
  headSha: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  commentsCount: number;
  labels: { name: string; color: string }[];
  ci: CiState;
  ciCounts: { success: number; failure: number; pending: number; neutral: number; total: number };
  reviewDecision: string | null;
  mergeable: string | null;
  mergeStateStatus: string | null;
  reviewers: ReviewerStatus[];
  unresolvedThreads: number;
  totalThreads: number;
  myThreads: MyThreadStats;
  viewerIsAuthor: boolean;
  requestedFromMe: boolean;
  /** Requested by name, not only through a team. */
  requestedDirectly: boolean;
  headCommittedAt: string | null;
  /** From someone with write access, on a branch of this repository. */
  authorCanBeTrusted: boolean;
  myLastReview: { state: ReviewState; submittedAt: string; commitOid: string | null } | null;
  newCommitsSinceMyReview: number;
  mergeCommitsSinceMyReview: number;
  forcePushedSinceMyReview: boolean;
  section: Section;
  reasons: Reason[];
  bot: BotState | null;
  unread: boolean;
  seenAt: string | null;
  summary?: { oneLiner: string; risk: string } | null;
  /** What Claude has ready for the current commit; null when nothing is. */
  prepared?: Prepared | null;
  /** For PRs waiting on the viewer (needs review, re-review): since when. */
  waitingSince: string | null;
  triage: Triage;
}

export interface Prepared {
  /** The review of the current commit, without dismissed and fixed findings. */
  findings: { P0: number; P1: number; P2: number; P3: number } | null;
  /** The re-review brief for the current commit. */
  brief: { addressed: number; comments: number; newConcerns: number } | null;
  /** Claude works on this PR right now (chat left out). */
  running: boolean;
}

/** The viewer's own sorting of a PR in the inbox; kept locally, never sent to GitHub. */
export interface Triage {
  pinned: boolean;
  muted: boolean;
  /** Hidden until `snoozedUntil` (or for good when null) or until the PR changes. */
  snoozed: boolean;
  snoozedAt: string | null;
  snoozedUntil: string | null;
  /** A snooze ended because the PR changed or the time passed, and the PR wasn't opened since. */
  woke: boolean;
}

export const NO_TRIAGE: Triage = { pinned: false, muted: false, snoozed: false, snoozedAt: null, snoozedUntil: null, woke: false };

export interface InboxResponse {
  /** The active gh account. */
  viewer: Actor;
  accounts: AccountStatus[];
  repos: RepoStatus[];
  items: PrListItem[];
  fetchedAt: string;
  /** The lowest remaining GitHub API budget across accounts. */
  rateLimit: { remaining: number; limit: number; resetAt: string } | null;
}

/** One page of merged or closed PRs of any age, last updated first. */
export interface HistoryPage {
  /** May include PRs the inbox already shows. */
  items: PrListItem[];
  /** Pass it back for the next page; null when everything is loaded. */
  next: string | null;
  /** Repositories or accounts that could not be read this time. The next page tries them again. */
  errors: string[];
}

export interface AccountStatus {
  login: string;
  avatarUrl: string;
  active: boolean;
  /** Its inbox includes every open PR that involves it, across all repositories it can see. */
  involved: boolean;
  error?: string;
  rateLimit: { remaining: number; limit: number; resetAt: string } | null;
}

export interface RepoStatus {
  fullName: string;
  localPath: string | null;
  account: string | null;
  error?: string;
  fetchedAt?: string;
}

// ---------- PR detail ----------

export interface ThreadComment {
  id: string;
  databaseId: number;
  author: Actor | null;
  body: string;
  bodyHTML: string;
  createdAt: string;
  diffHunk: string;
  url: string;
  isMe: boolean;
  /** It is the viewer's own and GitHub lets them change it (not in a locked conversation, say). */
  canEdit: boolean;
  bot: boolean;
}

export interface ReviewThread {
  id: string;
  isResolved: boolean;
  isOutdated: boolean;
  path: string;
  line: number | null;
  startLine: number | null;
  originalLine: number | null;
  diffSide: 'LEFT' | 'RIGHT';
  subjectType: 'LINE' | 'FILE';
  viewerCanResolve: boolean;
  viewerCanUnresolve: boolean;
  viewerCanReply: boolean;
  comments: ThreadComment[];
  startedByMe: boolean;
}

export type TimelineItem =
  | { type: 'comment'; id: string; author: Actor | null; bodyHTML: string; body: string; createdAt: string; url: string; isMe: boolean; canEdit: boolean; bot: boolean }
  | { type: 'review'; id: string; author: Actor | null; state: ReviewState; bodyHTML: string; body: string; createdAt: string; url: string; commitOid: string | null; threadIds: string[]; isMe: boolean; canEdit: boolean; bot: boolean }
  | { type: 'commits'; id: string; createdAt: string; commits: { oid: string; messageHeadline: string; author: string | null; isMerge: boolean }[] }
  | { type: 'force_push'; id: string; createdAt: string; actor: string | null; before: string | null; after: string | null }
  | { type: 'review_requested'; id: string; createdAt: string; actor: string | null; reviewer: string | null }
  | { type: 'event'; id: string; createdAt: string; actor: string | null; text: string; icon: string };

export interface CheckItem {
  id: string;
  kind: 'check' | 'status';
  name: string;
  workflow: string | null;
  app: string | null;
  status: string; // QUEUED / IN_PROGRESS / COMPLETED or status state
  conclusion: string | null;
  state: CiState;
  url: string | null;
  startedAt: string | null;
  completedAt: string | null;
  jobId: number | null; // GitHub Actions job id (check run databaseId)
  description: string | null;
}

export interface CommitItem {
  oid: string;
  messageHeadline: string;
  messageBody: string;
  committedDate: string;
  author: { name: string | null; login: string | null; avatarUrl: string | null };
  isMerge: boolean;
  ci: CiState;
  sinceMyReview: boolean;
}

export interface PrFileMeta {
  path: string;
  additions: number;
  deletions: number;
  changeType: string;
  viewerViewedState: 'VIEWED' | 'UNVIEWED' | 'DISMISSED';
}

export interface PrDetail {
  item: PrListItem;
  nodeId: string;
  body: string;
  bodyHTML: string;
  baseSha: string;
  timeline: TimelineItem[];
  threads: ReviewThread[];
  commits: CommitItem[];
  checks: CheckItem[];
  files: PrFileMeta[];
  closingIssues: { number: number; title: string; url: string; state: string }[];
  viewer: Actor;
  myLastReviewedSha: string | null;
  authorCanBeTrusted: boolean;
  botFindings: { key: string; severity: string; posted: boolean }[];
}

export interface DiffFile {
  path: string;
  previousPath: string | null;
  status: string; // added, removed, modified, renamed, copied, changed, unchanged
  additions: number;
  deletions: number;
  patch: string | null; // unified diff hunks (no file header)
  sha: string | null;
  /** Something to know about this file's diff, e.g. that the base branch changed it too. */
  note?: string;
}

export interface DiffResponse {
  range: 'all' | 'since_review' | 'commit';
  base: string;
  head: string;
  files: DiffFile[];
  warning?: string;
  /** Since-review diff after a force push: the PR's own changes then versus now. */
  interdiff?: boolean;
  // For partial ranges: path -> sorted list of RIGHT-side lines that exist in the full PR diff
  anchorable?: Record<string, { right: number[]; left: number[] }>;
}

export interface Draft {
  id: string;
  repo: string;
  number: number;
  path: string | null; // null -> goes into the review body
  line: number | null;
  startLine: number | null;
  side: 'LEFT' | 'RIGHT';
  body: string;
  source: 'me' | 'claude';
  findingId: string | null;
  createdAt: string;
  /** The comment's id in the viewer's pending review on GitHub; null while it exists only here. */
  ghCommentId: string | null;
  /** Why the draft could not be put into the pending review on GitHub. */
  syncError: string | null;
}

export interface DraftsResponse {
  drafts: Draft[];
  body: string;
  /** The viewer's pending review on GitHub, when drafts are kept in sync with it. */
  pending: { enabled: boolean; reviewId: string | null; error: string | null };
}

// ---------- Claude ----------

export type ClaudeKind = 'review' | 'summary' | 'rereview' | 'chat' | 'ci';
export type RunStatus = 'running' | 'done' | 'error' | 'cancelled';

export interface ClaudeEvent {
  t: number; // ms since run start
  kind: 'init' | 'text' | 'tool' | 'tool_result' | 'subagent' | 'status' | 'error' | 'result' | 'delta';
  text: string;
  detail?: string;
}

export interface ClaudeRun {
  id: string;
  repo: string;
  number: number;
  kind: ClaudeKind;
  mode: string | null;
  headSha: string | null;
  status: RunStatus;
  startedAt: string;
  finishedAt: string | null;
  sessionId: string | null;
  costUsd: number | null;
  durationMs: number | null;
  error: string | null;
  result: unknown;
  reportMd: string | null;
  /** Model Claude ran with (its real name once started), null for the Claude Code default. */
  model: string | null;
  effort: string | null;
  /** Started by the server (automatic reviews), not by a click. */
  automatic: boolean;
}

export type Severity = 'P0' | 'P1' | 'P2' | 'P3';

export interface Finding {
  id: string;
  runId: string;
  idx: number;
  severity: Severity;
  title: string;
  path: string | null;
  line: number | null;
  startLine: number | null;
  side: 'LEFT' | 'RIGHT';
  symbol: string | null;
  axis: string;
  evidence: string;
  impact: string;
  recommendation: string;
  confidence: string;
  suggestedComment: string;
  /** Replacement code for lines startLine..line on the RIGHT side, posted as a GitHub suggestion. */
  suggestion: string | null;
  /**
   * accepted: drafted into the pending review; posted: submitted to GitHub with a review;
   * fixed: a later review found the problem gone.
   */
  status: 'open' | 'accepted' | 'dismissed' | 'posted' | 'fixed';
}

export interface PrSummary {
  oneLiner: string;
  summary: string[];
  risk: 'low' | 'medium' | 'high';
  areas: string[];
  reviewFocus: string[];
}

export interface RereviewBrief {
  whatChanged: string[];
  comments: { threadId: string; status: 'addressed' | 'partial' | 'not_addressed' | 'unclear'; note: string }[];
  newConcerns: string[];
}

export interface ReviewResult {
  verdict: 'Ready' | 'Needs changes' | 'Blocked' | 'Unverified';
  summary: string;
  reportMarkdown: string;
  findings: {
    severity: Severity;
    title: string;
    file: string | null;
    line: number | null;
    startLine: number | null;
    side: 'LEFT' | 'RIGHT';
    symbol: string | null;
    axis: string;
    evidence: string;
    impact: string;
    recommendation: string;
    confidence: string;
    suggestedComment: string;
    suggestion?: string | null;
  }[];
  /** What became of the findings of earlier reviews that were still open. */
  earlier?: { id: string; state: 'fixed' | 'open' | 'unclear'; line: number | null; startLine: number | null }[];
}

export interface CiAnalysis {
  verdict: 'caused_by_pr' | 'flaky' | 'infrastructure' | 'unrelated' | 'unclear';
  summary: string;
  cause: string;
  evidence: string[];
  fix: string;
  locations: { path: string; line: number | null }[];
}

export interface CiAnalysisEntry {
  /** "job:<id>" for a GitHub Actions job, "check:<name>" otherwise. */
  key: string;
  checkName: string;
  headSha: string;
  createdAt: string;
  json: CiAnalysis;
}

export interface SpendReport {
  days: number;
  since: string;
  total: { costUsd: number; runs: number; durationMs: number };
  byDay: { day: string; costUsd: number; runs: number }[];
  byKind: { kind: ClaudeKind; costUsd: number; runs: number }[];
  byModel: { model: string | null; costUsd: number; runs: number }[];
  topPrs: { repo: string; number: number; costUsd: number; runs: number; title: string | null }[];
  /** Runs that finished without a cost (cancelled before Claude answered, or an old CLI). */
  unpriced: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  runId: string | null;
  /** For answers: the model and effort that wrote them. */
  model?: string | null;
  effort?: string | null;
}

export interface Settings {
  pollSeconds: number;
  treatBotAsAutomated: boolean;
  botMarker: string;
  projectRoots: string[];
  claudeModelReview: string;
  claudeModelSummary: string;
  claudeModelChat: string;
  claudeEffortReview: string;
  claudeEffortSummary: string;
  claudeEffortChat: string;
  notifications: boolean;
  recentDays: number;
  /** gh accounts whose inbox includes every open PR that involves them, across all their repositories. */
  involvedAccounts: string[];
  /** Keep drafts in the viewer's pending review on GitHub, so they show on github.com too. */
  syncPendingReview: boolean;
  /** Notify from the server through the operating system, so it works with no tab open. */
  nativeNotifications: boolean;
  savedFilters: { name: string; query: string }[];
  /** Let the server prepare PRs that wait for the viewer: summary or brief, and a quick review. */
  autoReview: boolean;
  /** No automatic run starts once the day's automatic runs have cost this much. */
  autoDailyLimitUsd: number;
}

export type AutoKind = 'summary' | 'rereview' | 'review';

export interface AutoPr {
  repo: string;
  number: number;
  title: string;
}

/** What automatic reviews are doing, for Settings. */
export interface AutoStatus {
  on: boolean;
  spentTodayUsd: number;
  limitUsd: number;
  current: (AutoPr & { kind: AutoKind; runId: string }) | null;
  /** Ready to run, in this order. */
  queued: (AutoPr & { kind: AutoKind })[];
  /** Will run later, and what they wait for. */
  waiting: (AutoPr & { reason: string })[];
  /** Will not run by themselves, and why. */
  byHand: (AutoPr & { reason: string })[];
  /** Why nothing starts right now although it is on: a pause, or Claude is signed out. */
  stopped: { reason: string; until: string | null } | null;
  /** When the inbox was last read for this; null until the first time. */
  checkedAt: string | null;
}

export interface ClaudeStatus {
  installed: boolean;
  version: string | null;
  loggedIn: boolean;
  authMethod: string | null;
  message: string | null;
}
