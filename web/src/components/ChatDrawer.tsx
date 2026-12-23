import { CheckIcon, CommentIcon, PaperAirplaneIcon, PaperclipIcon, SparkleFillIcon, StopIcon, SyncIcon, XIcon } from '@primer/octicons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { ChatMessage } from '../../../shared/types';
import { EFFORT_LABEL, modelLabel } from '../../../shared/claude';
import { useClaudeChoice } from '../lib/useClaudeChoice';
import { ModelPicker } from './ModelPicker';
import { api } from '../lib/api';
import { splitReviewComments, type ReviewCommentBlock } from '../lib/reviewComments';
import { useRunStream } from '../lib/useRunStream';
import { hasSuggestion } from '../../../shared/suggestion';
import { usePr } from '../routes/pr/context';
import { ClaudeSignedOut } from './ClaudePanel';
import { PlacementNote } from './PlacementNote';
import { cx, ErrorBanner, Md, Spinner, Time } from './ui';

export interface ChatSeed {
  message: string;
  context?: string;
  autoSend: boolean;
  nonce: number;
}

export function ChatDrawer({ open, onClose, seed }: { open: boolean; onClose: () => void; seed: ChatSeed | null }) {
  const { repo, number, detail, claude } = usePr();
  const qc = useQueryClient();
  const chat = useQuery({ queryKey: ['chat', repo, number], queryFn: () => api.chat(repo, number), enabled: open });
  const [input, setInput] = useState('');
  const [context, setContext] = useState<string | undefined>();
  const [runId, setRunId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const stream = useRunStream(runId, async () => {
    // Both first: a stale list of runs would bring the finished run back as the active one.
    await Promise.allSettled([qc.invalidateQueries({ queryKey: ['chat', repo, number] }), qc.invalidateQueries({ queryKey: ['claude', repo, number] })]);
    setRunId(null);
  });

  // Pick up a chat answer that is still running (e.g. after a reload).
  const activeChat = claude?.runs.find((r) => r.kind === 'chat' && r.status === 'running');
  useEffect(() => {
    if (!runId && activeChat) setRunId(activeChat.id);
  }, [activeChat, runId]);

  const [choice, setChoice] = useClaudeChoice('chat');
  const send = useMutation({
    mutationFn: ({ text, ctx }: { text: string; ctx?: string }) => api.sendChat(repo, number, text, ctx, choice),
    onSuccess: (res) => {
      setRunId(res.runId);
      setInput('');
      setContext(undefined);
      qc.invalidateQueries({ queryKey: ['chat', repo, number] });
    },
  });
  const reset = useMutation({
    mutationFn: () => api.resetChat(repo, number),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['chat', repo, number] }),
  });
  const cancel = useMutation({ mutationFn: () => api.cancelRun(runId!) });

  const busy = !!runId || send.isPending;
  const submit = (text = input, ctx = context) => {
    if (!text.trim() || busy) return;
    send.mutate({ text: text.trim(), ctx });
  };

  useEffect(() => {
    if (!seed) return;
    if (seed.autoSend && !busy) submit(seed.message, seed.context);
    else {
      setInput(seed.message);
      setContext(seed.context);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [seed?.nonce]);

  // Ready to type once opened, but not when the page restores an open drawer.
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open && !wasOpen.current) inputRef.current?.focus();
    wasOpen.current = open;
  }, [open]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chat.data?.length, stream.text, open]);

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Typed text stays in view: only an empty box closes the drawer.
    if (e.key === 'Escape' && !e.nativeEvent.isComposing && !input.trim()) onClose();
    if (e.key !== 'Enter' || e.shiftKey) return;
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    submit();
  };

  const failing = detail.checks.some((c) => c.state === 'failure');
  const prompts = useMemo(
    () =>
      [
        'Explain this PR: what problem does it solve and how?',
        detail.item.myLastReview && 'What changed since my last review? Were my comments addressed?',
        'Where are the riskiest parts of this change? What should I test?',
        failing && 'Why are the checks failing? Is it caused by this PR?',
        'Draft review comments for anything that looks wrong.',
      ].filter(Boolean) as string[],
    [detail.item.myLastReview, failing],
  );

  const lastTool = [...stream.events].reverse().find((e) => e.kind === 'tool' || e.kind === 'subagent');
  const messages = chat.data ?? [];

  return (
    <aside
      hidden={!open}
      aria-label="Chat with Claude"
      className="fixed right-0 bottom-0 z-20 flex flex-col border-l border-line bg-canvas"
      style={{ top: 'var(--header-h)', width: 'var(--chat-w)' }}
    >
      <div className="flex items-center gap-2 px-3 h-11 border-b border-line bg-subtle shrink-0">
        <SparkleFillIcon size={14} className="text-claude" />
        <h2 className="text-sm font-semibold">Claude</h2>
        <span className="text-xs text-fg-muted truncate">
          #{number} · reads the code, never posts
        </span>
        <span className="ml-auto flex items-center gap-1">
          <button
            type="button"
            className="btn btn-invisible btn-icon"
            title="New conversation"
            aria-label="New conversation"
            disabled={busy || reset.isPending || messages.length === 0}
            onClick={() => window.confirm('Start a new conversation? The current one is deleted.') && reset.mutate()}
          >
            <SyncIcon size={14} />
          </button>
          <button type="button" className="btn btn-invisible btn-icon" onClick={onClose} aria-label="Close chat">
            <XIcon size={16} />
          </button>
        </span>
      </div>

      <div ref={listRef} className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 py-3 flex flex-col gap-3">
        <ClaudeSignedOut />
        {messages.length === 0 && !runId && (
          <div className="text-sm text-fg-muted flex flex-col gap-2">
            <p>Ask anything about this pull request. Claude can read the repository at the PR head, the diff and the review threads.</p>
            <div className="flex flex-col gap-1.5 mt-1">
              {prompts.map((p) => (
                <button key={p} type="button" className="text-left px-3 py-2 rounded-md border border-line hover:border-claude-line hover:bg-claude-bg text-fg" onClick={() => submit(p, undefined)}>
                  {p}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m) => (
          <Message key={m.id} m={m} />
        ))}
        {runId && (
          <div className="flex flex-col gap-1.5">
            {stream.text ? (
              <AssistantText text={stream.text} />
            ) : (
              <div className="text-sm text-fg-muted flex items-center gap-2">
                <Spinner size={14} className="text-claude" /> Thinking…
              </div>
            )}
            <div className="flex items-center gap-2 text-xs text-fg-muted">
              <Spinner size={12} className="text-claude" />
              <span className="truncate">{lastTool ? lastTool.text : 'Working'}</span>
              <button type="button" className="btn btn-invisible !h-6 !text-xs ml-auto hover:!text-danger" onClick={() => cancel.mutate()}>
                <StopIcon size={12} /> Stop
              </button>
            </div>
          </div>
        )}
        <ErrorBanner error={chat.error || send.error || reset.error} />
      </div>

      <div className="border-t border-line p-3 flex flex-col gap-2 shrink-0 bg-subtle">
        {messages.length > 0 && !busy && (
          <div className="flex flex-wrap gap-1.5">
            {prompts.slice(0, 4).map((p) => (
              <button key={p} type="button" className="chip h-6 border border-line text-fg-muted hover:text-fg whitespace-nowrap" onClick={() => submit(p, undefined)}>
                {p.split(/[:?]/)[0]}
              </button>
            ))}
          </div>
        )}
        {context && (
          <div className="flex items-center gap-2 text-xs rounded-md border border-line bg-canvas px-2 h-7" title={context}>
            <PaperclipIcon size={12} className="text-fg-muted" />
            <span className="truncate flex-1">{context.split('\n')[0]}</span>
            <span className="text-fg-muted shrink-0">{context.split('\n').length} lines</span>
            <button type="button" className="btn btn-invisible btn-icon !w-5 !h-5" onClick={() => setContext(undefined)} aria-label="Remove attached context">
              <XIcon size={12} />
            </button>
          </div>
        )}
        <div className="flex items-end gap-2">
          <label className="sr-only" htmlFor="chat-input">
            Message Claude
          </label>
          <textarea
            id="chat-input"
            ref={inputRef}
            className="textarea chat-input flex-1"
            placeholder={busy ? 'Claude is answering…' : 'Ask about this PR (Enter to send, Shift+Enter for a new line)'}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKey}
          />
          <button type="button" className="btn btn-md btn-claude" onClick={() => submit()} disabled={!input.trim() || busy} aria-label="Send">
            {send.isPending ? <Spinner size={14} /> : <PaperAirplaneIcon size={16} />}
          </button>
        </div>
        <div className="flex items-center -ml-2 -mb-1">
          {choice && <ModelPicker label="Model for chat" value={choice} onChange={setChoice} />}
          <span className="ml-auto text-[11px] text-fg-muted">Read-only: Claude can look, not change or post.</span>
        </div>
      </div>
    </aside>
  );
}

