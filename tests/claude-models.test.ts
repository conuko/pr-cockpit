import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLAUDE_MODELS, modelOptions } from '../shared/claude.ts';

// As the CLI answers an `initialize` request (2.1.354), shortened.
const FROM_CLI = [
  { value: 'default', resolvedModel: 'claude-opus-9-1', displayName: 'Default (recommended)', description: 'Opus 9.1' },
  { value: 'opus', resolvedModel: 'claude-opus-9-1', displayName: 'Opus 9.1', description: 'For complex work' },
  { value: 'haiku', resolvedModel: 'claude-haiku-9', displayName: 'Haiku 9', description: 'Fastest' },
  { value: 'claude-opus-9', resolvedModel: 'claude-opus-9', displayName: 'Opus 9', description: 'For complex work', overflow: true },
];

describe('modelOptions', () => {
  it('offers the current models by full name after the default, without older ones', () => {
    expect(modelOptions(FROM_CLI)?.map((m) => [m.id, m.label])).toEqual([
      ['', 'Default'],
      ['claude-opus-9-1', 'Opus 9.1'],
      ['claude-haiku-9', 'Haiku 9'],
    ]);
  });

  it('drops a name that could not be passed to the CLI', () => {
    expect(modelOptions([{ value: '--dangerous', displayName: 'X' }, FROM_CLI[1]])?.map((m) => m.id)).toEqual(['', 'claude-opus-9-1']);
  });

  it('has no list when the CLI names no models', () => {
    expect(modelOptions(undefined)).toBeNull();
    expect(modelOptions([])).toBeNull();
  });
});

describe('listModels', () => {
  let bin: string;
  const install = (script: string) => {
    writeFileSync(join(bin, 'claude'), `#!/usr/bin/env node\n${script}`);
    chmodSync(join(bin, 'claude'), 0o755);
  };
  // A fresh module per test, since the list is cached.
  const list = async () => {
    vi.resetModules();
    return (await import('../server/claude/models.ts')).listModels();
  };

  beforeEach(() => {
    bin = mkdtempSync(join(tmpdir(), 'cockpit-fake-claude-'));
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(bin, { recursive: true, force: true });
  });

  it('asks the CLI', async () => {
    install(`process.stdin.once('data', (d) => {
      const { request_id, request } = JSON.parse(d);
      const models = request.subtype === 'initialize' ? ${JSON.stringify(FROM_CLI)} : [];
      console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id, response: { models } } }));
    });`);

    expect((await list()).map((m) => m.label)).toEqual(['Default', 'Opus 9.1', 'Haiku 9']);
  });

  it('falls back to the built-in list when the CLI fails', async () => {
    install('process.exit(1);');

    expect(await list()).toEqual(CLAUDE_MODELS);
  });
});
