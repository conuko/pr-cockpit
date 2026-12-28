import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultProjectRoots, expandHome, getSettings, saveSettings } from '../server/db.ts';

describe('saveSettings', () => {
  it('rejects a poll interval that would stop polling', () => {
    expect(() => saveSettings({ pollSeconds: 0 })).toThrow(/pollSeconds/);
    expect(getSettings().pollSeconds).not.toBe(0);
  });

  it('rejects a project root list with a non-text entry', () => {
    expect(() => saveSettings({ projectRoots: ['/tmp', 42 as unknown as string] })).toThrow(/projectRoots/);
  });

  it('keeps automatic reviews off until they are turned on, and refuses a day without a limit', () => {
    expect(getSettings().autoReview).toBe(false);
    expect(() => saveSettings({ autoDailyLimitUsd: 0 })).toThrow(/autoDailyLimitUsd/);
  });

  it('saves values inside the allowed range', () => {
    expect(saveSettings({ pollSeconds: 120, recentDays: 30 })).toMatchObject({ pollSeconds: 120, recentDays: 30 });
  });
});

describe('project roots', () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cockpit-home-'));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it('start with the folders on this machine that usually hold checkouts', () => {
    for (const name of ['Code', 'repos', 'Music']) mkdirSync(join(home, name));

    expect(defaultProjectRoots(home)).toEqual([join(home, 'Code'), join(home, 'repos')]);
  });

  it('fall back to ~/Projects', () => {
    expect(defaultProjectRoots(home)).toEqual([join(home, 'Projects')]);
  });

  it('may start with ~, but only as the home folder', () => {
    expect(expandHome('~/work')).toBe(join(homedir(), 'work'));
    expect(expandHome('/srv/~old')).toBe('/srv/~old');
  });
});
