import { CreditCardIcon } from '@primer/octicons-react';
import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { modelLabel } from '../../../shared/claude';
import type { SpendReport } from '../../../shared/types';
import { KIND_LABEL } from '../components/ClaudePanel';
import { cx, EmptyState, ErrorBanner, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { Link, prUrl } from '../lib/router';

const RANGES = [7, 30, 90] as const;

/** Cents, and a third digit where cents alone would hide the amount. */
const usd = (n: number) => `$${n.toFixed(n > 0 && n < 0.1 ? 3 : 2)}`;

/** What Claude runs cost: totals, a day-by-day column chart, and where the money went. */
export function SpendPage() {
  const [days, setDays] = useState<(typeof RANGES)[number]>(() => RANGES.find((r) => String(r) === localStorage.getItem('cockpit.spendDays')) ?? 30);
  const report = useQuery({ queryKey: ['spend', days], queryFn: () => api.spend(days) });
  const pick = (d: (typeof RANGES)[number]) => {
    setDays(d);
    localStorage.setItem('cockpit.spendDays', String(d));
  };

  return (
    <div className="max-w-[1100px] mx-auto px-4 sm:px-6 py-6 flex flex-col gap-6">
      <div className="flex items-center gap-3 flex-wrap">
        <h1 className="text-xl font-semibold flex items-center gap-2">
          <CreditCardIcon size={20} /> Claude spend
        </h1>
        <div className="ml-auto flex rounded-md border border-line overflow-hidden" role="group" aria-label="Time range">
          {RANGES.map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={days === d}
              onClick={() => pick(d)}
              className={cx('h-8 px-3 text-sm border-l border-line first:border-l-0', days === d ? 'bg-neutral text-fg font-semibold' : 'text-fg-muted hover:text-fg')}
            >
              {d} days
            </button>
          ))}
        </div>
      </div>
      {report.error && <ErrorBanner error={report.error} />}
      {report.isLoading && (
        <div className="flex items-center gap-2 text-fg-muted py-16 justify-center">
          <Spinner /> Adding up runs…
        </div>
      )}
      {report.data && (report.data.total.runs === 0 ? <EmptyState icon={<CreditCardIcon size={32} />} title={`No Claude runs in the last ${days} days`} /> : <Report r={report.data} />)}
    </div>
  );
}

function Report({ r }: { r: SpendReport }) {
  const priced = r.total.runs - r.unpriced;
  return (
    <>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Stat label={`Spent, last ${r.days} days`} value={usd(r.total.costUsd)} />
        <Stat label="Runs" value={r.total.runs.toLocaleString()} />
        <Stat label="Average per run" value={priced ? usd(r.total.costUsd / priced) : '–'} />
        <Stat label="Claude time" value={`${Math.round(r.total.durationMs / 60_000).toLocaleString()} min`} />
      </div>
      <section className="box p-4" aria-labelledby="spend-daily">
        <h2 id="spend-daily" className="text-sm font-semibold mb-3">
          Spend per day
        </h2>
        <DailyColumns r={r} />
      </section>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Breakdown title="By kind" rows={r.byKind.map((k) => ({ key: k.kind, label: KIND_LABEL[k.kind] ?? k.kind, costUsd: k.costUsd, runs: k.runs }))} total={r.total.costUsd} />
        <Breakdown title="By model" rows={r.byModel.map((m) => ({ key: m.model ?? 'default', label: m.model ? modelLabel(m.model) : 'CLI default', costUsd: m.costUsd, runs: m.runs }))} total={r.total.costUsd} />
      </div>
      <Breakdown
        title="Most expensive pull requests"
        rows={r.topPrs.map((p) => ({
          key: `${p.repo}#${p.number}`,
          label: (
            <Link to={prUrl(p.repo, p.number)} className="truncate">
              <span className="mono text-fg-muted">{p.repo.split('/')[1]}#{p.number}</span> {p.title ?? ''}
            </Link>
          ),
          costUsd: p.costUsd,
          runs: p.runs,
        }))}
        total={r.total.costUsd}
      />
      {r.unpriced > 0 && (
        <p className="text-xs text-fg-muted">
          {r.unpriced} run{r.unpriced === 1 ? '' : 's'} finished without a cost (cancelled before Claude answered, or an older Claude Code), counted as $0.
        </p>
      )}
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="box px-4 py-3">
      <div className="text-xs text-fg-muted">{label}</div>
      <div className="text-2xl font-semibold mt-0.5 tabular-nums">{value}</div>
    </div>
  );
}

