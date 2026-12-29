// Runs the local Claude Code CLI headless and turns its stream-json output into UI events.
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { db, nowIso } from '../db.ts';
import type { ClaudeEvent, ClaudeKind, ClaudeRun, ClaudeStatus, RunStatus } from '../../shared/types.ts';
import { modelLabel, type ClaudeChoice } from '../../shared/claude.ts';

const exec = promisify(execFile);

export interface RunSpec {
  repo: string;
  number: number;
  kind: ClaudeKind;
  mode?: string | null;
  headSha?: string | null;
  /** Model and effort asked for; recorded on the run so the UI can show them. */
  choice?: ClaudeChoice;
  /** Set for runs the server starts by itself. */
  startedBy?: 'auto';
  cwd: string;
  prompt: string;
  args: string[];
  /** Extra environment for the CLI and the commands it runs; `undefined` removes a variable. */
  env?: Record<string, string | undefined>;
  /** Called with the final result event; may throw to mark the run as failed. */
  onResult?: (result: ResultEvent, run: LiveRun) => Promise<void> | void;
  /** Always called at the end (cleanup), also when setup fails or is cancelled if given to startRun. */
  onExit?: (run: LiveRun) => Promise<void> | void;
}

/** How long a run may take before it is stopped, so a hung CLI can't hold a PR's review slot forever. */
const TIMEOUT_MS: Record<ClaudeKind, number> = {
  review: 60 * 60_000,
  chat: 20 * 60_000,
  summary: 10 * 60_000,
  rereview: 10 * 60_000,
  ci: 10 * 60_000,
};

export interface ResultEvent {
  type: 'result';
  subtype: string;
  is_error: boolean;
  result?: string;
  structured_output?: unknown;
  session_id?: string;
  total_cost_usd?: number;
  duration_ms?: number;
  num_turns?: number;
}

export interface LiveRun {
  id: string;
  spec: RunSpec;
  status: RunStatus;
  events: ClaudeEvent[];
  listeners: Set<(e: ClaudeEvent | { kind: 'end'; status: RunStatus }) => void>;
  proc: ChildProcess | null;
  startedAt: number;
  sessionId: string | null;
  text: string; // accumulated top-level assistant text, one entry per finished text block
  /** Exactly what a client builds from the streamed deltas so far, separators included. */
  streamed: string;
  result: ResultEvent | null;
  error: string | null;
  setupCancelled?: boolean;
  timedOut?: boolean;
}

/** For a run the server starts by itself: marks it, and records the commit it is for from the start. */
export type AutoStart = { startedBy: 'auto'; headSha: string };

const live = new Map<string, LiveRun>();

export function getLiveRun(id: string): LiveRun | undefined {
  return live.get(id);
}

export function childEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  // Don't let a parent Claude Code session's markers leak into the child.
  for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_ENTRYPOINT')) delete env[k];
  // No GitHub token: runs read PR content written by others and must not be able to act on GitHub.
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  delete env.GH_ENTERPRISE_TOKEN;
  delete env.GITHUB_ENTERPRISE_TOKEN;
  // claude.ai connectors are MCP servers too; runs use none.
  env.ENABLE_CLAUDEAI_MCP_SERVERS = 'false';
  return env;
}

let statusCache: { at: number; value: ClaudeStatus } | null = null;

export async function claudeStatus(force = false): Promise<ClaudeStatus> {
  if (!force && statusCache && Date.now() - statusCache.at < 60_000) return statusCache.value;
  let value: ClaudeStatus;
  try {
    const { stdout: ver } = await exec('claude', ['--version'], { timeout: 15_000, env: childEnv() });
    let loggedIn = false;
    let authMethod: string | null = null;
    try {
      const { stdout } = await exec('claude', ['auth', 'status'], { timeout: 15_000, env: childEnv() });
      const j = JSON.parse(stdout);
      loggedIn = !!j.loggedIn;
      authMethod = j.authMethod ?? null;
    } catch {
      loggedIn = !!process.env.ANTHROPIC_API_KEY || !!process.env.CLAUDE_CODE_OAUTH_TOKEN;
    }
    value = {
      installed: true,
      version: ver.trim(),
      loggedIn,
      authMethod,
      message: loggedIn ? null : 'The Claude CLI is not signed in. Run `claude auth login` in a terminal, then retry.',
    };
  } catch {
    value = { installed: false, version: null, loggedIn: false, authMethod: null, message: 'Claude Code CLI (`claude`) was not found on PATH.' };
  }
  statusCache = { at: Date.now(), value };
  return value;
}

