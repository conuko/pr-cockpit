import type { ClaudeChoice, ClaudeModelOption } from '../../../shared/claude';
import type {
  AutoStatus,
  ChatMessage,
  CiAnalysisEntry,
  ClaudeRun,
  ClaudeStatus,
  DiffResponse,
  Draft,
  DraftsResponse,
  Finding,
  HistoryPage,
  InboxResponse,
  PrDetail,
  PrSummary,
  RereviewBrief,
  Settings,
  SpendReport,
} from '../../../shared/types';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(method !== 'GET' ? { 'x-cockpit': '1' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }).catch(() => {
    throw new ApiError("Can't reach the PR Cockpit server. Is it still running?", 0);
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const msg = (data as { error?: string })?.error ?? (typeof data === 'string' ? data : res.statusText);
    throw new ApiError(msg || `HTTP ${res.status}`, res.status);
  }
  return data as T;
}

export const get = <T>(p: string) => request<T>('GET', p);
export const post = <T>(p: string, b: unknown = {}) => request<T>('POST', p, b);
export const put = <T>(p: string, b: unknown = {}) => request<T>('PUT', p, b);
export const del = <T>(p: string) => request<T>('DELETE', p);

export const prPath = (repo: string, number: number) => `/pr/${repo}/${number}`;

export interface ClaudeOverview {
  runs: ClaudeRun[];
  activeReview: string | null;
  summary: { json: PrSummary; headSha: string; createdAt: string } | null;
  rereview: { json: RereviewBrief; headSha: string; baseSha: string; createdAt: string } | null;
  findings: Finding[];
  findingsRun: ClaudeRun | null;
  ci: CiAnalysisEntry[];
}

