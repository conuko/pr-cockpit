import { useEffect, useRef, useState } from 'react';
import type { ClaudeEvent, RunStatus } from '../../../shared/types';
import { api } from './api';

const RETRY_MS = 2_000;
const MAX_ATTEMPTS = 15;

export interface RunStream {
  events: ClaudeEvent[];
  text: string; // streamed top-level assistant text
  status: RunStatus | 'connecting';
}

/** Subscribe to a Claude run's server-sent events. */
export function useRunStream(runId: string | null, onEnd?: (status: RunStatus) => void): RunStream {
  const [state, setState] = useState<RunStream>({ events: [], text: '', status: 'connecting' });
  const onEndRef = useRef(onEnd);
  onEndRef.current = onEnd;

  useEffect(() => {
    if (!runId) return;
    let es: EventSource | null = null;
    let timer: number | undefined;
    let done = false;
    let attempts = 0;

    const end = (status: RunStatus) => {
      done = true;
      es?.close();
      setState((s) => ({ ...s, status }));
      onEndRef.current?.(status);
    };

    const connect = () => {
      setState({ events: [], text: '', status: 'connecting' }); // the server replays the run from its start
      es = new EventSource(`/api/claude/runs/${runId}/events`);
      es.addEventListener('event', (m) => {
        attempts = 0;
        const e = JSON.parse((m as MessageEvent).data) as ClaudeEvent & { kind: string };
        setState((s) => {
          if (e.kind === 'delta') return { ...s, status: 'running', text: s.text + e.text };
          if ((e.kind as string) === 'snapshot') return { ...s, status: 'running', text: e.text };
          const text = e.kind === 'text' && !e.text.startsWith('  ↳') && !s.text ? e.text : s.text;
          return { ...s, status: 'running', events: [...s.events, e], text };
        });
      });
      es.addEventListener('end', (m) => end((JSON.parse((m as MessageEvent).data) as { status: RunStatus }).status));
      es.onerror = () => {
        es?.close();
        if (!done) timer = window.setTimeout(recover, RETRY_MS);
      };
    };

    // The connection dropped, often because the server restarted, which also stops the run. Ask how
    // the run ended instead of showing it as running forever.
    const recover = async () => {
      const run = await api.run(runId).catch(() => null);
      if (done) return;
      if (run && run.status !== 'running') end(run.status);
      else if (++attempts >= MAX_ATTEMPTS) end('error');
      else if (run) connect();
      else timer = window.setTimeout(recover, RETRY_MS);
    };

    connect();
    return () => {
      done = true;
      window.clearTimeout(timer);
      es?.close();
    };
  }, [runId]);

  return state;
}
