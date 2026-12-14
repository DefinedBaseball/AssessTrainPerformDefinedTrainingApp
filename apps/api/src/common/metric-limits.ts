/* ─────────────────────────────────────────────────────────────────────────
   POSSIBLE RANGES -- the "can this reading be real?" check.

   A sensor glitch (HitTrax once put a contact point 5,500" behind the plate)
   or a typing slip (950 for 95.0) is a number no athlete can produce. Left
   in, one of them becomes the athlete's Max, tops a leaderboard, or drags an
   average. Every range below is deliberately WIDE -- far outside anything a
   youth or pro athlete records -- so it only ever catches readings that are
   impossible, never ones that are just unusually good or bad.

   Where it is used:
     - Uploads (CSV / PDF): an impossible reading is not saved; the rest of
       the swing / pitch still is (HitTrax drops the whole ball when its
       exit velo is impossible, since the rest of that row is then suspect).
     - Typed report numbers: the save is refused with a message naming the
       field (reports.service), but only for a value the coach just changed.
     - Everything that reads saved numbers (profile charts, report trends,
       leaderboards, academy percentiles, Data page) skips impossible ones
       already in the database (POSSIBLE_ONLY).

   Mirrored in the web app (apps/web/src/lib/metric-limits.ts) -- keep the
   two the same. Lifting / VALD force-plate numbers are not listed: those
   come in hundreds of tests and units (body weight has its own 50-500 lb
   check in the lifting module).
   ───────────────────────────────────────────────────────────────────────── */

export type Limit = { min: number; max: number; label: string; unit: string };

const L = (min: number, max: number, label: string, unit: string): Limit => ({ min, max, label, unit });

/* A 0 still passes wherever 0 already means "no reading" (a take with no
   exit velo, a blank typed box) -- those are handled where they're read. */
const EXIT_VELO = L(0, 130, 'Exit Velo', 'mph');
const BAT_SPEED = L(0, 110, 'Bat Speed', 'mph');
const THROW_VELO = L(0, 110, 'Velo', 'mph');
const PCT = (label: string) => L(0, 100, label, '%');