export const api = {
  inbox: (force = false) => get<InboxResponse>(`/inbox${force ? '?force=1' : ''}`),
  history: (q: { state: 'merged' | 'closed'; repo?: string | null; account?: string | null; cursor?: string | null }) =>
    get<HistoryPage>(`/inbox/history?${new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => !!e[1])).toString()}`),
  settings: () => get<Settings>('/settings'),
  saveSettings: (s: Partial<Settings>) => put<Settings>('/settings', s),
  accounts: () => get<{ login: string; active: boolean }[]>('/accounts'),
  repos: () => get<{ full_name: string; local_path: string | null; added_at: string; account: string | null }[]>('/repos'),
  addRepo: (fullName: string, account?: string) => post('/repos', { fullName, account: account || undefined }),
  setRepoAccount: (fullName: string, account: string) => put(`/repos/${fullName}`, { account }),
  removeRepo: (fullName: string) => del(`/repos/${fullName}`),
  setRepoPath: (fullName: string, localPath: string | null) => put(`/repos/${fullName}`, { localPath }),
  detectRepoPath: (fullName: string) => post<{ localPath: string | null }>(`/repos/${fullName}/detect`),
  pr: (repo: string, n: number) => get<PrDetail>(prPath(repo, n)),
  seen: (repo: string, n: number, headSha: string) => post(`${prPath(repo, n)}/seen`, { headSha }),
  diff: (repo: string, n: number, q: Record<string, string>) =>
    get<DiffResponse>(`${prPath(repo, n)}/diff?${new URLSearchParams(q).toString()}`),
  anchors: (repo: string, n: number, head: string) =>
    get<Record<string, { right: number[]; left: number[] }>>(`${prPath(repo, n)}/anchors?${new URLSearchParams({ head }).toString()}`),
  fileLines: (repo: string, n: number, path: string, ref: string) =>
    get<{ lines: string[] }>(`${prPath(repo, n)}/file?${new URLSearchParams({ path, ref }).toString()}`),
  jobLog: (repo: string, n: number, jobId: number) => get<{ lines: string[]; truncated: boolean }>(`${prPath(repo, n)}/jobs/${jobId}/log`),
  setViewed: (repo: string, n: number, nodeId: string, path: string, viewed: boolean) =>
    post(`${prPath(repo, n)}/viewed`, { nodeId, path, viewed }),
  comment: (repo: string, n: number, body: string) => post(`${prPath(repo, n)}/comment`, { body }),
  drafts: (repo: string, n: number) => get<DraftsResponse>(`${prPath(repo, n)}/drafts`),
  triage: (repo: string, n: number, patch: { pinned?: boolean; muted?: boolean; snooze?: { until: string | null } | null }) =>
    post(`${prPath(repo, n)}/triage`, patch),
  startCi: (repo: string, n: number, key: string, choice?: ClaudeChoice | null) => post<{ runId: string }>(`${prPath(repo, n)}/claude/ci`, { key, ...choice }),
  autoStatus: () => get<AutoStatus>('/claude/auto'),
  spend: (days: number) => get<SpendReport>(`/claude/spend?days=${days}`),
  addDraft: (repo: string, n: number, d: Partial<Draft>) => post<Draft>(`${prPath(repo, n)}/drafts`, d),
  updateDraft: (repo: string, n: number, id: string, body: string) => put<Draft>(`${prPath(repo, n)}/drafts/${id}`, { body }),
  deleteDraft: (repo: string, n: number, id: string) => del(`${prPath(repo, n)}/drafts/${id}`),
  setReviewBody: (repo: string, n: number, body: string) => put(`${prPath(repo, n)}/review-body`, { body }),
  submit: (repo: string, n: number, event: 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES', body: string, headSha: string) =>
    post<{ url: string; comments: number; movedToBody: number }>(`${prPath(repo, n)}/submit`, { event, body, headSha }),
  editComment: (repo: string, n: number, id: string, body: string, previous: string) =>
    put<{ body: string; bodyHTML: string }>(`${prPath(repo, n)}/comments/${encodeURIComponent(id)}`, { body, previous }),
  resolve: (repo: string, n: number, threadId: string, resolved: boolean) => post(`${prPath(repo, n)}/threads/${threadId}/resolve`, { resolved }),
  reply: (repo: string, n: number, threadId: string, body: string) => post(`${prPath(repo, n)}/threads/${threadId}/reply`, { body }),
  claude: (repo: string, n: number) => get<ClaudeOverview>(`${prPath(repo, n)}/claude`),
  claudeStatus: (force = false) => get<ClaudeStatus>(`/claude/status${force ? '?force=1' : ''}`),
  claudeModels: () => get<ClaudeModelOption[]>('/claude/models'),
  startSummary: (repo: string, n: number, choice?: ClaudeChoice | null) => post<{ runId: string }>(`${prPath(repo, n)}/claude/summary`, { ...choice }),
  startRereview: (repo: string, n: number, choice?: ClaudeChoice | null) => post<{ runId: string }>(`${prPath(repo, n)}/claude/rereview`, { ...choice }),
  startReview: (repo: string, n: number, mode: 'quick' | 'full', choice?: ClaudeChoice | null) =>
    post<{ runId: string }>(`${prPath(repo, n)}/claude/review`, { mode, ...choice }),
  run: (id: string) => get<ClaudeRun>(`/claude/runs/${id}`),
  cancelRun: (id: string) => post(`/claude/runs/${id}/cancel`),
  acceptFinding: (id: string, patch: { body?: string } = {}) => post<Draft>(`/findings/${id}/accept`, patch),
  findingStatus: (id: string, status: 'open' | 'dismissed') => post(`/findings/${id}/status`, { status }),
  chat: (repo: string, n: number) => get<ChatMessage[]>(`${prPath(repo, n)}/chat`),
  sendChat: (repo: string, n: number, message: string, context?: string, choice?: ClaudeChoice | null) =>
    post<{ runId: string }>(`${prPath(repo, n)}/chat`, { message, context, ...choice }),
  resetChat: (repo: string, n: number) => del(`${prPath(repo, n)}/chat`),
};