function short(s: string, n = 120): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
}

export function describeTool(name: string, input: Record<string, unknown>): { text: string; kind: ClaudeEvent['kind'] } {
  const s = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '');
  switch (name) {
    case 'Read':
      return { kind: 'tool', text: `Read ${s('file_path').replace(/^.*?\/pr-\d+\//, '')}` };
    case 'Grep':
      return { kind: 'tool', text: `Search "${short(s('pattern'), 60)}"${s('path') ? ` in ${s('path').replace(/^.*?\/pr-\d+\//, '')}` : ''}` };
    case 'Glob':
      return { kind: 'tool', text: `Find ${s('pattern')}` };
    case 'Bash':
      return { kind: 'tool', text: `$ ${short(s('command'), 140)}` };
    case 'Task':
    case 'Agent':
      return { kind: 'subagent', text: `Subagent: ${short(s('description') || s('subagent_type') || 'task', 100)}` };
    case 'Skill':
      return { kind: 'tool', text: `Skill ${s('skill') || s('name')}` };
    case 'WebFetch':
      return { kind: 'tool', text: `Fetch ${s('url')}` };
    case 'StructuredOutput':
      return { kind: 'status', text: 'Writing structured result' };
    default:
      return { kind: 'tool', text: name.startsWith('mcp__') ? name.split('__').slice(1).join(' › ') : name };
  }
}

/** Parse one stream-json line into zero or more UI events. Exported for tests. */
export function parseStreamLine(
  line: string,
  t: number,
): {
  events: ClaudeEvent[];
  sessionId?: string;
  model?: string;
  result?: ResultEvent;
  delta?: string;
  textBlockStart?: boolean;
  textBlock?: string;
  authError?: string;
} {
  let msg: any;
  try {
    msg = JSON.parse(line);
  } catch {
    return { events: [] };
  }
  const out: ReturnType<typeof parseStreamLine> = { events: [] };
  switch (msg.type) {
    case 'system':
      if (msg.subtype === 'init') {
        out.sessionId = msg.session_id;
        if (typeof msg.model === 'string') out.model = msg.model;
        out.events.push({ t, kind: 'init', text: `Started · ${msg.model ? modelLabel(msg.model) : 'default model'}`, detail: msg.session_id });
      }
      break;
    case 'stream_event': {
      const ev = msg.event;
      if (!msg.parent_tool_use_id && ev?.type === 'content_block_start' && ev.content_block?.type === 'text') out.textBlockStart = true;
      if (!msg.parent_tool_use_id && ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
        out.delta = ev.delta.text as string;
        out.events.push({ t, kind: 'delta', text: out.delta });
      }
      break;
    }
    case 'assistant': {
      if (msg.error === 'authentication_failed' || msg.is_api_error_message) {
        const text = msg.message?.content?.find((c: any) => c.type === 'text')?.text ?? 'Claude API error';
        out.authError = text;
        out.events.push({ t, kind: 'error', text });
        break;
      }
      const sub = !!msg.parent_tool_use_id;
      for (const block of msg.message?.content ?? []) {
        if (block.type === 'text' && block.text?.trim()) {
          if (!sub) out.textBlock = (out.textBlock ?? '') + block.text;
          out.events.push({ t, kind: 'text', text: sub ? `  ↳ ${short(block.text, 200)}` : block.text });
        } else if (block.type === 'tool_use') {
          const d = describeTool(block.name, block.input ?? {});
          out.events.push({ t, kind: d.kind, text: sub ? `  ↳ ${d.text}` : d.text });
        }
      }
      break;
    }
    case 'user': {
      for (const block of msg.message?.content ?? []) {
        if (block.type === 'tool_result' && block.is_error) {
          const content = typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? '');
          out.events.push({ t, kind: 'tool_result', text: `  ✗ ${short(content, 160)}` });
        }
      }
      break;
    }
    case 'result':
      out.result = msg as ResultEvent;
      out.sessionId = msg.session_id;
      out.events.push({
        t,
        kind: msg.is_error ? 'error' : 'result',
        text: msg.is_error
          ? `Failed: ${short(String(msg.result ?? msg.subtype), 300)}`
          : `Done in ${Math.round((msg.duration_ms ?? t) / 1000)}s${typeof msg.total_cost_usd === 'number' ? ` · $${msg.total_cost_usd.toFixed(2)}` : ''}`,
      });
      break;
  }
  return out;
}

function emitDelta(run: LiveRun, text: string, t: number): void {
  run.streamed += text;
  for (const l of run.listeners) l({ t, kind: 'delta', text });
}

function emit(run: LiveRun, e: ClaudeEvent): void {
  if (e.kind !== 'delta') {
    run.events.push(e);
    if (run.events.length > 3000) run.events.splice(0, run.events.length - 3000);
  }
  for (const l of run.listeners) l(e);
}

function persist(run: LiveRun, extra: { resultJson?: unknown; reportMd?: string | null } = {}): void {
  db.prepare(
    `UPDATE claude_runs SET status = ?, finished_at = ?, session_id = ?, cost_usd = ?, duration_ms = ?, error = ?,
       result_json = COALESCE(?, result_json), report_md = COALESCE(?, report_md), events_json = ? WHERE id = ?`,
  ).run(
    run.status,
    run.status === 'running' ? null : nowIso(),
    run.sessionId,
    run.result?.total_cost_usd ?? null,
    Date.now() - run.startedAt,
    run.error,
    extra.resultJson === undefined ? null : JSON.stringify(extra.resultJson),
    extra.reportMd ?? null,
    JSON.stringify(run.events.slice(-1500)),
    run.id,
  );
}

export function saveRunResult(run: LiveRun, resultJson: unknown, reportMd: string | null = null): void {
  persist(run, { resultJson, reportMd });
}

/** Create the run record immediately; `setup` can do slow work (worktrees) before the CLI starts. */
export function startRun(base: Omit<RunSpec, 'cwd' | 'prompt' | 'args'>, setup: (run: LiveRun, log: (text: string) => void) => Promise<RunSpec>): LiveRun {
  const id = crypto.randomUUID();
  const run: LiveRun = {
    id,
    spec: { ...base, cwd: '', prompt: '', args: [] },
    status: 'running',
    events: [],
    listeners: new Set(),
    proc: null,
    startedAt: Date.now(),
    sessionId: null,
    text: '',
    streamed: '',
    result: null,
    error: null,
  };
  live.set(id, run);
  db.prepare(
    `INSERT INTO claude_runs (id, repo, number, kind, mode, head_sha, status, started_at, model, effort, started_by) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?)`,
  ).run(id, base.repo, base.number, base.kind, base.mode ?? null, base.headSha ?? null, nowIso(), base.choice?.model || null, base.choice?.effort || null, base.startedBy ?? null);

  const log = (text: string) => emit(run, { t: Date.now() - run.startedAt, kind: 'status', text });

  void (async () => {
    let spec: RunSpec;
    try {
      spec = await setup(run, log);
    } catch (err) {
      run.status = run.setupCancelled ? 'cancelled' : 'error';
      run.error = (err as Error).message;
      emit(run, { t: Date.now() - run.startedAt, kind: 'error', text: run.error });
      await finish(run);
      return;
    }
    if (run.setupCancelled) {
      run.status = 'cancelled';
      await finish(run);
      return;
    }
    // Keep the cleanup given to startRun unless setup returns its own.
    run.spec = { ...spec, onExit: spec.onExit ?? run.spec.onExit };
    launch(run);
  })();
  return run;
}

function killGroup(proc: ChildProcess): void {
  if (!proc.pid) return;
  try {
    process.kill(-proc.pid, 'SIGTERM');
  } catch {
    proc.kill('SIGTERM');
  }
}

function launch(run: LiveRun): void {
  const { spec } = run;
  const args = ['-p', '--output-format', 'stream-json', '--verbose', ...spec.args];
  // Its own process group, so cancelling stops the subagents and tools it started too.
  const env = childEnv();
  for (const [k, v] of Object.entries(spec.env ?? {})) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  const proc = spawn('claude', args, { cwd: spec.cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  run.proc = proc;
  if (proc.pid) db.prepare('UPDATE claude_runs SET pid = ? WHERE id = ?').run(proc.pid, run.id);
  const limit = TIMEOUT_MS[spec.kind] ?? 30 * 60_000;
  const timer = setTimeout(() => {
    if (run.status !== 'running' || !run.proc) return;
    run.timedOut = true;
    emit(run, { t: Date.now() - run.startedAt, kind: 'error', text: `Stopped after ${Math.round(limit / 60_000)} minutes without finishing` });
    killGroup(run.proc);
  }, limit);
  timer.unref();
  // The CLI may exit before it has read a long prompt (signed out, bad flag). Its exit code says why;
  // unhandled, the broken pipe would take the server down.
  proc.stdin.on('error', () => {});
  proc.stdin.end(spec.prompt);
  let buf = '';
  let stderr = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk: string) => {
    buf += chunk;
    let nl: number;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const parsed = parseStreamLine(line, Date.now() - run.startedAt);
      if (parsed.sessionId) run.sessionId = parsed.sessionId;
      // The model Claude actually runs (the default resolves to a real name here).
      if (parsed.model) db.prepare('UPDATE claude_runs SET model = ? WHERE id = ?').run(parsed.model, run.id);
      // Separate streamed text blocks the same way `text` joins finished ones.
      if (parsed.textBlockStart && run.streamed) emitDelta(run, '\n\n', Date.now() - run.startedAt);
      if (parsed.delta) run.streamed += parsed.delta;
      if (parsed.textBlock) run.text += (run.text ? '\n\n' : '') + parsed.textBlock;
      if (parsed.result) run.result = parsed.result;
      if (parsed.authError) run.error = parsed.authError;
      for (const e of parsed.events) emit(run, e);
    }
  });
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (c: string) => {
    stderr = (stderr + c).slice(-4000);
  });
  proc.on('error', (err) => {
    run.error = `Could not start claude: ${err.message}`;
  });
  proc.on('close', async (code) => {
    clearTimeout(timer);
    run.proc = null;
    if (run.status === 'cancelled') {
      await finish(run);
      return;
    }
    if (run.timedOut) {
      run.status = 'error';
      run.error = `Timed out after ${Math.round(limit / 60_000)} minutes`;
      await finish(run);
      return;
    }
    const res = run.result;
    if (res && !res.is_error) {
      try {
        await spec.onResult?.(res, run);
        run.status = 'done';
        // Before the cleanup, which takes a moment: a server that stops there must not lose the result.
        persist(run);
      } catch (err) {
        run.status = 'error';
        run.error = (err as Error).message;
        emit(run, { t: Date.now() - run.startedAt, kind: 'error', text: run.error });
      }
    } else {
      run.status = 'error';
      run.error = run.error ?? (res ? String(res.result ?? res.subtype) : `claude exited with code ${code}${stderr ? `: ${stderr.trim().slice(-500)}` : ''}`);
      if (!res) emit(run, { t: Date.now() - run.startedAt, kind: 'error', text: run.error });
      if (/auth|log ?in|sign in/i.test(run.error)) statusCache = null;
    }
    await finish(run);
  });
}

