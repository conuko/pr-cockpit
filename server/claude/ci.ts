// "Explain this failure": Claude reads a failing check's log next to the PR diff. No tools, no
// checkout: everything it sees is in the prompt, like the summaries.
import { db } from '../db.ts';
import { httpError } from '../errors.ts';
import type { CiAnalysis, CiAnalysisEntry } from '../../shared/types.ts';
import { ciKey } from '../../shared/ci.ts';
import { getFullPrFiles, getJobLogTail, getPrDetail } from '../github/pr.ts';
import { extractJson, saveRunResult, startRun, type LiveRun } from './runner.ts';
import type { ClaudeChoice } from '../../shared/claude.ts';
import { CiAnalysisSchema, jsonSchema } from './schemas.ts';
import { prData } from './untrusted.ts';
import { EMPTY_CWD, prHeader, renderDiff, storeSummary, summaryArgs } from './summary.ts';


export function listCiAnalyses(repo: string, number: number): CiAnalysisEntry[] {
  const rows = db
    .prepare(`SELECT head_sha, base_sha, json, created_at FROM summaries WHERE repo = ? AND number = ? AND kind = 'ci' ORDER BY created_at DESC`)
    .all(repo, number) as { head_sha: string; base_sha: string; json: string; created_at: string }[];
  const seen = new Set<string>();
  const out: CiAnalysisEntry[] = [];
  for (const r of rows) {
    if (seen.has(r.base_sha)) continue;
    seen.add(r.base_sha);
    const { checkName, ...json } = JSON.parse(r.json) as CiAnalysis & { checkName: string };
    out.push({ key: r.base_sha, checkName, headSha: r.head_sha, createdAt: r.created_at, json });
  }
  return out;
}

export function startCiAnalysis(repo: string, number: number, key: string, choice: ClaudeChoice): LiveRun {
  return startRun({ repo, number, kind: 'ci', mode: key, choice }, async (run, log) => {
    log('Loading the check, its log and the PR diff');
    const d = await getPrDetail(repo, number, { fresh: true });
    const check = d.checks.find((c) => ciKey(c) === key);
    if (!check) throw httpError(404, 'That check is no longer on the PR head. Refresh and try again.');
    if (check.state !== 'failure') throw httpError(400, `${check.name} did not fail.`);
    run.spec.headSha = d.item.headSha;
    db.prepare('UPDATE claude_runs SET head_sha = ? WHERE id = ?').run(d.item.headSha, run.id);
    const logTail = check.jobId ? await getJobLogTail(repo, check.jobId, 600).catch((err: Error) => ({ lines: [`(log unavailable: ${err.message})`], truncated: false })) : null;
    const files = await getFullPrFiles(repo, number, d.item.headSha);
    const diff = renderDiff(files, 90_000);
    const others = d.checks.filter((c) => c !== check && c.state === 'failure').map((c) => c.name);
    const prompt = [
      'A CI check failed on this pull request. Work out from the log why, and whether the PR\'s changes caused it.',
      prData([
        prHeader(d),
        '',
        `Failed check: ${check.name}${check.workflow ? ` (workflow ${check.workflow})` : ''}${check.app ? ` · ${check.app}` : ''} · conclusion ${check.conclusion ?? check.status}`,
        check.description ? `Check description: ${check.description}` : '',
        others.length ? `Other failing checks: ${others.slice(0, 10).join(', ')}` : '',
        '',
        logTail ? `Last ${logTail.lines.length} log lines${logTail.truncated ? ' (earlier lines cut)' : ''}:\n${logTail.lines.join('\n')}` : 'No log: this check is not a GitHub Actions job, so only its name and description are known.',
        '',
        `Files changed (${files.length}):`,
        files.map((f) => `- ${f.status} ${f.path} (+${f.additions} -${f.deletions})`).join('\n'),
        diff.omitted.length ? `\nNot included in the diff below:\n${diff.omitted.map((o) => `- ${o}`).join('\n')}` : '',
        '',
        'Diff:',
        diff.text,
      ]),
    ].join('\n');
    log(`Asking Claude about ${check.name}`);
    return {
      repo,
      number,
      kind: 'ci',
      headSha: d.item.headSha,
      cwd: EMPTY_CWD,
      prompt,
      args: summaryArgs(jsonSchema(CiAnalysisSchema), choice),
      onResult: (res, r) => {
        const raw = CiAnalysisSchema.parse(extractJson(res, r.text));
        const parsed: CiAnalysis = { ...raw, evidence: raw.evidence ?? [], locations: raw.locations ?? [] };
        storeSummary(repo, number, 'ci', d.item.headSha, key, { ...parsed, checkName: check.name });
        saveRunResult(r, parsed);
      },
    };
  });
}