export const METRIC_LIMITS: Record<string, Limit> = {
  // Batted ball (HitTrax / Full Swing / typed)
  max_exit_velo: EXIT_VELO,
  avg_exit_velo: { ...EXIT_VELO, label: 'Avg Exit Velo' },
  launch_angle: L(-90, 90, 'Launch Angle', '°'),
  distance: L(0, 650, 'Distance', 'ft'),
  max_distance: L(0, 650, 'Max Distance', 'ft'),
  spray_angle: L(-180, 180, 'Spray Angle', '°'),
  spray_dist: L(0, 650, 'Spray Distance', 'ft'),
  spray_x: L(-700, 700, 'Spray X', 'ft'),
  spray_z: L(-700, 700, 'Spray Z', 'ft'),
  hang_time: L(0, 15, 'Hang Time', 's'),
  smash_factor: L(0, 3, 'Smash Factor', ''), // real Full Swing exports reach 2.04
  squared_up_pct: PCT('Squared Up %'),
  hard_hit_pct: PCT('Hard Hit %'),
  ld_pct: PCT('Line Drive %'),
  poi_depth: L(-48, 72, 'Point of Impact', 'in'),

  // Swing (Blast / Full Swing / typed)
  bat_speed: BAT_SPEED,
  max_bat_speed: { ...BAT_SPEED, label: 'Max Bat Speed' },
  avg_bat_speed: { ...BAT_SPEED, label: 'Avg Bat Speed' },
  peak_hand_speed: L(0, 60, 'Peak Hand Speed', 'mph'),
  attack_angle: L(-90, 90, 'Attack Angle', '°'),
  plane_angle: L(-90, 90, 'Plane Angle', '°'),
  vertical_bat_angle: L(-90, 90, 'Vertical Bat Angle', '°'),
  time_to_contact: L(0, 1, 'Time to Contact', 's'),
  rotational_accel_g: L(0, 80, 'Rotational Acceleration', 'g'),
  rotational_accel: L(0, 80, 'Rotational Acceleration', 'g'),
  power_output: L(0, 80, 'Power', 'kW'), // the typed box was once Rotational Acceleration (g)
  on_plane_efficiency: PCT('On-Plane Efficiency'),
  early_connection: L(0, 180, 'Early Connection', '°'),
  connection_at_impact: L(0, 180, 'Connection at Impact', '°'),
  connection_score: L(0, 100, 'Connection Score', ''),
  rotation_score: L(0, 100, 'Rotation Score', ''),
  plane_score: L(0, 100, 'Plane Score', ''),

  // Pitching (TrackMan / typed). trackman_pitch's value is the pitch's velo.
  trackman_pitch: { ...THROW_VELO, label: 'Pitch Velo' },
  fb_max_velo: { ...THROW_VELO, label: 'Max FB Velo' },
  fb_avg_velo: { ...THROW_VELO, label: 'Avg FB Velo' },
  spin_rate: L(0, 4500, 'Spin Rate', 'rpm'),
  h_break: L(-40, 40, 'Horizontal Break', 'in'),
  v_break: L(-40, 40, 'Induced Vertical Break', 'in'),
  release_height: L(0, 10, 'Release Height', 'ft'),
  extension: L(0, 10, 'Extension', 'ft'),

  // Defense / speed (typed, MOVE)
  catcher_velo: { ...THROW_VELO, label: 'Catcher Velo' },
  infield_velo: { ...THROW_VELO, label: 'Infield Velo' },
  outfield_velo: { ...THROW_VELO, label: 'Outfield Velo' },
  pop_time: L(1.2, 6, 'Pop Time', 's'),
  exchange_time: L(0.2, 3, 'Exchange Time', 's'),
  sprint_60: L(5, 15, '60 Yard Sprint', 's'),
  sprint_10: L(1, 5, '10 Yard Sprint', 's'),
};

/** Per-pitch TrackMan fields (inside a trackman_pitch row's raw data). */
export const PITCH_FIELD_LIMITS: Record<string, Limit> = {
  relSpeed: { ...THROW_VELO, label: 'Pitch Velo' },
  zoneSpeed: { ...THROW_VELO, label: 'Zone Speed' },
  effectiveVelo: L(0, 120, 'Effective Velo', 'mph'),
  spinRate: L(0, 4500, 'Spin Rate', 'rpm'),
  spinAxis: L(0, 360, 'Spin Axis', '°'),
  relHeight: L(0, 10, 'Release Height', 'ft'),
  relSide: L(-8, 8, 'Release Side', 'ft'),
  extension: L(0, 10, 'Extension', 'ft'),
  vertBreak: L(-90, 40, 'Vertical Break', 'in'),
  inducedVertBreak: L(-40, 40, 'Induced Vertical Break', 'in'),
  horzBreak: L(-40, 40, 'Horizontal Break', 'in'),
  plateLocHeight: L(-5, 12, 'Plate Height', 'ft'),
  plateLocSide: L(-10, 10, 'Plate Side', 'ft'),
  vertApprAngle: L(-30, 15, 'Vertical Approach Angle', '°'),
  horzApprAngle: L(-25, 25, 'Horizontal Approach Angle', '°'),
};

/** True unless `metricType` has a range and `value` is outside it (or not a number). */
export function isPossibleReading(metricType: string, value: number): boolean {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  const lim = METRIC_LIMITS[metricType];
  return !lim || (value >= lim.min && value <= lim.max);
}

/** A TrackMan pitch with any impossible field blanked (null). Returns null
 *  when the pitch's velo itself is impossible -- then the pitch is dropped. */