async function finish(run: LiveRun): Promise<void> {
  try {
    await run.spec.onExit?.(run);
  } catch (err) {
    emit(run, { t: Date.now() - run.startedAt, kind: 'error', text: `Cleanup failed: ${(err as Error).message}` });
  }
  persist(run);
  for (const l of run.listeners) l({ kind: 'end', status: run.status });
  // keep finished runs in memory briefly so late subscribers get the full stream
  setTimeout(() => live.delete(run.id), 10 * 60_000);
}

/** Resolves when a run has ended, cleanup included. */
export function runEnded(run: LiveRun): Promise<RunStatus> {
  return new Promise((resolve) => {
    run.listeners.add((e) => {
      if (e.kind === 'end') resolve((e as { status: RunStatus }).status);
    });
  });
}

export function cancelRun(id: string): boolean {
  const run = live.get(id);
  if (!run || run.status !== 'running') return false;
  run.status = 'cancelled';
  run.setupCancelled = true;
  emit(run, { t: Date.now() - run.startedAt, kind: 'status', text: 'Cancelled' });
  if (run.proc) killGroup(run.proc);
  return true;
}

/** Stop every running CLI when the server exits, so none keeps working (and costing) unseen. */
export function stopAllRuns(reason: string): void {
  for (const run of live.values()) {
    if (run.status !== 'running') continue;
    run.status = 'error';
    run.error = reason;
    if (run.proc) killGroup(run.proc);
    try {
      persist(run);
    } catch {
      /* the database may already be closed */
    }
  }
}

