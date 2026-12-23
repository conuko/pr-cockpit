import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getRun, saveRunResult, startRun, type LiveRun, type RunSpec } from '../server/claude/runner.ts';

// A stand-in for the `claude` CLI at the process boundary: it answers in stream-json like the real one.
const FAKE = `#!/usr/bin/env node
if (process.env.FAKE_MODE === 'deaf') { process.stderr.write('Not signed in'); process.exit(1); }
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
  if (process.env.FAKE_MODE === 'crash') { process.stderr.write('Segmentation fault'); process.exit(139); }
  out({ type: 'system', subtype: 'init', session_id: 'sess-1', model: 'claude-test-1' });
  out({ type: 'assistant', message: { content: [{ type: 'text', text: 'thinking out loud' }] } });
  const failed = process.env.FAKE_MODE === 'error';
  out({
    type: 'result', subtype: failed ? 'error_max_turns' : 'success', is_error: failed, result: failed ? 'Reached max turns' : 'ok',
    structured_output: { prompt: input, args: process.argv.slice(2), ghToken: process.env.GH_TOKEN ?? null },
    total_cost_usd: 0.0123, duration_ms: 42, session_id: 'sess-1',
  });
});
`;

let bin: string;
let oldPath: string | undefined;
beforeAll(() => {
  bin = mkdtempSync(join(tmpdir(), 'cockpit-fake-claude-'));
  writeFileSync(join(bin, 'claude'), FAKE);
  chmodSync(join(bin, 'claude'), 0o755);
  oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${process.env.PATH}`;
  process.env.GH_TOKEN = 'secret-token';
});
afterAll(() => {
  process.env.PATH = oldPath;
  delete process.env.GH_TOKEN;
  rmSync(bin, { recursive: true, force: true });
});

function finished(run: LiveRun): Promise<string> {
  return new Promise((resolve) => run.listeners.add((e) => e.kind === 'end' && resolve((e as { status: string }).status)));
}

function launch(env: Record<string, string> = {}, onResult?: RunSpec['onResult'], prompt = 'Summarize <pr-data>diff</pr-data>') {
  return startRun({ repo: 'acme/shop', number: 7, kind: 'summary' }, async () => ({
    repo: 'acme/shop',
    number: 7,
    kind: 'summary',
    cwd: bin,
    prompt,
    args: ['--tools', ''],
    env,
    onResult: onResult ?? ((res, r) => saveRunResult(r, res.structured_output)),
  }));
}

describe('startRun', () => {
  it('feeds the prompt on stdin, keeps the cost and saves the result', async () => {
    const run = launch();

    expect(await finished(run)).toBe('done');
    const saved = getRun(run.id)!;
    expect(saved.costUsd).toBe(0.0123);
    expect(saved.model).toBe('claude-test-1');
    expect(saved.result).toMatchObject({ prompt: 'Summarize <pr-data>diff</pr-data>', args: expect.arrayContaining(['-p', '--output-format', 'stream-json', '--tools']) });
  });

  it('never hands the GitHub token to the CLI', async () => {
    const run = launch();
    await finished(run);

    expect((getRun(run.id)!.result as { ghToken: string | null }).ghToken).toBeNull();
  });

  it('fails the run, not the server, when the CLI exits without reading a long prompt', async () => {
    const run = launch({ FAKE_MODE: 'deaf' }, undefined, 'x'.repeat(2_000_000));

    expect(await finished(run)).toBe('error');
    expect(getRun(run.id)!.error).toMatch(/Not signed in/);
  });

  it('fails the run when Claude reports an error result', async () => {
    const run = launch({ FAKE_MODE: 'error' });

    expect(await finished(run)).toBe('error');
    expect(getRun(run.id)!.error).toBe('Reached max turns');
  });

  it('fails the run with the CLI output when it crashes without a result', async () => {
    const run = launch({ FAKE_MODE: 'crash' });

    expect(await finished(run)).toBe('error');
    expect(getRun(run.id)!.error).toMatch(/code 139: Segmentation fault/);
  });

  it('fails the run when the result does not pass its own check', async () => {
    const run = launch({}, () => {
      throw new Error('Expected a verdict');
    });

    expect(await finished(run)).toBe('error');
    expect(getRun(run.id)!.error).toBe('Expected a verdict');
  });
});
