import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseStreamLine } from '../server/claude/runner.ts';

const line = (o: unknown) => JSON.stringify(o);
const assistant = (content: unknown[], parent: string | null = null) => line({ type: 'assistant', parent_tool_use_id: parent, message: { content } });

describe('parseStreamLine', () => {
  it('takes the session id from the init event', () => {
    const out = parseStreamLine(line({ type: 'system', subtype: 'init', session_id: 'sess-1', model: 'claude-opus-5-5' }), 0);

    expect(out.sessionId).toBe('sess-1');
  });

  it('streams text deltas of the main answer but not of subagents', () => {
    const delta = (parent: string | null) => line({ type: 'stream_event', parent_tool_use_id: parent, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hel' } } });

    expect(parseStreamLine(delta(null), 5).delta).toBe('Hel');
    expect(parseStreamLine(delta('toolu_1'), 5).delta).toBeUndefined();
  });

  it('marks where a new text block of the main answer starts, so blocks can be separated', () => {
    const start = (parent: string | null) => line({ type: 'stream_event', parent_tool_use_id: parent, event: { type: 'content_block_start', content_block: { type: 'text', text: '' } } });

    expect(parseStreamLine(start(null), 5).textBlockStart).toBe(true);
    expect(parseStreamLine(start('toolu_1'), 5).textBlockStart).toBeUndefined();
  });

  it('describes tool calls and subagent dispatches for the live log', () => {
    const out = parseStreamLine(
      assistant([
        { type: 'tool_use', name: 'Read', input: { file_path: '/tmp/cockpit/pr-540/src/basket.ts' } },
        { type: 'tool_use', name: 'Task', input: { description: 'Security pass' } },
      ]),
      10,
    );

    expect(out.events.map((e) => [e.kind, e.text])).toEqual([
      ['tool', 'Read src/basket.ts'],
      ['subagent', 'Subagent: Security pass'],
    ]);
  });

  it('reports a CLI sign-in failure', () => {
    const lines = readFileSync(new URL('./fixtures/claude-stream-auth-error.jsonl', import.meta.url), 'utf8').trim().split('\n');

    const authError = lines.map((l) => parseStreamLine(l, 0).authError).find(Boolean);

    expect(authError).toMatch(/authenticate|log ?in/i);
  });

  it('summarizes the final result with duration and cost', () => {
    const out = parseStreamLine(line({ type: 'result', is_error: false, duration_ms: 12_000, total_cost_usd: 0.1234, session_id: 's', result: 'ok' }), 12_000);

    expect(out.result?.session_id).toBe('s');
    expect(out.events).toEqual([{ t: 12_000, kind: 'result', text: 'Done in 12s · $0.12' }]);
  });
});
