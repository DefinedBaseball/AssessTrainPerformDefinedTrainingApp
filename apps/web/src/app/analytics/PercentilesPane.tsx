'use client';

/* ─────────────────────────────────────────────────────────────────────────
   Data -> Academy Percentiles (coaches only).

   The academy's OWN P10 / P25 / P50 / P75 / P90 for each metric and age
   group, from its athletes' report results, with the benchmark row the
   profile colours use beside it. Reference only: profiles keep grading
   against the benchmarks until the academy's numbers are trusted.

   Each athlete counts once per age group: their best result while in it.
   Groups with fewer than MIN_SOLID athletes are shown faded -- too few to
   lean on yet.
   ───────────────────────────────────────────────────────────────────────── */
import { useEffect, useMemo, useState } from 'react';
import * as api from '@/lib/api';
import { benchmarkRow } from '@/lib/age-norms';
import styles from './page.module.css';

const MIN_SOLID = 10;

const METRIC_LABEL: Record<string, { label: string; unit: string }> = {
  max_exit_velo: { label: 'Max Exit Velo', unit: 'mph' },
  avg_exit_velo: { label: 'Avg Exit Velo', unit: 'mph' },
  max_bat_speed: { label: 'Max Bat Speed', unit: 'mph' },
  avg_bat_speed: { label: 'Avg Bat Speed', unit: 'mph' },
  fb_max_velo: { label: 'FB Max Velo', unit: 'mph' },
  fb_avg_velo: { label: 'FB Avg Velo', unit: 'mph' },
  infield_velo: { label: 'Infield Velo', unit: 'mph' },
  outfield_velo: { label: 'Outfield Velo', unit: 'mph' },
  catcher_velo: { label: 'Catcher Velo', unit: 'mph' },
  pop_time: { label: 'Pop Time', unit: 'sec' },
  exchange_time: { label: 'Exchange Time', unit: 'sec' },
  sprint_60: { label: '60-Yard Dash', unit: 'sec' },
  sprint_10: { label: '10-Yard Sprint', unit: 'sec' },
};

const WINDOWS: { value: api.AcademyPercentiles['window']; label: string }[] = [
  { value: 'all', label: 'All time' },
  { value: 'season', label: 'This season' },
  { value: '12m', label: 'Last 12 months' },
];

const groupLabel = (g: string) => (g.startsWith('C') ? `College Yr ${g.slice(1)}` : `Age ${g}`);
const fmt = (v: number, unit: string) => (unit === 'sec' ? v.toFixed(2) : v.toFixed(1));

function csvOf(data: api.AcademyPercentiles) {
  const lines = ['Metric,Group,Athletes,P10,P25,P50,P75,P90,Benchmark P10,Benchmark P25,Benchmark P50,Benchmark P75,Benchmark P90'];
  for (const m of data.metrics) {
    for (const r of m.rows) {
      const b = benchmarkRow(m.key, r.group);
      lines.push([METRIC_LABEL[m.key]?.label ?? m.key, groupLabel(r.group), r.athletes, ...r.pcts, ...(b ?? ['', '', '', '', ''])].join(','));
    }
  }
  return lines.join('\n');
}

