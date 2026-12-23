// The models to offer in the pickers, asked from the installed Claude CLI, so a new model shows up
// once the CLI knows it. The `initialize` request answers from the CLI itself: no model runs, no cost.
import { spawn } from 'node:child_process';
import { CLAUDE_MODELS, modelOptions, type ClaudeModelOption } from '../../shared/claude.ts';
import { childEnv } from './runner.ts';
import { EMPTY_CWD } from './summary.ts';

const TIMEOUT_MS = 15_000;
const KEEP_MS = 10 * 60_000;
const RETRY_MS = 60_000;

const ARGS = [
  '-p',
  '--input-format',
  'stream-json',
  '--output-format',
  'stream-json',
  '--verbose',
  '--tools',
  '',
  '--strict-mcp-config',
  '--no-session-persistence',
  '--settings',
  JSON.stringify({ disableAllHooks: true }),
];

function askCli(): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = spawn('claude', ARGS, { cwd: EMPTY_CWD, env: childEnv(), stdio: ['pipe', 'pipe', 'ignore'], timeout: TIMEOUT_MS });
    let buf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buf += chunk;
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        try {
          const msg = JSON.parse(line) as { type?: string; response?: { response?: { models?: unknown } } };
          if (msg.type !== 'control_response') continue;
          resolve(msg.response?.response?.models);
          child.stdin.end();
        } catch {
          // not a message
        }
      }
    });
    child.stdin.on('error', () => {}); // the CLI may be gone already; `close` reports it
    child.on('error', reject);
    child.on('close', () => reject(new Error('Claude did not list its models'))); // no-op once resolved
    child.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } })}\n`);
  });
}

let cache: { until: number; value: Promise<ClaudeModelOption[]> } | null = null;

/** The CLI's current models; the built-in list when it can't be asked (not installed, too old). */
export function listModels(): Promise<ClaudeModelOption[]> {
  if (cache && Date.now() < cache.until) return cache.value;
  const entry = {
    until: Date.now() + KEEP_MS,
    value: askCli()
      .then((raw) => {
        const models = modelOptions(raw);
        if (!models) throw new Error('No models in the answer');
        return models;
      })
      .catch(() => {
        entry.until = Date.now() + RETRY_MS;
        return CLAUDE_MODELS;
      }),
  };
  cache = entry;
  return entry.value;
}