/**
 * Runs still marked running in the database belong to an earlier server process. Stop their CLI if
 * it is still alive, and record them as interrupted.
 */
export async function reapStaleRuns(): Promise<number> {
  const rows = db.prepare(`SELECT id, pid FROM claude_runs WHERE status = 'running'`).all() as { id: string; pid: number | null }[];
  let killed = 0;
  for (const r of rows) {
    if (live.has(r.id)) continue;
    if (r.pid && (await isClaudeProcess(r.pid))) {
      try {
        process.kill(-r.pid, 'SIGTERM');
        killed++;
      } catch {
        /* already gone */
      }
    }
    db.prepare(`UPDATE claude_runs SET status = 'error', error = COALESCE(error, 'Interrupted (server restarted)'), finished_at = COALESCE(finished_at, ?) WHERE id = ?`).run(
      nowIso(),
      r.id,
    );
  }
  return killed;
}

async function isClaudeProcess(pid: number): Promise<boolean> {
  try {
    const { stdout } = await exec('ps', ['-p', String(pid), '-o', 'command='], { timeout: 5_000 });
    return /\bclaude\b/.test(stdout) && stdout.includes('stream-json');
  } catch {
    return false;
  }
}

type RunRow = {
  id: string;
  repo: string;
  number: number;
  kind: string;
  mode: string | null;
  head_sha: string | null;
  status: string;
  started_at: string;
  finished_at: string | null;
  session_id: string | null;
  cost_usd: number | null;
  duration_ms: number | null;
  error: string | null;
  result_json: string | null;
  report_md: string | null;
  model: string | null;
  effort: string | null;
  started_by: string | null;
};

