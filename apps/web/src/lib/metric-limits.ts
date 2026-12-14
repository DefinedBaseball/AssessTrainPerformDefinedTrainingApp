/* ─────────────────────────────────────────────────────────────────────────
   POSSIBLE RANGES -- the web copy of apps/api/src/common/metric-limits.ts
   (keep the two the same).

   The API already refuses new impossible readings and leaves saved ones out
   of everything it serves. This copy covers what the browser reads straight
   from a report's content: typed (manual) numbers saved before the check
   existed are treated as blank boxes, so one 950-for-95.0 slip can't become
   the profile's Max.
   ───────────────────────────────────────────────────────────────────────── */

type Range = readonly [min: number, max: number];

const EXIT_VELO: Range = [0, 130];
const BAT_SPEED: Range = [0, 110];
const VELO: Range = [0, 110];
const PCT: Range = [0, 100];

export const METRIC_LIMITS: Record<string, Range> = {
  max_exit_velo: EXIT_VELO, avg_exit_velo: EXIT_VELO,
  launch_angle: [-90, 90], distance: [0, 650], max_distance: [0, 650],
  spray_angle: [-180, 180], spray_dist: [0, 650], spray_x: [-700, 700], spray_z: [-700, 700],
  hang_time: [0, 15], smash_factor: [0, 3],
  squared_up_pct: PCT, hard_hit_pct: PCT, ld_pct: PCT, poi_depth: [-48, 72],
  bat_speed: BAT_SPEED, max_bat_speed: BAT_SPEED, avg_bat_speed: BAT_SPEED,
  peak_hand_speed: [0, 60], attack_angle: [-90, 90], plane_angle: [-90, 90], vertical_bat_angle: [-90, 90],
  time_to_contact: [0, 1], rotational_accel_g: [0, 80], rotational_accel: [0, 80], power_output: [0, 80],
  on_plane_efficiency: PCT, early_connection: [0, 180], connection_at_impact: [0, 180],
  connection_score: [0, 100], rotation_score: [0, 100], plane_score: [0, 100],
  trackman_pitch: VELO, fb_max_velo: VELO, fb_avg_velo: VELO, spin_rate: [0, 4500],
  h_break: [-40, 40], v_break: [-40, 40], release_height: [0, 10], extension: [0, 10],
  catcher_velo: VELO, infield_velo: VELO, outfield_velo: VELO,
  pop_time: [1.2, 6], exchange_time: [0.2, 3], sprint_60: [5, 15], sprint_10: [1, 5],
};

/** True unless `metricType` has a range and `value` is outside it. */
export function isPossibleReading(metricType: string, value: number): boolean {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  const r = METRIC_LIMITS[metricType];
  return !r || (value >= r[0] && value <= r[1]);
}

/* Typed boxes the Defense / S&C tabs read straight from a report (Hitting and
   Pitching boxes go through helpers.ts). Mirrors the API's
   reports/typed-limits.ts, which refuses new impossible ones at save. */
const throwBoxes = (root: string, metric: string): [string, string][] =>
  ['best', 'avg', 'attempts'].map((k) => [`${root}.${k}`, metric]);
const defenseBoxes = (root: string, velo: string): [string, string][] => [
  [`${root}.manualSnapshot.armStrength.primary`, velo],
  [`${root}.manualSnapshot.armStrength.secondary`, velo],
  [`${root}.manualSnapshot.armStrength.tertiary`, velo],
  ...throwBoxes(`${root}.arm.velocity`, velo),
  [`${root}.manualSnapshot.range.primary`, 'sprint_60'],
  [`${root}.manualSnapshot.range.secondary`, 'sprint_10'],
];
const TYPED_BOXES: [string, string][] = [
  ...throwBoxes('catchingAssessment.throwing.velocity', 'catcher_velo'),
  ...throwBoxes('catchingAssessment.throwing.popTime2B', 'pop_time'),
  ...throwBoxes('catchingAssessment.throwing.exchangeTime', 'exchange_time'),
  ...defenseBoxes('infieldAssessment', 'infield_velo'),
  ...defenseBoxes('outfieldAssessment', 'outfield_velo'),
  ['strengthConditioning.speed.sixty', 'sprint_60'],
  ['strengthConditioning.speed.ten', 'sprint_10'],
];

/** A box's value, or null when it holds a number that can't be real. */
function blankIfImpossible(v: unknown, metric: string): unknown {
  if (v == null || v === '') return v;
  const n = typeof v === 'number' ? v : Number(String(v).trim());
  if (!Number.isFinite(n) || n === 0) return v;   // text / blank-as-0: left as is
  return isPossibleReading(metric, n) ? v : null;
}

/**
 * Parsed report content with every impossible typed defense / speed number
 * blanked (a copy -- the input is not changed). Use where a tab shows those
 * boxes, so one saved before the save check existed reads as blank.
 */
export function blankImpossibleTyped<T>(content: T): T {
  if (!content || typeof content !== 'object') return content;
  const out = structuredClone(content) as any;
  for (const [path, metric] of TYPED_BOXES) {
    const keys = path.split('.');
    const last = keys.pop()!;
    let node = out;
    for (const k of keys) { node = node?.[k]; if (node == null || typeof node !== 'object') break; }
    if (node == null || typeof node !== 'object' || !(last in node)) continue;
    const v = node[last];
    node[last] = Array.isArray(v) ? v.map((x) => blankIfImpossible(x, metric)) : blankIfImpossible(v, metric);
  }
  return out;
}
