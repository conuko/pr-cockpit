import { CheckIcon, TriangleDownIcon } from '@primer/octicons-react';
import { useQuery } from '@tanstack/react-query';
import { useId, type CSSProperties } from 'react';
import { CLAUDE_EFFORTS, CLAUDE_MODELS, EFFORT_LABEL, modelLabel, type ClaudeChoice } from '../../../shared/claude';
import { api } from '../lib/api';
import { cx } from './ui';

const EFFORT_HINT: Record<string, string> = {
  '': 'Claude Code decides how long to think.',
  low: 'Quickest answers, least thinking.',
  medium: 'Balanced speed and depth.',
  high: 'Thinks carefully before answering.',
  xhigh: 'Thinks longer, for tricky changes.',
  max: 'Thinks as long as it needs. Slowest, and uses the most of your plan.',
};

/**
 * The model and effort for a Claude action: a small button showing the current choice that opens a
 * panel with both settings. Changes apply right away; the panel stays open so both can be set.
 */
export function ModelPicker({
  value,
  onChange,
  label,
  disabled,
  bordered,
  className,
}: {
  value: ClaudeChoice;
  onChange: (choice: ClaudeChoice) => void;
  /** What the choice is for, e.g. "Model for reviews". Names the button and the panel. */
  label: string;
  disabled?: boolean;
  /** A regular bordered button, for forms; otherwise a quiet one that sits next to the Claude action buttons. */
  bordered?: boolean;
  className?: string;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const popId = `model-picker-${uid}`;
  const anchor = `--model-picker-${uid}`;
  const offered = useQuery({ queryKey: ['claude-models'], queryFn: api.claudeModels, staleTime: 10 * 60_000 }).data ?? CLAUDE_MODELS;
  // A model picked before a newer one replaced it still shows, so the list never hides the real choice.
  const models = offered.some((m) => m.id === value.model)
    ? offered
    : [...offered, { id: value.model, label: modelLabel(value.model), description: 'Set earlier' }];

  return (
    <>
      <button
        type="button"
        popoverTarget={popId}
        disabled={disabled}
        className={cx('btn !gap-1', bordered ? 'btn-md' : 'btn-invisible !px-2', className)}
        style={{ anchorName: anchor } as CSSProperties}
      >
        <span className="sr-only">{label}: </span>
        <span className="text-fg">{modelLabel(value.model)}</span>
        <span aria-hidden>·</span>
        <span>
          {EFFORT_LABEL[value.effort] ?? value.effort}
          <span className="sr-only"> effort</span>
        </span>
        <TriangleDownIcon size={14} />
      </button>
      <div
        id={popId}
        popover="auto"
        role="dialog"
        aria-label={label}
        className="popover-panel anchored"
        style={{ positionAnchor: anchor, width: 'min(360px, 94vw)' } as CSSProperties}
      >
        <fieldset className="p-2">
          <legend className="px-2 pt-1 pb-1.5 text-xs font-semibold text-fg-muted">Model</legend>
          {models.map((m) => {
            const checked = value.model === m.id;
            return (
              <label key={m.id || 'default'} className="picker-option">
                <input type="radio" className="sr-only" name={`${popId}-model`} value={m.id} checked={checked} onChange={() => onChange({ ...value, model: m.id })} />
                <span className="pt-0.5 text-claude" aria-hidden>
                  {checked && <CheckIcon size={16} />}
                </span>
                <span className="min-w-0">
                  <span className={cx('block text-sm', checked && 'font-semibold')}>{m.label}</span>
                  <span className="block text-xs text-fg-muted">{m.description}</span>
                </span>
              </label>
            );
          })}
        </fieldset>
        <fieldset className="px-4 pt-3 pb-4 border-t border-line-muted">
          <legend className="sr-only">Effort</legend>
          <div className="text-xs font-semibold text-fg-muted mb-2" aria-hidden>
            Effort
          </div>
          <div className="segmented">
            {CLAUDE_EFFORTS.map((e) => (
              <label key={e}>
                <input type="radio" className="sr-only" name={`${popId}-effort`} value={e} checked={value.effort === e} onChange={() => onChange({ ...value, effort: e })} />
                {EFFORT_LABEL[e]}
              </label>
            ))}
          </div>
          <p className="mt-2 text-xs text-fg-muted" aria-live="polite">
            {EFFORT_HINT[value.effort] ?? ''}
          </p>
        </fieldset>
      </div>
    </>
  );
}