export function cleanPitchFields<T extends Record<string, any>>(pitch: T): { pitch: T; blanked: string[] } | null {
  const out: Record<string, any> = { ...pitch };
  const blanked: string[] = [];
  for (const [field, lim] of Object.entries(PITCH_FIELD_LIMITS)) {
    const v = out[field];
    if (v == null || v === '') continue;
    const n = typeof v === 'number' ? v : Number(v);
    if (typeof v !== 'number' && !Number.isFinite(n)) continue; // text, not a reading
    if (!Number.isFinite(n) || n < lim.min || n > lim.max) {
      if (field === 'relSpeed') return null;
      out[field] = null;
      blanked.push(field);
    }
  }
  return { pitch: out as T, blanked };
}

/** "Exit Velo 950 mph" -- for messages. */
export function describeReading(metricType: string, value: number): string {
  const lim = METRIC_LIMITS[metricType];
  if (!lim) return `${metricType} ${value}`;
  return `${lim.label} ${+value.toFixed(3)}${lim.unit && lim.unit !== '°' && lim.unit !== '%' ? ' ' : ''}${lim.unit}`;
}

/** "0 to 130 mph" -- for messages. */
export function describeRange(metricType: string): string {
  const lim = METRIC_LIMITS[metricType];
  if (!lim) return '';
  const u = lim.unit && lim.unit !== '°' && lim.unit !== '%' ? ` ${lim.unit}` : lim.unit;
  return `${lim.min} to ${lim.max}${u}`;
}

/**
 * Prisma filter that leaves out saved readings outside their possible range.
 * AND it into a metric query: `where: withPossible({ playerId, ... })`.
 * Metric types without a range are untouched.
 */
export const POSSIBLE_ONLY = {
  NOT: {
    OR: Object.entries(METRIC_LIMITS).map(([metricType, lim]) => ({
      metricType,
      OR: [{ value: { lt: lim.min } }, { value: { gt: lim.max } }],
    })),
  },
};

/** `where` plus POSSIBLE_ONLY (kept separate from any AND already there). */
export function withPossible<W extends Record<string, any>>(where: W): W & { AND: any[] } {
  const and = Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : [];
  return { ...where, AND: [...and, POSSIBLE_ONLY] };
}

type MetricRow = { metricType: string; value: number; rawData: string };

/**
 * The rows worth saving: real numbers inside their possible range
 * (common/metric-limits). A TrackMan pitch keeps its good fields -- an
 * impossible spin or break is blanked -- unless its velo is impossible.
 * `note` says what was left out, for the upload's error list.
 */
export function keepPossible<T extends MetricRow>(rows: T[]): { kept: T[]; note: string | null } {
  const kept: T[] = [];
  const dropped = new Map<string, { count: number; example: number }>();
  let blanked = 0;
  for (const m of rows) {
    if (m.value == null || !Number.isFinite(m.value)) continue;
    if (!isPossibleReading(m.metricType, m.value)) {
      const d = dropped.get(m.metricType) ?? { count: 0, example: m.value };
      d.count++;
      dropped.set(m.metricType, d);
      continue;
    }
    if (m.metricType === 'trackman_pitch' && m.rawData) {
      let raw: any = null;
      try { raw = JSON.parse(m.rawData); } catch { raw = null; }
      if (raw && typeof raw === 'object') {
        const clean = cleanPitchFields(raw);
        if (clean && clean.blanked.length) {
          blanked += clean.blanked.length;
          kept.push({ ...m, rawData: JSON.stringify(clean.pitch) });
          continue;
        }
      }
    }
    kept.push(m);
  }
  const parts = [...dropped.entries()].map(([type, d]) =>
    `${d.count} × ${METRIC_LIMITS[type]?.label ?? type} (e.g. ${describeReading(type, d.example)}; possible: ${describeRange(type)})`);
  if (blanked) parts.push(`${blanked} impossible pitch field${blanked === 1 ? '' : 's'} (spin, break, release …) blanked`);
  return {
    kept,
    note: parts.length ? `Left out readings that can't be real: ${parts.join('; ')}` : null,
  };
}
