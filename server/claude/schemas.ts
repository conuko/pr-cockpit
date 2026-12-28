import { z } from 'zod';

export const PrSummarySchema = z.object({
  oneLiner: z.string().describe('One sentence, max ~20 words: what the PR does'),
  summary: z.array(z.string()).describe('3-6 bullets on what changed and why'),
  risk: z.enum(['low', 'medium', 'high']).describe('Merge risk'),
  areas: z.array(z.string()).describe('Touched areas/modules, short names'),
  reviewFocus: z.array(z.string()).describe('Where a reviewer should look closely, with file paths'),
});

export const RereviewSchema = z.object({
  whatChanged: z.array(z.string()).describe('Bullets: what changed since the reviewer last reviewed'),
  comments: z
    .array(
      z.object({
        threadId: z.string(),
        status: z.enum(['addressed', 'partial', 'not_addressed', 'unclear']),
        note: z.string().describe('One sentence of evidence, citing file:line when possible'),
      }),
    )
    .describe('One entry per reviewer thread given in the input'),
  newConcerns: z.array(z.string()).describe('New problems the delta introduces, if any'),
});

const Severity = z.enum(['P0', 'P1', 'P2', 'P3']);

export const ReviewResultSchema = z.object({
  verdict: z.enum(['Ready', 'Needs changes', 'Blocked', 'Unverified']),
  summary: z.string().describe('Two or three sentences: overall risk and merge readiness'),
  reportMarkdown: z.string().describe('The full review report in markdown'),
  findings: z.array(
    z.object({
      severity: Severity,
      title: z.string(),
      file: z.string().nullable().describe('Repo-relative path, or null when not file-bound'),
      line: z.number().int().nullable().describe('Line number in the head version (RIGHT) or base version (LEFT)'),
      startLine: z.number().int().nullable().describe('First line of a multi-line range, else null'),
      side: z.enum(['LEFT', 'RIGHT']).describe('RIGHT unless the finding is about deleted code'),
      symbol: z.string().nullable(),
      axis: z.string(),
      evidence: z.string(),
      impact: z.string(),
      recommendation: z.string(),
      confidence: z.string(),
      suggestedComment: z
        .string()
        .describe('Ready-to-post review comment for that line: concise, specific, friendly, markdown, no "Issue n" numbering'),
      suggestion: z
        .string()
        .nullable()
        .describe(
          'Only for a side RIGHT finding with a small, certain fix: the exact code that replaces lines startLine..line (or just line) of the head version, keeping indentation, no fences. Else null',
        ),
    }),
  ),
  earlier: z
    .array(
      z.object({
        id: z.string().describe('The id from the list of earlier findings, like E3'),
        state: z.enum(['fixed', 'open', 'unclear']),
        line: z.number().int().nullable().describe('Where it is now in the head version; null when fixed or not bound to a line'),
        startLine: z.number().int().nullable().describe('First line of a multi-line range, else null'),
      }),
    )
    .optional()
    .describe('Only when the prompt lists earlier findings: one entry for each that is open or drafted'),
});

export const CiAnalysisSchema = z.object({
  verdict: z
    .enum(['caused_by_pr', 'flaky', 'infrastructure', 'unrelated', 'unclear'])
    .describe('caused_by_pr: the PR\'s changes break it; flaky: a timing or random failure; infrastructure: runner, network, registry or secrets; unrelated: broken on the base branch too; unclear: the log does not say'),
  summary: z.string().describe('One sentence a reviewer can read at a glance'),
  cause: z.string().describe('What failed and why, in two to four sentences, naming the failing step, test or command'),
  evidence: z.array(z.string()).optional().describe('Up to five short log lines (verbatim) that show the cause'),
  fix: z.string().describe('What to change or do next; say so when re-running is the fix'),
  locations: z
    .array(z.object({ path: z.string(), line: z.number().int().nullable() }))
    .optional()
    .describe('Files in this PR most likely involved, repo-relative; leave out when none'),
});

export function jsonSchema(schema: z.ZodType): string {
  const js = z.toJSONSchema(schema, { target: 'draft-7' }) as Record<string, unknown>;
  delete js.$schema;
  return JSON.stringify(js);
}
