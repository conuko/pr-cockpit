import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Settings } from '../../../shared/types';
import { CHOICE_KEYS, type ClaudeChoice, type ClaudeFeature } from '../../../shared/claude';
import { api } from './api';

/**
 * The model and effort for one Claude feature. Changing it saves it as that feature's default, so the
 * next run starts with the same choice (as in the Claude Code app). `choice` is null until settings load,
 * and runs started then use the saved default on the server.
 */
export function useClaudeChoice(feature: ClaudeFeature): [ClaudeChoice | null, (c: ClaudeChoice) => void] {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ['settings'], queryFn: api.settings });
  const keys = CHOICE_KEYS[feature];
  const save = useMutation({
    mutationFn: (c: ClaudeChoice) => api.saveSettings({ [keys.model]: c.model, [keys.effort]: c.effort }),
    onMutate: async (c) => {
      await qc.cancelQueries({ queryKey: ['settings'] });
      const before = qc.getQueryData<Settings>(['settings']);
      if (before) qc.setQueryData<Settings>(['settings'], { ...before, [keys.model]: c.model, [keys.effort]: c.effort });
      return { before };
    },
    onError: (_err, _c, ctx) => {
      if (ctx?.before) qc.setQueryData(['settings'], ctx.before);
    },
    onSuccess: (s) => qc.setQueryData(['settings'], s),
  });
  const s = settings.data;
  return [s ? { model: s[keys.model], effort: s[keys.effort] } : null, save.mutate];
}