function Message({ m }: { m: ChatMessage }) {
  if (m.role === 'user') {
    return (
      <div className="self-end max-w-[88%] rounded-lg rounded-br-sm bg-accent-bg border border-accent-line/30 px-3 py-2 text-sm whitespace-pre-wrap break-words">
        {m.content}
        <Time iso={m.createdAt} className="block text-[11px] text-fg-muted mt-1 text-right" />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <AssistantText text={m.content} />
      {(m.model || m.effort) && (
        <span className="text-[11px] text-fg-muted">
          {modelLabel(m.model)} · {EFFORT_LABEL[m.effort ?? ''] ?? m.effort}
        </span>
      )}
    </div>
  );
}

function AssistantText({ text }: { text: string }) {
  const segments = useMemo(() => splitReviewComments(text), [text]);
  return (
    <div className="flex flex-col gap-2 text-sm">
      {segments.map((s, i) => (s.kind === 'md' ? s.text.trim() && <Md key={i} text={s.text} /> : <ReviewCommentCard key={i} block={s} />))}
    </div>
  );
}

function ReviewCommentCard({ block }: { block: ReviewCommentBlock }) {
  const { repo, number, invalidate } = usePr();
  const [body, setBody] = useState(block.body);
  const add = useMutation({
    mutationFn: () => api.addDraft(repo, number, { path: block.path || null, line: block.line, startLine: block.startLine, side: block.side, body }),
    onSuccess: () => invalidate(['drafts']),
  });
  const loc = block.path ? `${block.path}${block.line ? `:${block.startLine ? `${block.startLine}-` : ''}${block.line}` : ''}` : 'Review body';
  return (
    <div className="rounded-md border border-claude-line overflow-hidden">
      <div className="flex items-center gap-2 px-2.5 h-8 bg-claude-bg text-xs">
        <CommentIcon size={12} className="text-claude" />
        <span className="mono truncate" title={loc}>
          {loc}
        </span>
      </div>
      {add.isSuccess ? (
        <Md text={body} className="px-3 py-2" />
      ) : (
        <textarea className="textarea !border-0 !rounded-none" value={body} onChange={(e) => setBody(e.target.value)} aria-label={`Suggested comment for ${loc}`} />
      )}
      <div className="px-2.5 pb-1.5 empty:hidden">
        <PlacementNote spot={block} suggestion={hasSuggestion(body)} />
      </div>
      <div className="flex items-center justify-end gap-2 px-2.5 py-1.5 border-t border-line-muted bg-subtle">
        <ErrorBanner error={add.error} className="mr-auto !py-1" />
        {add.isSuccess ? (
          <span className="text-xs text-success inline-flex items-center gap-1">
            <CheckIcon size={12} /> Added to your pending review
          </span>
        ) : (
          <button type="button" className={cx('btn !h-7')} disabled={!body.trim() || add.isPending} onClick={() => add.mutate()}>
            {add.isPending && <Spinner size={12} />} Add as pending comment
          </button>
        )}
      </div>
    </div>
  );
}