export function PercentilesPane() {
  const [range, setRange] = useState<api.AcademyPercentiles['window']>('all');
  const [data, setData] = useState<api.AcademyPercentiles | null>(null);
  const [metric, setMetric] = useState('max_exit_velo');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    setError('');
    api.getAcademyPercentiles(range)
      .then(setData)
      .catch((e) => setError(e?.message || 'Could not load percentiles'))
      .finally(() => setLoading(false));
  }, [range]);

  const current = useMemo(() => data?.metrics.find((m) => m.key === metric) ?? null, [data, metric]);
  const meta = METRIC_LABEL[metric] ?? { label: metric, unit: '' };

  const downloadCsv = () => {
    if (!data) return;
    const blob = new Blob([csvOf(data)], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `academy-percentiles-${range}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  return (
    <div className={styles.card} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className={styles.cardHeader}>
        <div>
          <h3 className={styles.cardTitle}>Academy Percentiles</h3>
          <p className={styles.cardDesc}>
            Your athletes&apos; own percentiles by age, from report results, next to the benchmark row the profile
            colours use. Reference only: profiles still grade against the benchmarks. Each athlete counts once per
            age group (their best while in it); groups under {MIN_SOLID} athletes are faded.
            {data ? ` ${data.athletes} athlete${data.athletes === 1 ? '' : 's'} with results.` : ''}
          </p>
        </div>
        <button type="button" className={styles.btnSecondary} onClick={downloadCsv} disabled={!data}>Download CSV</button>
      </div>

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <select className={styles.select} value={metric} onChange={(e) => setMetric(e.target.value)} aria-label="Metric">
          {(data?.metrics ?? Object.keys(METRIC_LABEL).map((key) => ({ key, rows: [] as unknown[] }))).map((m) => (
            <option key={m.key} value={m.key}>
              {METRIC_LABEL[m.key]?.label ?? m.key}{data ? ` (${m.rows.length ? `${m.rows.length} group${m.rows.length === 1 ? '' : 's'}` : 'no data'})` : ''}
            </option>
          ))}
        </select>
        <select className={styles.select} value={range} onChange={(e) => setRange(e.target.value as api.AcademyPercentiles['window'])} aria-label="Results from">
          {WINDOWS.map((w) => <option key={w.value} value={w.value}>{w.label}</option>)}
        </select>
      </div>

      {error && <div className={styles.cardDesc} style={{ color: 'var(--danger, #E11D48)' }}>{error}</div>}
      {loading && !data && <div className={styles.empty}>Loading…</div>}
      {current && current.rows.length === 0 && (
        <div className={styles.empty}>No {meta.label} results for athletes with a birthday or grad year{range === 'all' ? '' : ' in this window'}.</div>
      )}
      {current && current.rows.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table className={styles.dsTable}>
            <thead>
              <tr>
                <th>Group</th>
                <th>Athletes</th>
                {['P10', 'P25', 'P50', 'P75', 'P90'].map((p) => <th key={p}>{p}</th>)}
                <th>Benchmark P10 · P25 · P50 · P75 · P90</th>
              </tr>
            </thead>
            <tbody>
              {current.rows.map((r) => {
                const b = benchmarkRow(metric, r.group);
                return (
                  <tr key={r.group} style={{ opacity: r.athletes < MIN_SOLID ? 0.55 : 1 }}>
                    <td style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{groupLabel(r.group)}</td>
                    <td>{r.athletes}</td>
                    {r.pcts.map((v, i) => {
                      /* Arrow vs the benchmark at the same percentile: ▲ better, ▼ worse. */
                      const ref = b?.[i];
                      const better = ref == null ? null : current.lowerBetter ? v < ref : v > ref;
                      return (
                        <td key={i} style={{ whiteSpace: 'nowrap' }}>
                          {fmt(v, meta.unit)}
                          {better !== null && Math.abs(v - (ref as number)) > 0.005 && (
                            <span style={{ marginLeft: 4, color: better ? '#16A34A' : '#E11D48' }} aria-label={better ? 'above benchmark' : 'below benchmark'}>
                              {better ? '▲' : '▼'}
                            </span>
                          )}
                        </td>
                      );
                    })}
                    <td className={styles.cardDesc} style={{ whiteSpace: 'nowrap' }}>
                      {b ? b.map((v) => fmt(v, meta.unit)).join(' · ') : '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className={styles.cardDesc}>
        {meta.unit === 'sec' ? 'Times: lower is better, so P90 is the fastest.' : `Values in ${meta.unit}.`} ▲ / ▼ = above / below the benchmark at the same percentile.
      </div>
    </div>
  );
}