/** One series, so no legend: columns from one baseline, a tooltip per day, the table under it. */
function DailyColumns({ r }: { r: SpendReport }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(...r.byDay.map((d) => d.costUsd), 0.01);
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const H = 180;
  const label = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString('en', { month: 'short', day: 'numeric' });
  const every = Math.ceil(r.byDay.length / 10);
  return (
    <>
      <div className="flex gap-2">
        <div className="relative w-12 shrink-0 text-right text-xs text-fg-muted tabular-nums" style={{ height: H }} aria-hidden>
          {ticks.map((t) => (
            <span key={t} className="absolute right-0 -translate-y-1/2" style={{ top: H - (t / top) * H }}>
              {usd(t)}
            </span>
          ))}
        </div>
        <div className="relative flex-1 min-w-0">
          <div className="absolute inset-x-0 top-0" style={{ height: H }} aria-hidden>
            {ticks.map((t) => (
              <div key={t} className="absolute inset-x-0 border-t border-line-muted" style={{ top: H - (t / top) * H }} />
            ))}
          </div>
          <ol className="relative flex items-end gap-0.5" style={{ height: H }} aria-label="Spend per day" onMouseLeave={() => setHover(null)}>
            {r.byDay.map((d, i) => (
              <li
                key={d.day}
                className="relative flex-1 h-full flex items-end justify-center"
                onMouseEnter={() => setHover(i)}
                aria-label={`${label(d.day)}: ${usd(d.costUsd)}, ${d.runs} run${d.runs === 1 ? '' : 's'}`}
              >
                <span
                  className={cx('block w-full max-w-6 rounded-t bg-accent-emphasis transition-opacity', hover !== null && hover !== i && 'opacity-60')}
                  style={{ height: d.costUsd > 0 ? Math.max(2, (d.costUsd / top) * H) : 0 }}
                />
                {hover === i && (
                  <span
                    role="tooltip"
                    className={cx(
                      'absolute bottom-full mb-1 z-10 whitespace-nowrap rounded-md border border-line bg-overlay px-2 py-1 text-xs shadow-lg',
                      i < r.byDay.length / 2 ? 'left-0' : 'right-0',
                    )}
                  >
                    <span className="font-semibold">{label(d.day)}</span> · {usd(d.costUsd)} · {d.runs} run{d.runs === 1 ? '' : 's'}
                  </span>
                )}
              </li>
            ))}
          </ol>
          <div className="flex gap-0.5 mt-1 text-xs text-fg-muted" aria-hidden>
            {r.byDay.map((d, i) => (
              <span key={d.day} className="flex-1 text-center whitespace-nowrap overflow-visible">
                {i % every === 0 && <span className={cx(i % (every * 2) !== 0 && 'hidden sm:inline')}>{label(d.day)}</span>}
              </span>
            ))}
          </div>
        </div>
      </div>
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer text-fg-muted text-xs">Show as a table</summary>
        <table className="mt-2 w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-fg-muted">
              <th className="font-medium py-1">Day</th>
              <th className="font-medium py-1 text-right">Runs</th>
              <th className="font-medium py-1 text-right">Cost</th>
            </tr>
          </thead>
          <tbody>
            {r.byDay
              .filter((d) => d.runs)
              .map((d) => (
                <tr key={d.day} className="border-t border-line-muted">
                  <td className="py-1">{label(d.day)}</td>
                  <td className="py-1 text-right tabular-nums">{d.runs}</td>
                  <td className="py-1 text-right tabular-nums">{usd(d.costUsd)}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </details>
    </>
  );
}

function niceStep(max: number): number {
  const raw = max / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const n = raw / pow;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * pow;
}

function Breakdown({ title, rows, total }: { title: string; rows: { key: string; label: ReactNode; costUsd: number; runs: number }[]; total: number }) {
  return (
    <section className="box" aria-label={title}>
      <h2 className="box-header px-4 h-10 flex items-center text-sm font-semibold">{title}</h2>
      <table className="w-full text-sm">
        <thead className="sr-only">
          <tr>
            <th>Name</th>
            <th>Runs</th>
            <th>Cost</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className="border-t border-line-muted first:border-t-0">
              <td className="px-4 py-2 max-w-0 w-full">
                <div className="truncate">{row.label}</div>
                <div className="mt-1 h-1 rounded-full bg-neutral overflow-hidden" aria-hidden>
                  <div className="h-full rounded-full bg-accent-emphasis" style={{ width: `${total ? (row.costUsd / total) * 100 : 0}%` }} />
                </div>
              </td>
              <td className="px-2 py-2 text-right text-fg-muted tabular-nums whitespace-nowrap">
                {row.runs} run{row.runs === 1 ? '' : 's'}
              </td>
              <td className="px-4 py-2 text-right font-semibold tabular-nums whitespace-nowrap">{usd(row.costUsd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
