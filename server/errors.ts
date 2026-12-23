/** An error the API answers with this HTTP status instead of 500. */
export function httpError(status: number, message: string): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

/**
 * The status for an error thrown while answering a request: its own, or the one GitHub's GraphQL
 * errors stand for (they come with HTTP 200 and only name a type).
 */
export function errorStatus(err: unknown): number {
  const { status, errors } = err as { status?: unknown; errors?: { type?: string }[] };
  if (typeof status === 'number' && status >= 400 && status < 600) return status;
  const types = Array.isArray(errors) ? errors.map((e) => e.type) : [];
  if (types.includes('NOT_FOUND')) return 404;
  if (types.includes('FORBIDDEN') || types.includes('INSUFFICIENT_SCOPES')) return 403;
  if (types.includes('RATE_LIMITED')) return 429;
  return 500;
}
