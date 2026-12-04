/* Data -> Academy Percentiles: the academy's OWN P10-P90 per age group,
   built from its athletes' report results. For coaches to compare with the
   benchmark tables (web lib/age-norms.ts) -- it does NOT feed the profile
   colours, which keep grading against the benchmarks.

   Age groups follow the same rules as the colours:
     - high schoolers by age on the day of the result (whole years, capped
       at 18 until June 1 of their grad year);
     - after that, College Yr 1-4 by years out of high school;
     - no birthday -> age estimated from the grad year (18.4 at graduation);
     - neither -> left out.
   Each athlete counts ONCE per group per metric: their best result while
   in that group (fastest for times). */

export const PERCENTILE_METRICS: { key: string; lowerBetter: boolean }[] = [
  { key: 'max_exit_velo', lowerBetter: false },
  { key: 'avg_exit_velo', lowerBetter: false },
  { key: 'max_bat_speed', lowerBetter: false },
  { key: 'avg_bat_speed', lowerBetter: false },
  { key: 'fb_max_velo', lowerBetter: false },
  { key: 'fb_avg_velo', lowerBetter: false },
  { key: 'infield_velo', lowerBetter: false },
  { key: 'outfield_velo', lowerBetter: false },
  { key: 'catcher_velo', lowerBetter: false },
  { key: 'pop_time', lowerBetter: true },
  { key: 'exchange_time', lowerBetter: true },
  { key: 'sprint_60', lowerBetter: true },
  { key: 'sprint_10', lowerBetter: true },
];

/** Grad-year sentinels (web lib/api.ts GRAD_COLLEGE / GRAD_PRO): not a class. */
const SENTINEL_GRAD_YEARS = new Set([9001, 9002]);
const YEAR_MS = 365.2425 * 86400000;
const GRAD_AGE = 18.4;

export interface PercentileAthlete {
  birthDate: string | null;
  gradYear: number | null;
}

/** "13".."18" for ages, "C1".."C4" for College Yr 1-4, or null. */
export function ageGroupOn(a: PercentileAthlete, at: Date): string | null {
  const b = a.birthDate ? new Date(`${a.birthDate.slice(0, 10)}T00:00:00Z`) : null;
  const age = b && !Number.isNaN(b.getTime()) ? (at.getTime() - b.getTime()) / YEAR_MS : null;
  const grad = a.gradYear && !SENTINEL_GRAD_YEARS.has(a.gradYear) ? a.gradYear : null;
  if (grad) {
    const yearsOut = (at.getTime() - Date.UTC(grad, 5, 1)) / YEAR_MS;
    if (yearsOut >= 0) return `C${Math.min(4, Math.max(1, Math.ceil(yearsOut)))}`;
    const est = age ?? GRAD_AGE + yearsOut;
    const whole = Math.min(18, Math.floor(est));
    return whole >= 6 ? String(whole) : null;
  }
  if (age === null) return null;
  if (age >= 18.5) {
    const yr = Math.ceil(age - 18.5);
    return yr <= 4 ? `C${Math.max(1, yr)}` : null;
  }
  const whole = Math.floor(age);
  return whole >= 6 ? String(whole) : null;
}

/** Linear-interpolated percentile (0-100) of an ascending list. */
export function percentileOf(sorted: number[], p: number): number {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * (p / 100);
  const lo = Math.floor(pos);
  const hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export interface PercentileRow {
  group: string;
  athletes: number;
  /** [P10, P25, P50, P75, P90]; for times P90 is the FASTEST (benchmark convention). */
  pcts: [number, number, number, number, number];
}

const groupOrder = (g: string) => (g.startsWith('C') ? 100 + Number(g.slice(1)) : Number(g));

/** Group every (athlete, value, date) result into per-group percentile rows. */
export function buildPercentileRows(
  results: { playerId: string; value: number; at: Date }[],
  athletes: Map<string, PercentileAthlete>,
  lowerBetter: boolean,
): PercentileRow[] {
  const best = new Map<string, Map<string, number>>(); // group -> player -> best
  for (const r of results) {
    if (!Number.isFinite(r.value) || r.value <= 0) continue;
    const a = athletes.get(r.playerId);
    if (!a) continue;
    const g = ageGroupOn(a, r.at);
    if (!g) continue;
    let m = best.get(g);
    if (!m) best.set(g, (m = new Map()));
    const prev = m.get(r.playerId);
    if (prev === undefined || (lowerBetter ? r.value < prev : r.value > prev)) m.set(r.playerId, r.value);
  }
  const ps = lowerBetter ? [90, 75, 50, 25, 10] : [10, 25, 50, 75, 90];
  return [...best.entries()]
    .sort((a, b) => groupOrder(a[0]) - groupOrder(b[0]))
    .map(([group, m]) => {
      const vals = [...m.values()].sort((x, y) => x - y);
      const pcts = ps.map((p) => Math.round(percentileOf(vals, p) * 100) / 100) as PercentileRow['pcts'];
      return { group, athletes: vals.length, pcts };
    });
}