export function rowToRun(r: RunRow): ClaudeRun {
  let result: unknown = null;
  try {
    result = r.result_json ? JSON.parse(r.result_json) : null;
  } catch {
    result = null;
  }
  const liveRun = live.get(r.id);
  return {
    id: r.id,
    repo: r.repo,
    number: r.number,
    kind: r.kind as ClaudeKind,
    mode: r.mode,
    headSha: r.head_sha,
    status: (liveRun?.status ?? (r.status === 'running' ? 'error' : r.status)) as RunStatus,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    sessionId: r.session_id,
    costUsd: r.cost_usd,
    durationMs: r.duration_ms,
    error: r.status === 'running' && !liveRun ? 'Interrupted (server restarted)' : r.error,
    result,
    reportMd: r.report_md,
    model: r.model,
    effort: r.effort,
    automatic: r.started_by === 'auto',
  };
}

export function getRun(id: string): ClaudeRun | null {
  const r = db.prepare('SELECT * FROM claude_runs WHERE id = ?').get(id) as RunRow | undefined;
  return r ? rowToRun(r) : null;
}

export function listRuns(repo: string, number: number, kind?: string): ClaudeRun[] {
  const rows = (
    kind
      ? db.prepare('SELECT * FROM claude_runs WHERE repo = ? AND number = ? AND kind = ? ORDER BY started_at DESC LIMIT 20').all(repo, number, kind)
      : db.prepare('SELECT * FROM claude_runs WHERE repo = ? AND number = ? ORDER BY started_at DESC LIMIT 40').all(repo, number)
  ) as RunRow[];
  return rows.map(rowToRun);
}

export function runEvents(id: string): ClaudeEvent[] {
  const l = live.get(id);
  if (l) return l.events;
  const r = db.prepare('SELECT events_json FROM claude_runs WHERE id = ?').get(id) as { events_json: string | null } | undefined;
  try {
    return r?.events_json ? (JSON.parse(r.events_json) as ClaudeEvent[]) : [];
  } catch {
    return [];
  }
}

/** Extract the structured result: prefer `structured_output`, else the last JSON object in the text. */
export function extractJson(res: ResultEvent, fallbackText: string): unknown {
  if (res.structured_output !== undefined && res.structured_output !== null) return res.structured_output;
  const text = res.result ?? fallbackText;
  const fence = /```(?:json)?\s*([\s\S]*?)```/g;
  let m: RegExpExecArray | null;
  let last: string | null = null;
  while ((m = fence.exec(text))) last = m[1];
  const candidates = [last, text].filter(Boolean) as string[];
  for (const c of candidates) {
    const start = c.indexOf('{');
    const end = c.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(c.slice(start, end + 1));
      } catch {
        /* try next */
      }
    }
  }
  throw new Error('Claude did not return a JSON result');
}

