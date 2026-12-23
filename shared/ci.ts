import type { CheckItem } from './types.ts';

/** Stable key of a check across refreshes: the Actions job, else the check's name. */
export function ciKey(check: Pick<CheckItem, 'jobId' | 'name'>): string {
  return check.jobId ? `job:${check.jobId}` : `check:${check.name}`;
}
