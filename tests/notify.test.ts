import { describe, expect, it } from 'vitest';
import { inboxChanges } from '../shared/notify.ts';
import { NO_TRIAGE, type InboxResponse, type PrListItem, type Section } from '../shared/types.ts';
import { notifyCommand } from '../server/notify.ts';

function item(section: Section, over: Partial<PrListItem> = {}): PrListItem {
  return {
    repo: 'acme/shop', number: 7, title: 'Add store hours', section, reasons: [], author: { login: 'alice', avatarUrl: '', isBot: false },
    viewerIsAuthor: false, reviewDecision: null, triage: NO_TRIAGE, ...over,
  } as PrListItem;
}
const inbox = (...items: PrListItem[]) => ({ items }) as InboxResponse;

describe('inboxChanges', () => {
  it('announces a PR that just started needing the viewer\'s review', () => {
    const changes = inboxChanges(inbox(item('other')), inbox(item('needs_review')));

    expect(changes.map((c) => c.title)).toEqual(['Review requested · shop#7']);
  });

  it('stays quiet about muted and snoozed PRs', () => {
    const muted = item('needs_review', { triage: { ...NO_TRIAGE, muted: true } });
    const snoozed = item('rereview', { number: 8, triage: { ...NO_TRIAGE, snoozed: true } });

    expect(inboxChanges(inbox(), inbox(muted, snoozed))).toEqual([]);
  });

  it('announces a PR coming back from snooze', () => {
    const before = item('waiting_author', { triage: { ...NO_TRIAGE, snoozed: true } });
    const after = item('waiting_author', { triage: { ...NO_TRIAGE, woke: true } });

    expect(inboxChanges(inbox(before), inbox(after)).map((c) => c.title)).toEqual(['Back from snooze · shop#7']);
  });
});

describe('notifyCommand', () => {
  it('passes PR text to osascript as arguments, outside the script', () => {
    const title = 'Fix "quotes" end tell';
    const [cmd, args] = notifyCommand('darwin', title, 'body')!;

    expect(cmd).toBe('osascript');
    expect(args.slice(-2)).toEqual([title, 'body']);
    expect(args.filter((_, i) => args[i - 1] === '-e').join('\n')).not.toContain('quotes');
  });
});
