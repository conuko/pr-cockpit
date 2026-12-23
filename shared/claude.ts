// Model and effort choices for Claude runs, shared by the server (validation, CLI flags) and the web app (picker labels).

export type ClaudeFeature = 'review' | 'summary' | 'chat';

export interface ClaudeChoice {
  /** Full model ID, or '' for the Claude Code default. */
  model: string;
  /** One of CLAUDE_EFFORTS, or '' for the Claude Code default. */
  effort: string;
}

export interface ClaudeModelOption {
  id: string;
  label: string;
  description: string;
}

/** Offered until the installed CLI has named its own models, or when it can't. */
export const CLAUDE_MODELS: ClaudeModelOption[] = [
  { id: '', label: 'Default', description: 'Whatever Claude Code uses by default' },
  { id: 'claude-fable-5-2', label: 'Fable 5.2', description: 'Most capable, for the hardest reviews' },
  { id: 'claude-opus-5-6', label: 'Opus 5.6', description: 'Deep reasoning for complex changes' },
  { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6', description: 'Fast and capable for everyday work' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', description: 'Fastest, for quick answers' },
];

export const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

export const EFFORT_LABEL: Record<string, string> = {
  '': 'Default',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
};

/** Settings keys that hold each feature's saved choice. */
export const CHOICE_KEYS = {
  review: { model: 'claudeModelReview', effort: 'claudeEffortReview' },
  summary: { model: 'claudeModelSummary', effort: 'claudeEffortSummary' },
  chat: { model: 'claudeModelChat', effort: 'claudeEffortChat' },
} as const satisfies Record<ClaudeFeature, { model: string; effort: string }>;

/** "Opus 5.5" for a known ID, alias or the name Claude reports ("claude-opus-5-5[1m]"); the raw name otherwise. */
export function modelLabel(id: string | null | undefined): string {
  if (!id) return 'Default';
  const base = id.replace(/\[.*\]$/, '');
  const known = CLAUDE_MODELS.find((m) => m.id && m.id === base);
  if (known) return known.label;
  const m = /^claude-(fable|mythos|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(base);
  if (m) return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
  if (/^(fable|opus|sonnet|haiku)$/.test(base)) return base[0].toUpperCase() + base.slice(1);
  return base;
}

// A model name goes to `claude --model <name>`: it must not look like a flag or hold anything but a model name.
const MODEL_RE = /^[a-z0-9][a-z0-9.\-_[\]]{0,79}$/i;

/**
 * Picker options from the CLI's own model list, or null when it holds none. Older models, which the
 * CLI marks as overflow, are left out. IDs are full names, so a saved choice stays the same model.
 */
export function modelOptions(raw: unknown): ClaudeModelOption[] | null {
  if (!Array.isArray(raw)) return null;
  const options = new Map<string, ClaudeModelOption>();
  for (const m of raw as { value?: unknown; resolvedModel?: unknown; displayName?: unknown; description?: unknown; overflow?: unknown }[]) {
    if (!m || m.value === 'default' || m.overflow) continue;
    const id = m.resolvedModel ?? m.value;
    if (typeof id !== 'string' || !MODEL_RE.test(id) || options.has(id)) continue;
    options.set(id, {
      id,
      label: typeof m.displayName === 'string' && m.displayName ? m.displayName : modelLabel(id),
      description: typeof m.description === 'string' ? m.description : '',
    });
  }
  return options.size ? [CLAUDE_MODELS[0], ...options.values()] : null;
}

/**
 * Reads `{ model, effort }` from a request body. Missing fields fall back to `fallback`;
 * a value that is not a model name or a known effort throws.
 */
export function parseClaudeChoice(input: unknown, fallback: ClaudeChoice): ClaudeChoice {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const model = o.model === undefined ? fallback.model : o.model;
  const effort = o.effort === undefined ? fallback.effort : o.effort;
  if (typeof model !== 'string' || (model !== '' && !MODEL_RE.test(model))) throw new Error(`Unknown model: ${String(model).slice(0, 80)}`);
  if (typeof effort !== 'string' || (effort !== '' && !(CLAUDE_EFFORTS as readonly string[]).includes(effort))) {
    throw new Error(`Unknown effort: ${String(effort).slice(0, 20)}. Use ${CLAUDE_EFFORTS.join(', ')}.`);
  }
  return { model, effort };
}

/** CLI flags for a choice; empty values leave Claude Code's own default. */
export function modelArgs(choice: ClaudeChoice): string[] {
  const args: string[] = [];
  if (choice.model) args.push('--model', choice.model);
  if (choice.effort) args.push('--effort', choice.effort);
  return args;
}
