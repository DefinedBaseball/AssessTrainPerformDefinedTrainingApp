/* ─────────────────────────────────────────────────────────────────────────
   Typed report numbers vs. what's possible (common/metric-limits).

   A coach typing 950 for 95.0 in Max Exit Velo would otherwise become the
   athlete's Max (a typed max beats the CSV's), top the leaderboard and
   colour the profile. The save is refused with the field named instead.

   Only values the coach CHANGED are checked: an old report that already
   carries an impossible number can still be edited (notes, videos ...)
   without first fixing it -- that number is ignored on the read side.
   ───────────────────────────────────────────────────────────────────────── */
import { METRIC_LIMITS, describeRange } from '../../common/metric-limits';

export type TypedField = { path: string[]; metric: string; label: string };
type Field = TypedField;

const f = (path: string, metric: string, label: string): Field => ({ path: path.split('.'), metric, label });

const HITTING: Field[] = [
  ...(['manualBattedBall', 'manualHitTrax'] as const).flatMap((box) => {
    const card = box === 'manualHitTrax' ? 'HitTrax' : 'Full Swing';
    return [
      f(`${box}.avg_exit_velo`, 'avg_exit_velo', `${card} Avg Exit Velo`),
      f(`${box}.max_exit_velo`, 'max_exit_velo', `${card} Max Exit Velo`),
      f(`${box}.launch_angle`, 'launch_angle', `${card} Launch Angle`),
      f(`${box}.distance`, 'distance', `${card} Distance`),
      f(`${box}.max_distance`, 'max_distance', `${card} Max Distance`),
    ];
  }),
  f('manualBattedBall.squared_up_pct', 'squared_up_pct', 'Squared Up %'),
  f('manualBattedBall.smash_factor', 'smash_factor', 'Smash Factor'),
  f('manualHitTrax.ld_pct', 'ld_pct', 'Line Drive %'),
  f('manualSwingMetrics.max_bat_speed', 'max_bat_speed', 'Max Bat Speed'),
  f('manualSwingMetrics.avg_bat_speed', 'avg_bat_speed', 'Avg Bat Speed'),
  f('manualSwingMetrics.attack_angle', 'attack_angle', 'Attack Angle'),
  f('manualSwingMetrics.plane_angle', 'plane_angle', 'Tilt (Plane Angle)'),
  f('manualSwingMetrics.time_to_contact', 'time_to_contact', 'Time to Contact'),
  f('manualSwingMetrics.on_plane_efficiency', 'on_plane_efficiency', 'On-Plane Efficiency'),
  f('manualSwingMetrics.rotational_accel_g', 'rotational_accel_g', 'Rotational Acceleration'),
  f('manualSwingMetrics.rotational_acceleration', 'power_output', 'Power (Kwh)'),
  f('manualSwingMetrics.plane_score', 'plane_score', 'Plane Score'),
  f('manualSwingMetrics.connection_score', 'connection_score', 'Connection Score'),
  f('manualSwingMetrics.rotation_score', 'rotation_score', 'Rotation Score'),
  f('manualSwingMetrics.early_connection', 'early_connection', 'Early Connection'),
  f('manualSwingMetrics.connection_at_impact', 'connection_at_impact', 'Connection at Impact'),
];

const PITCH_TYPES: [string, string][] = [
  ['Fastball', 'Fastball'], ['Sinker', 'Sinker'], ['Cutter', 'Cutter'], ['Slider', 'Slider'],
  ['Curveball', 'Curveball'], ['ChangeUp', 'Changeup'], ['Splitter', 'Splitter'],
];
const PITCHING: Field[] = PITCH_TYPES.map(([key, label]) => f(`manualPitchMax.${key}`, 'fb_max_velo', `${label} Max Velo`));

/* A throw typed as attempts (+ the best the form works out from them):
   every box is checked. */
const throwBoxes = (root: string, metric: string, label: string): Field[] => [
  f(`${root}.best`, metric, label),
  f(`${root}.attempts`, metric, `${label} attempt`),
];

const defense = (root: string, velo: string): Field[] => [
  f(`${root}.manualSnapshot.armStrength.primary`, velo, 'Max Velocity'),
  f(`${root}.manualSnapshot.armStrength.secondary`, velo, 'Avg Velocity'),
  f(`${root}.manualSnapshot.armStrength.tertiary`, velo, 'Pull Down Velocity'),
  ...throwBoxes(`${root}.arm.velocity`, velo, 'Arm Velocity'),
  f(`${root}.manualSnapshot.range.primary`, 'sprint_60', '60 Yard Dash'),
  f(`${root}.manualSnapshot.range.secondary`, 'sprint_10', '10 Yard Sprint'),
];

/** Every typed number a report can carry, by report type (Data -> Player Data
 *  lists them too). */
export const FIELDS: Record<string, Field[]> = {
  HITTING,
  PITCHING,
  CATCHING: [
    ...throwBoxes('catchingAssessment.throwing.velocity', 'catcher_velo', 'Throwing Velocity'),
    ...throwBoxes('catchingAssessment.throwing.popTime2B', 'pop_time', 'Pop Time'),
    ...throwBoxes('catchingAssessment.throwing.exchangeTime', 'exchange_time', 'Exchange Time'),
  ],
  INFIELD: defense('infieldAssessment', 'infield_velo'),
  OUTFIELD: defense('outfieldAssessment', 'outfield_velo'),
  STRENGTH: [
    f('strengthConditioning.speed.sixty', 'sprint_60', '60 Yard Sprint'),
    f('strengthConditioning.speed.ten', 'sprint_10', '10 Yard Sprint'),
  ],
};

export function at(obj: any, path: string[]): unknown {
  let cur = obj;
  for (const k of path) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[k];
  }
  return cur;
}

/** A typed box as a number, or null when blank / not a number. */
export function typedNumber(v: unknown): number | null {
  if (v == null || (typeof v === 'string' && v.trim() === '')) return null;
  const n = typeof v === 'number' ? v : Number(String(v).trim());
  return Number.isFinite(n) ? n : null;
}

/**
 * Typed numbers in `next` that can't be real and differ from `prev`
 * (the stored content; omit for a new report). 0 counts as a blank box.
 * Returns one plain-English line per problem, e.g.
 *   "HitTrax Max Exit Velo 950 isn't possible (0 to 130 mph)".
 */
export function typedValueProblems(reportType: string, next: any, prev?: any): string[] {
  const problems: string[] = [];
  for (const field of FIELDS[reportType] ?? []) {
    const lim = METRIC_LIMITS[field.metric];
    if (!lim) continue;
    const raw = at(next, field.path);
    const old = prev === undefined ? undefined : at(prev, field.path);
    /* A list of attempts is checked box by box, against the same box before. */
    const boxes: [unknown, unknown][] = Array.isArray(raw)
      ? raw.map((v, i) => [v, Array.isArray(old) ? old[i] : undefined])
      : [[raw, old]];
    for (const [box, before] of boxes) {
      const v = typedNumber(box);
      if (v == null || v === 0) continue;
      if (v >= lim.min && v <= lim.max) continue;
      if (prev !== undefined && typedNumber(before) === v) continue; // already there, not changed now
      problems.push(`${field.label} ${v} isn't possible (${describeRange(field.metric)})`);
    }
  }
  return problems;
}
