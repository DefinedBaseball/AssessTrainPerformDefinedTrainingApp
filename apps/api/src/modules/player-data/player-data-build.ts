/* ─────────────────────────────────────────────────────────────────────────
   Data -> Player Data: every individual data point an athlete has, as
   tables per position, each point deletable (and restorable for 30 days).

   Pure (no database) so the grouping, the report edits and the TrackMan
   re-averaging are unit-tested. What a "data point" is per device:

     TrackMan       one pitch (a `trackman_pitch` row). A PDF with no
                    per-pitch table only has pitches estimated from its
                    summary -- that whole session is one point instead.
     HitTrax        one batted ball: the rows one CSV row made (EV, LA,
                    distance, spray, zone, contact point) share uploadId +
                    recordedAt. The CSV row itself rides on the EV row
                    (rawData.row) since 2026-12-14; older capture swings get
                    it back from the capture's kept CSV.
     Full Swing     one swing (its rows carry the CSV row as rawData).
     Blast Motion   one CSV set (the parser keeps set averages only).
     Manual entry   one dated save of typed numbers on a Hitting / Pitching
                    report (HitTrax / Full Swing / Blast / max velos).
     Typed          a report's undated typed block (those numbers from before
                    entries had dates, a defense snapshot ...).
     Throws         one typed attempt or one CSV reading of a throw box
                    (pop time, exchange, velocity ...).
     MOVE           one catch.
   ───────────────────────────────────────────────────────────────────────── */
import { FIELDS, at as pathAt, typedNumber } from '../reports/typed-limits';
import { LEGACY_ID, MANUAL_KINDS, ManualEntry, ManualKind, entriesOf, entryFields, manualKind, removeEntry, restoreEntry } from '../reports/manual-entries';
import { cleanPitchFields, isPossibleReading, describeReading } from '../../common/metric-limits';
import { metricLabel } from '../analytics/player-data';
import { randomUUID } from 'crypto';

export type Section = 'PITCHING' | 'HITTING' | 'CATCHING' | 'INFIELD' | 'OUTFIELD' | 'SPEED' | 'OTHER';
export type Cell = string | number | null;

export interface Column { key: string; label: string; numeric: boolean }

export interface PointVideo {
  /** App video (play it in the app) ... */
  id?: string;
  /** ... or a link elsewhere (a MOVE catch clip). */
  url?: string;
  title: string;
  /** Where this swing starts in a joined HitTrax video. */
  startSec?: number;
}

export type PointRef =
  | { kind: 'metrics'; ids: string[] }
  | { kind: 'typed'; reportId: string; block: string; check: string }
  /** A dated manual entry ('legacy' + `of`: that device's undated numbers). */
  | { kind: 'entry'; reportId: string; entryId: string; of?: ManualKind }
  | { kind: 'box'; reportId: string; path: string; list: 'attempts' | 'csvAttempts'; index: number; value: number }
  | { kind: 'move'; reportId: string; sessionId: string; catchId: string }
  | { kind: 'armThrow'; reportId: string; root: 'infieldAssessment' | 'outfieldAssessment'; index: number; value: number };

export interface Point {
  ref: PointRef;
  at: string | null;
  report: { id: string; title: string } | null;
  session: string | null;
  cells: Record<string, Cell>;
  videos: PointVideo[];
  /** Short name for the delete confirm and the Recently deleted list. */
  label: string;
  /** A reading the app treats as impossible (it's ignored everywhere). */
  warn?: string;
}

export interface Table {
  key: string;
  section: Section;
  title: string;
  note?: string;
  columns: Column[];
  points: Point[];
}

export interface MetricRow {
  id: string;
  source: string;
  metricType: string;
  value: number;
  unit: string;
  recordedAt: Date;
  rawData: string | null;
  uploadId: string | null;
}

export interface ReportLite { id: string; title: string | null; reportType: string; content: string; createdAt: Date }

/** A HitTrax capture's kept CSV, parsed (for swings saved before the row was stored). */
export interface CaptureCsv {
  captureId: string;
  rows: { n: number; at: number; velo: number; record: Record<string, string> }[];
}

export interface BuildCtx {
  /** uploadId -> the report it's on + the file name. */
  uploads: Map<string, { reportId: string; reportTitle: string; fileName: string | null }>;
  /** uploadId -> capture id (HitTrax capture saves). */
  uploadCapture: Map<string, string>;
  /** capture id -> its CSV (only for captures with swings missing their row). */
  captures: Map<string, CaptureCsv>;
  /** `${captureId}:${row #}` -> the HitTrax video(s) holding that swing. */
  swingVideos: Map<string, PointVideo[]>;
}

export const SECTION_ORDER: Section[] = ['PITCHING', 'HITTING', 'CATCHING', 'INFIELD', 'OUTFIELD', 'SPEED', 'OTHER'];

/* ── small helpers ──────────────────────────────────────────────────────── */

export function parseObj(raw: string | null | undefined): Record<string, any> | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw);
    return o && typeof o === 'object' && !Array.isArray(o) ? o : null;
  } catch {
    return null;
  }
}

const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;
const iso = (d: Date | string | number | null | undefined) => {
  if (d == null) return null;
  const t = new Date(d);
  return Number.isNaN(t.getTime()) ? null : t.toISOString();
};
/** A CSV cell as shown: "null" / blank -> empty, numbers as numbers. */
function cellValue(v: unknown): Cell {
  if (v == null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  const s = String(v).trim();
  if (!s || s.toLowerCase() === 'null' || s.toLowerCase() === 'nan') return null;
  // A plain number in a CSV cell sorts and filters as a number.
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : s;
}
const num = (v: Cell): number | null => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
};
const fmtNum = (v: number | null | undefined, d = 1) => (v == null || !Number.isFinite(v) ? '—' : String(round(v, d)));

/** Columns from the points' cells: in first-seen order, case-insensitive
 *  merge (a CSV's "Velo" and a filled-in "velo" are one column), columns
 *  empty on every point dropped, numeric when every value is a number. */
function columnsOf(points: Point[], lead: string[] = []): Column[] {
  const order: string[] = [];
  const seen = new Set<string>();
  for (const k of lead) { seen.add(k); order.push(k); }
  for (const p of points) for (const k of Object.keys(p.cells)) if (!seen.has(k)) { seen.add(k); order.push(k); }
  return order
    .filter((k) => points.some((p) => p.cells[k] != null && p.cells[k] !== ''))
    .map((k) => ({
      key: k,
      label: k,
      numeric: points.every((p) => p.cells[k] == null || num(p.cells[k]) != null),
    }));
}

/** Put `cells` under the existing column spelling when one matches (any case). */
function mergeInto(target: Record<string, Cell>, add: Record<string, Cell>) {
  const lower = new Map(Object.keys(target).map((k) => [k.toLowerCase(), k]));
  for (const [k, v] of Object.entries(add)) {
    if (v == null) continue;
    const key = lower.get(k.toLowerCase()) ?? k;
    if (target[key] == null || target[key] === '') target[key] = v;
  }
}

/** `cells` re-keyed in `order` (anything not listed after, as it came). */
function inOrder(cells: Record<string, Cell>, order: string[]): Record<string, Cell> {
  const out: Record<string, Cell> = {};
  for (const k of order) if (k in cells) out[k] = cells[k];
  for (const [k, v] of Object.entries(cells)) if (!(k in out)) out[k] = v;
  return out;
}

export function reportOf(ctx: BuildCtx, uploadId: string | null) {
  const u = uploadId ? ctx.uploads.get(uploadId) : undefined;
  return {
    report: u?.reportId ? { id: u.reportId, title: u.reportTitle } : null,
    session: u?.fileName ?? null,
  };
}

function impossibleOf(rows: MetricRow[]): string | undefined {
  const bad = rows.filter((r) => !isPossibleReading(r.metricType, r.value));
  return bad.length ? `Can't be real: ${bad.map((r) => describeReading(r.metricType, r.value)).join(', ')}` : undefined;
}

/* ── TrackMan ───────────────────────────────────────────────────────────── */

const TM_COLUMNS: [string, string][] = [
  ['pitchNo', '#'], ['pitchType', 'Type'], ['relSpeed', 'Velo'], ['spinRate', 'Spin'], ['spinAxis', 'Spin Axis'],
  ['tilt', 'Tilt'], ['spinEfficiency', 'Spin Eff'], ['inducedVertBreak', 'IVB'], ['vertBreak', 'Vert Break'],
  ['horzBreak', 'H Break'], ['relHeight', 'Rel Height'], ['relSide', 'Rel Side'], ['extension', 'Extension'],
  ['plateLocHeight', 'Plate Height'], ['plateLocSide', 'Plate Side'], ['zoneSpeed', 'Zone Speed'],
  ['effectiveVelo', 'Eff Velo'], ['vertApprAngle', 'VAA'], ['horzApprAngle', 'HAA'], ['pitchCall', 'Call'],
  ['pitcherThrows', 'Throws'],
];
const TM_LABEL = new Map(TM_COLUMNS);
const TM_SKIP = new Set(['pdfSource', 'pdfPerPitch']);
/** A PDF's pitch table has no location column. The report's Location chart is
 *  read for the Pitching tab's plot, but which pitch of a run each dot belongs
 *  to isn't certain -- so a PDF pitch lists its metrics only. */
const TM_PDF_BLANK = new Set(['plateLocHeight', 'plateLocSide']);

/** A pitch made up from a PDF's summary table (no per-pitch table in it). */
export const isEstimatedPitch = (raw: Record<string, any> | null) => !!raw?.pdfSource && !raw?.pdfPerPitch;

const AGG_COLUMNS: [string, string][] = [
  ['fb_max_velo', 'FB Max'], ['fb_avg_velo', 'FB Avg'], ['spin_rate', 'Spin'], ['h_break', 'H Break'],
  ['v_break', 'V Break'], ['release_height', 'Rel Height'], ['extension', 'Extension'],
];

/**
 * The session averages a TrackMan upload carries, worked out from its
 * pitches -- the same numbers the parsers write (trackman-parser for CSVs,
 * trackman-pdf-pitches pushAggregates for PDFs), so a deleted pitch
 * re-averages exactly as if the file never had it.
 */
export function trackmanAggregates(
  pitches: Record<string, any>[],
  kind: 'csv' | 'pdf',
): { metricType: string; value: number; unit: string; pitchCount: number }[] {
  const out: { metricType: string; value: number; unit: string; pitchCount: number }[] = [];
  if (!pitches.length) return out;
  const vals = (list: Record<string, any>[], pick: (p: Record<string, any>) => unknown) =>
    list.map(pick).filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
  const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
  const fb = vals(pitches.filter((p) => ['Fastball', 'Sinker', 'Cutter'].includes(p.pitchType)), (p) => p.relSpeed);
  if (fb.length) {
    out.push({ metricType: 'fb_max_velo', value: round(Math.max(...fb), 2), unit: 'mph', pitchCount: fb.length });
    out.push({ metricType: 'fb_avg_velo', value: round(mean(fb), 2), unit: 'mph', pitchCount: fb.length });
  }
  const spins = vals(pitches, (p) => p.spinRate);
  if (spins.length) out.push({ metricType: 'spin_rate', value: Math.round(mean(spins)), unit: 'rpm', pitchCount: spins.length });
  const hb = vals(pitches, (p) => p.horzBreak);
  if (hb.length) out.push({ metricType: 'h_break', value: round(mean(hb), 2), unit: 'in', pitchCount: hb.length });
  const vb = vals(pitches, (p) => (kind === 'csv' ? p.inducedVertBreak ?? p.vertBreak : p.inducedVertBreak));
  if (vb.length) out.push({ metricType: 'v_break', value: round(mean(vb), 2), unit: 'in', pitchCount: vb.length });
  const rh = vals(pitches, (p) => p.relHeight);
  if (rh.length) out.push({ metricType: 'release_height', value: round(mean(rh), 2), unit: 'ft', pitchCount: rh.length });
  const ex = vals(pitches, (p) => p.extension);
  if (ex.length) out.push({ metricType: 'extension', value: round(mean(ex), 2), unit: 'ft', pitchCount: ex.length });
  return out;
}

function trackmanTables(rows: MetricRow[], ctx: BuildCtx): Table[] {
  const byUpload = new Map<string, MetricRow[]>();
  for (const r of rows) {
    const k = r.uploadId ?? `none:${r.id}`;
    byUpload.set(k, [...(byUpload.get(k) ?? []), r]);
  }
  const pitches: Point[] = [];
  const sessions: Point[] = [];
  for (const [, list] of byUpload) {
    const pitchRows = list.filter((r) => r.metricType === 'trackman_pitch');
    const real = pitchRows.filter((r) => !isEstimatedPitch(parseObj(r.rawData)));
    const { report, session } = reportOf(ctx, list[0].uploadId);
    if (real.length) {
      for (const r of real) {
        const raw = parseObj(r.rawData) ?? {};
        const cells: Record<string, Cell> = {};
        for (const [k, label] of TM_COLUMNS) cells[label] = raw.pdfSource && TM_PDF_BLANK.has(k) ? null : cellValue(raw[k]);
        for (const [k, v] of Object.entries(raw)) if (!TM_LABEL.has(k) && !TM_SKIP.has(k)) cells[k] = cellValue(v);
        if (cells.Velo == null) cells.Velo = r.value;
        cells.From = raw.pdfPerPitch ? 'PDF' : 'CSV';
        const clean = cleanPitchFields(raw);
        pitches.push({
          ref: { kind: 'metrics', ids: [r.id] },
          at: iso(r.recordedAt), report, session, cells, videos: [],
          label: `TrackMan pitch · ${cells.Type ?? 'Pitch'} · ${fmtNum(num(cells.Velo))} mph`,
          warn: !clean ? `Can't be real: ${describeReading('fb_max_velo', r.value)}`
            : clean.blanked.length ? `Can't be real: ${clean.blanked.join(', ')}` : undefined,
        });
      }
      continue;
    }
    // Summary-only session (a PDF with no per-pitch table, or aggregates alone).
    const aggs = list.filter((r) => r.metricType !== 'trackman_pitch');
    const cells: Record<string, Cell> = {};
    const types = new Map<string, number>();
    for (const r of pitchRows) {
      const t = String(parseObj(r.rawData)?.pitchType ?? 'Pitch');
      types.set(t, (types.get(t) ?? 0) + 1);
    }
    const counted = pitchRows.length || Math.max(0, ...aggs.map((a) => Number(parseObj(a.rawData)?.pitchCount) || 0));
    cells.Pitches = counted || null;
    cells.Types = types.size ? [...types].map(([t, n]) => `${t} ${n}`).join(', ') : null;
    for (const [k, label] of AGG_COLUMNS) {
      const a = aggs.find((x) => x.metricType === k);
      cells[label] = a ? a.value : null;
    }
    for (const a of aggs) if (!AGG_COLUMNS.some(([k]) => k === a.metricType)) cells[metricLabel(a.metricType)] = a.value;
    const fbMax = num(cells['FB Max']);
    sessions.push({
      ref: { kind: 'metrics', ids: list.map((r) => r.id) },
      at: iso(list[0].recordedAt), report, session, cells, videos: [],
      label: `TrackMan session · ${counted || '?'} pitches${fbMax != null ? ` · FB max ${fmtNum(fbMax)} mph` : ''}`,
      warn: impossibleOf(aggs),
    });
  }
  const out: Table[] = [];
  if (pitches.length) {
    out.push({ key: 'TRACKMAN', section: 'PITCHING', title: 'TrackMan pitches', columns: columnsOf(pitches), points: pitches });
  }
  if (sessions.length) {
    out.push({
      key: 'TRACKMAN_SESSION', section: 'PITCHING', title: 'TrackMan sessions (summary only)',
      note: 'These files were read without a pitch-by-pitch table, so the whole session is one data point. Uploading the PDF again lists every pitch, when the PDF has the "Pitches in session" table.',
      columns: columnsOf(sessions), points: sessions,
    });
  }
  return out;
}

/* ── HitTrax ────────────────────────────────────────────────────────────── */

/** Readings -> the HitTrax CSV column each came from (when the row isn't kept). */
const HX_COLUMN: Record<string, string> = {
  max_exit_velo: 'Velo', launch_angle: 'LA', distance: 'Dist', spray_angle: 'Horiz. Angle',
  strike_zone: 'Strike Zone', spray_x: 'Spray Chart X', spray_z: 'Spray Chart Z',
};
const BALL_TYPE: Record<number, string> = { 1: 'GB', 2: 'LD', 3: 'FB' };
/** Column order for swings without their CSV row (the HitTrax export's order). */
const HX_ORDER = ['Strike Zone', 'Velo', 'LA', 'Dist', 'Res', 'Type', 'Horiz. Angle', 'POI X', 'POI Y', 'POI Z', 'Spray Chart X', 'Spray Chart Z'];

/** The kept capture CSV row this swing came from: same exit velo, within a second. */
export function captureRowFor(swingAt: number, ev: number, csv: CaptureCsv): CaptureCsv['rows'][number] | null {
  let best: CaptureCsv['rows'][number] | null = null;
  let bestGap = Infinity;
  for (const r of csv.rows) {
    if (Math.abs(r.velo - ev) > 0.051) continue;
    const gap = Math.abs(r.at - swingAt);
    if (gap <= 1500 && gap < bestGap) { best = r; bestGap = gap; }
  }
  return best;
}

function hitTraxTables(rows: MetricRow[], poiRows: MetricRow[], ctx: BuildCtx): Table[] {
  const groups = new Map<string, MetricRow[]>();
  for (const r of rows) {
    const k = `${r.uploadId ?? 'none'}|${r.recordedAt.getTime()}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  let withRow = 0;
  const swings: Point[] = [];
  for (const [, list] of groups) {
    const ev = list.find((r) => r.metricType === 'max_exit_velo');
    const poi = list.find((r) => r.metricType === 'poi_depth');
    const evRaw = parseObj(ev?.rawData);
    const captureId = list[0].uploadId ? ctx.uploadCapture.get(list[0].uploadId) ?? null : null;
    let row: Record<string, string> | null = evRaw?.row && typeof evRaw.row === 'object' ? evRaw.row : null;
    let n: number | null = row ? Number.parseInt(String(row['#'] ?? ''), 10) : null;
    if (!row && ev && captureId && ctx.captures.has(captureId)) {
      const hit = captureRowFor(ev.recordedAt.getTime(), ev.value, ctx.captures.get(captureId)!);
      if (hit) { row = hit.record; n = hit.n; }
    }
    const cells: Record<string, Cell> = {};
    if (row) {
      withRow++;
      for (const [k, v] of Object.entries(row)) cells[k.trim()] = cellValue(v);
    }
    const got: Record<string, Cell> = {};
    for (const r of list) {
      if (HX_COLUMN[r.metricType]) got[HX_COLUMN[r.metricType]] = r.value;
      if (r.metricType === 'ball_type_code') got.Type = BALL_TYPE[r.value] ?? r.value;
    }
    const p = parseObj(poi?.rawData);
    if (p) {
      got['POI X'] = cellValue(p.x); got['POI Y'] = cellValue(p.y); got['POI Z'] = cellValue(p.z);
      if (p.res) got.Res = String(p.res);
    }
    mergeInto(cells, inOrder(got, HX_ORDER));
    const { report, session } = reportOf(ctx, list[0].uploadId);
    const videos = captureId && n != null && Number.isFinite(n) ? ctx.swingVideos.get(`${captureId}:${n}`) ?? [] : [];
    swings.push({
      ref: { kind: 'metrics', ids: list.map((r) => r.id) },
      at: iso(list[0].recordedAt), report, session, cells, videos,
      label: `HitTrax swing · ${fmtNum(ev?.value)} mph`,
      warn: impossibleOf(list.filter((r) => r.metricType !== 'poi_depth')),
    });
  }
  const pois: Point[] = poiRows.map((r) => {
    const raw = parseObj(r.rawData) ?? {};
    const { report, session } = reportOf(ctx, r.uploadId);
    const cells: Record<string, Cell> = {
      Velo: cellValue(raw.velo), LA: cellValue(raw.la), Dist: cellValue(raw.dist), Res: cellValue(raw.res),
      Type: cellValue(raw.ballType), 'Strike Zone': cellValue(raw.zone), Bats: cellValue(raw.bats),
      'POI X': cellValue(raw.x), 'POI Y': cellValue(raw.y), 'POI Z': cellValue(raw.z), 'Depth (in)': r.value,
    };
    return {
      ref: { kind: 'metrics', ids: [r.id] },
      at: iso(r.recordedAt), report, session, cells, videos: [],
      label: `HitTrax contact point · ${fmtNum(num(cells.Velo))} mph`,
      warn: impossibleOf([r]),
    };
  });
  const out: Table[] = [];
  if (swings.length) {
    out.push({
      key: 'HITTRAX', section: 'HITTING', title: 'HitTrax batted balls',
      note: withRow < swings.length
        ? `${swings.length - withRow} older swing${swings.length - withRow === 1 ? '' : 's'} show the readings the app kept — their full CSV row wasn't saved then.`
        : undefined,
      columns: columnsOf(swings), points: swings,
    });
  }
  if (pois.length) {
    out.push({ key: 'HITTRAX_POI', section: 'HITTING', title: 'HitTrax contact points (POI files)', columns: columnsOf(pois), points: pois });
  }
  return out;
}

/* ── Full Swing ─────────────────────────────────────────────────────────── */

const FS_COLUMN: Record<string, string> = {
  max_exit_velo: 'ExitSpeed', launch_angle: 'Angle', distance: 'Distance', bat_speed: 'BatSpeed',
  smash_factor: 'SmashFactor', spray_angle: 'Direction', avg_exit_velo: 'Avg Exit Velo', hang_time: 'Hang Time',
};
const FS_ORDER = ['ExitSpeed', 'Angle', 'Direction', 'Distance', 'BatSpeed', 'SmashFactor', 'SquaredUp', 'Hang Time', 'Avg Exit Velo'];

function fullSwingTable(rows: MetricRow[], ctx: BuildCtx): Table[] {
  const groups = new Map<string, MetricRow[]>();
  for (const r of rows) {
    const raw = parseObj(r.rawData);
    const k = `${r.uploadId ?? 'none'}|${r.recordedAt.getTime()}|${raw?.PitchNo ?? ''}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const points: Point[] = [];
  for (const [, list] of groups) {
    const raw = list.map((r) => parseObj(r.rawData)).find((o) => o && !o.type) ?? null;
    const cells: Record<string, Cell> = {};
    if (raw) for (const [k, v] of Object.entries(raw)) cells[k.trim()] = cellValue(v);
    const got: Record<string, Cell> = {};
    for (const r of list) {
      if (FS_COLUMN[r.metricType]) got[FS_COLUMN[r.metricType]] = r.value;
      // Stored as a % (0.85 -> 85); the CSV column is the decimal.
      if (r.metricType === 'squared_up_pct') got.SquaredUp = round(r.value / 100, 4);
    }
    mergeInto(cells, inOrder(got, FS_ORDER));
    const { report, session } = reportOf(ctx, list[0].uploadId);
    const ev = list.find((r) => r.metricType === 'max_exit_velo');
    const bs = list.find((r) => r.metricType === 'bat_speed');
    points.push({
      ref: { kind: 'metrics', ids: list.map((r) => r.id) },
      at: iso(list[0].recordedAt), report, session, cells, videos: [],
      label: ev ? `Full Swing swing · ${fmtNum(ev.value)} mph` : `Full Swing swing · bat speed ${fmtNum(bs?.value)} mph`,
      warn: impossibleOf(list),
    });
  }
  return points.length
    ? [{ key: 'FULL_SWING', section: 'HITTING', title: 'Full Swing swings', columns: columnsOf(points), points }]
    : [];
}

/* ── Blast Motion ───────────────────────────────────────────────────────── */

const BLAST_LABEL: Record<string, string> = {
  max_bat_speed: 'Max Bat Speed', avg_bat_speed: 'Avg Bat Speed', attack_angle: 'Attack Angle', plane_angle: 'Vertical Bat Angle',
  time_to_contact: 'Time to Contact', on_plane_efficiency: 'On Plane Efficiency', power_output: 'Power (kW)',
  peak_hand_speed: 'Peak Hand Speed', rotational_accel_g: 'Rotational Acceleration (g)', connection_score: 'Connection Score',
  rotation_score: 'Rotation Score', early_connection: 'Early Connection', connection_at_impact: 'Connection at Impact',
};

function blastTable(rows: MetricRow[], ctx: BuildCtx): Table[] {
  const groups = new Map<string, MetricRow[]>();
  for (const r of rows) {
    const k = `${r.uploadId ?? 'none'}|${r.recordedAt.getTime()}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const points: Point[] = [];
  for (const [, list] of groups) {
    const got: Record<string, Cell> = {};
    for (const r of list) got[BLAST_LABEL[r.metricType] ?? metricLabel(r.metricType)] = r.value;
    const cells = inOrder(got, Object.values(BLAST_LABEL));
    const { report, session } = reportOf(ctx, list[0].uploadId);
    const max = list.find((r) => r.metricType === 'max_bat_speed');
    points.push({
      ref: { kind: 'metrics', ids: list.map((r) => r.id) },
      at: iso(list[0].recordedAt), report, session, cells, videos: [],
      label: `Blast Motion set${max ? ` · max bat speed ${fmtNum(max.value)} mph` : ''}`,
      warn: impossibleOf(list),
    });
  }
  return points.length
    ? [{
        key: 'BLAST_MOTION', section: 'HITTING', title: 'Blast Motion sets',
        note: 'Blast uploads keep each CSV set\'s averages, so one set is one data point.',
        columns: columnsOf(points), points,
      }]
    : [];
}

/* ── Other single readings (typed device rows, older imports ...) ───────── */

const READING_SECTION: Record<string, Section> = {
  pop_time: 'CATCHING', exchange_time: 'CATCHING', catcher_velo: 'CATCHING',
  infield_velo: 'INFIELD', outfield_velo: 'OUTFIELD', sprint_60: 'SPEED', sprint_10: 'SPEED',
};

function readingTables(rows: MetricRow[], ctx: BuildCtx): Table[] {
  const bySection = new Map<Section, Point[]>();
  for (const r of rows) {
    const section = READING_SECTION[r.metricType] ?? 'OTHER';
    const { report, session } = reportOf(ctx, r.uploadId);
    const point: Point = {
      ref: { kind: 'metrics', ids: [r.id] },
      at: iso(r.recordedAt), report, session,
      cells: { Source: r.source, Reading: metricLabel(r.metricType), Value: r.value, Unit: r.unit || null },
      videos: [],
      label: `${metricLabel(r.metricType)} ${fmtNum(r.value, 2)}${r.unit ? ` ${r.unit}` : ''}`,
      warn: impossibleOf([r]),
    };
    bySection.set(section, [...(bySection.get(section) ?? []), point]);
  }
  return [...bySection].map(([section, points]) => ({
    key: `READINGS_${section}`, section, title: 'Single readings', columns: columnsOf(points), points,
  }));
}

/** Which table a set of Metric rows belongs in (for the deleted list). */
export function tableForRows(rows: { source: string; metricType: string; rawData: string | null }[]): { key: string; section: Section } {
  const r = rows[0];
  if (!r) return { key: 'OTHER', section: 'OTHER' };
  if (r.source === 'TRACKMAN') {
    const real = rows.length === 1 && r.metricType === 'trackman_pitch' && !isEstimatedPitch(parseObj(r.rawData));
    return { key: real ? 'TRACKMAN' : 'TRACKMAN_SESSION', section: 'PITCHING' };
  }
  if (r.source === 'HITTRAX') return { key: 'HITTRAX', section: 'HITTING' };
  if (r.source === 'HITTRAX_POI') return { key: 'HITTRAX_POI', section: 'HITTING' };
  if (r.source === 'FULL_SWING') return { key: 'FULL_SWING', section: 'HITTING' };
  if (r.source === 'BLAST_MOTION') return { key: 'BLAST_MOTION', section: 'HITTING' };
  const section = READING_SECTION[r.metricType] ?? 'OTHER';
  return { key: `READINGS_${section}`, section };
}

/** Every table built from Metric rows (REPORT_* trend rows are derived -- left out). */
export function metricTables(all: MetricRow[], ctx: BuildCtx): Table[] {
  const rows = all.filter((r) => !r.source.startsWith('REPORT_'));
  const of = (s: string) => rows.filter((r) => r.source === s);
  const known = new Set(['TRACKMAN', 'HITTRAX', 'HITTRAX_POI', 'FULL_SWING', 'BLAST_MOTION']);
  return [
    ...trackmanTables(of('TRACKMAN'), ctx),
    ...hitTraxTables(of('HITTRAX'), of('HITTRAX_POI'), ctx),
    ...fullSwingTable(of('FULL_SWING'), ctx),
    ...blastTable(of('BLAST_MOTION'), ctx),
    ...readingTables(rows.filter((r) => !known.has(r.source)), ctx),
  ];
}

/* ── Report content: typed blocks, throw boxes, MOVE catches ────────────── */

interface TypedBlock { id: string; reportType: string; prefix: string; table: string; section: Section; title: string }
export const TYPED_BLOCKS: TypedBlock[] = [
  { id: 'manualHitTrax', reportType: 'HITTING', prefix: 'manualHitTrax.', table: 'TYPED_HITTRAX', section: 'HITTING', title: 'HitTrax manual entries' },
  { id: 'manualBattedBall', reportType: 'HITTING', prefix: 'manualBattedBall.', table: 'TYPED_FULL_SWING', section: 'HITTING', title: 'Full Swing manual entries' },
  { id: 'manualSwingMetrics', reportType: 'HITTING', prefix: 'manualSwingMetrics.', table: 'TYPED_BLAST', section: 'HITTING', title: 'Blast Motion manual entries' },
  { id: 'manualPitchMax', reportType: 'PITCHING', prefix: 'manualPitchMax.', table: 'TYPED_PITCHING', section: 'PITCHING', title: 'TrackMan manual entries (max velo)' },
  { id: 'infieldSnapshot', reportType: 'INFIELD', prefix: 'infieldAssessment.manualSnapshot.', table: 'TYPED_INFIELD', section: 'INFIELD', title: 'Typed snapshot numbers' },
  { id: 'outfieldSnapshot', reportType: 'OUTFIELD', prefix: 'outfieldAssessment.manualSnapshot.', table: 'TYPED_OUTFIELD', section: 'OUTFIELD', title: 'Typed snapshot numbers' },
  { id: 'speed', reportType: 'STRENGTH', prefix: 'strengthConditioning.speed.', table: 'TYPED_SPEED', section: 'SPEED', title: 'Typed sprint times' },
];

/** "HitTrax manual entries" -> "HitTrax manual entry". */
const oneOf = (b: TypedBlock) => b.title.replace(/entries/, 'entry');
/** The dated-entry kind whose numbers show in this block, if it has one. */
const kindOf = (b: TypedBlock) => MANUAL_KINDS.find((k) => k.block === b.id) ?? null;

const blockFields = (b: TypedBlock) => (FIELDS[b.reportType] ?? []).filter((f) => f.path.join('.').startsWith(b.prefix));

/** The block's typed values as stored, path -> raw value (blank boxes left out). */
function blockValues(b: TypedBlock, content: any): { path: string; label: string; metric: string; raw: unknown; value: number | null }[] {
  const root = b.prefix.split('.')[0];
  const derived = FORM_KEY[root] && armThrowsOf(content, root)
    ? new Set([`${root}.manualSnapshot.armStrength.primary`, `${root}.manualSnapshot.armStrength.secondary`])
    : null;
  return blockFields(b)
    .filter((f) => !derived?.has(f.path.join('.')))
    .map((f) => {
      const raw = pathAt(content, f.path);
      return { path: f.path.join('.'), label: f.label, metric: f.metric, raw, value: typedNumber(raw) };
    })
    .filter((v) => v.value != null && v.value !== 0);
}
const blockCheck = (vals: { path: string; value: number | null }[]) => JSON.stringify(vals.map((v) => [v.path, v.value]));

interface BoxSpec { key: string; label: string; unit: string; higher: boolean; digits: number; csv?: boolean; metric?: string }
interface BoxGroup { reportType: string; section: Section; table: string; root: string; boxes: BoxSpec[] }
export const BOX_GROUPS: BoxGroup[] = [
  {
    reportType: 'CATCHING', section: 'CATCHING', table: 'THROWS_CATCHING', root: 'catchingAssessment.throwing',
    boxes: [
      { key: 'popTime2B', label: 'Pop Time 2B', unit: 's', higher: false, digits: 2, csv: true, metric: 'pop_time' },
      { key: 'popTime3B', label: 'Pop Time 3B', unit: 's', higher: false, digits: 2, metric: 'pop_time' },
      { key: 'exchangeTime', label: 'Exchange Time', unit: 's', higher: false, digits: 2, csv: true, metric: 'exchange_time' },
      { key: 'velocity', label: 'Throw Velocity', unit: 'mph', higher: true, digits: 1, csv: true, metric: 'catcher_velo' },
      { key: 'shuffleVelocity', label: 'Shuffle Velocity', unit: 'mph', higher: true, digits: 1, metric: 'catcher_velo' },
    ],
  },
  {
    reportType: 'INFIELD', section: 'INFIELD', table: 'THROWS_INFIELD', root: 'infieldAssessment.arm',
    boxes: [
      { key: 'velocity', label: 'Arm Velocity', unit: 'mph', higher: true, digits: 1, metric: 'infield_velo' },
      { key: 'accuracy', label: 'Accuracy', unit: '%', higher: true, digits: 1 },
    ],
  },
  {
    reportType: 'OUTFIELD', section: 'OUTFIELD', table: 'THROWS_OUTFIELD', root: 'outfieldAssessment.arm',
    boxes: [
      { key: 'velocity', label: 'Arm Velocity', unit: 'mph', higher: true, digits: 1, metric: 'outfield_velo' },
      { key: 'crowHop', label: 'Crow Hop Velocity', unit: 'mph', higher: true, digits: 1, metric: 'outfield_velo' },
      { key: 'releaseTime', label: 'Release Time', unit: 's', higher: false, digits: 1 },
      { key: 'accuracy', label: 'Accuracy', unit: '%', higher: true, digits: 1 },
    ],
  },
];

function findBox(path: string): { group: BoxGroup; spec: BoxSpec } | null {
  for (const group of BOX_GROUPS) {
    for (const spec of group.boxes) if (`${group.root}.${spec.key}` === path) return { group, spec };
  }
  return null;
}

/**
 * A throw box's best + average after an attempt or CSV reading changed --
 * the report form's own rule (ReportModal buildCatchingContent /
 * build*Content): typed attempts give the best (lowest time, highest velo)
 * and the average; with CSV readings the average is the CSV's and the best is
 * the better of the two.
 */
export function recomputeBox(box: Record<string, any>, spec: BoxSpec): Record<string, any> {
  const attempts: unknown[] = Array.isArray(box.attempts) ? box.attempts : [];
  const valid = attempts
    .map((a) => (a == null || a === '' ? null : Number(a)))
    .filter((n): n is number => n != null && Number.isFinite(n));
  let best: number | null = valid.length ? (spec.higher ? Math.max(...valid) : Math.min(...valid)) : null;
  let avg: number | null = valid.length ? +(valid.reduce((s, n) => s + n, 0) / valid.length).toFixed(spec.digits) : null;
  const csv = (Array.isArray(box.csvAttempts) ? box.csvAttempts : [])
    .filter((n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0);
  const next: Record<string, any> = { ...box };
  if (spec.csv && csv.length) {
    const csvBest = spec.higher ? Math.max(...csv) : Math.min(...csv);
    const typedWins = best != null && (spec.higher ? best > csvBest : best < csvBest);
    best = typedWins ? best : csvBest;
    avg = +(csv.reduce((a: number, b: number) => a + b, 0) / csv.length).toFixed(spec.digits);
    next.csvAttempts = csv;
  } else {
    delete next.csvAttempts;
  }
  next.best = best;
  next.avg = avg;
  return next;
}

/* ── The editor's saved form copy ──────────────────────────────────────
   Catching / Infield / Outfield reports also keep the coach's raw form
   (content.catchingFormData ...). The report editor re-opens from that copy
   and rebuilds the assessment from it on save -- so every delete / restore
   here changes the copy too, or the next save would bring the point back. */
const FORM_KEY: Record<string, string> = {
  catchingAssessment: 'catchingFormData', infieldAssessment: 'infieldFormData', outfieldAssessment: 'outfieldFormData',
};
/** The form-copy path for an assessment path ('infieldAssessment.arm.velocity'
 *  -> ['infieldFormData', 'arm', 'velocity']), or null when it has none. */
function formPathOf(path: string): string[] | null {
  const [root, ...rest] = path.split('.');
  return FORM_KEY[root] ? [FORM_KEY[root], ...rest] : null;
}
/** The form's own number reading (parseFloat, like the editor). */
const formNumber = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string' || !v.trim()) return null;
  const n = parseFloat(v);
  return Number.isNaN(n) ? null : n;
};
const sameNumber = (a: number | null, b: number | null) => a != null && b != null && Math.abs(a - b) < 1e-9;
/** The pop-time CSV column each catching box reads in the form copy. */
const CSV_FIELD: Record<string, 'pop' | 'exchange' | 'velocity'> = { popTime2B: 'pop', exchangeTime: 'exchange', velocity: 'velocity' };
const csvReadingOk = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;

/** Arm Strength's typed throws (the form copy only keeps them) -- when
 *  there are any, Max + Avg Velocity are worked out from them. */
function armThrowsOf(content: any, root: string): string[] | null {
  const form = content?.[FORM_KEY[root]];
  const t = form?.manualSnapshot?.armStrength?.throws;
  return Array.isArray(t) && t.some((x: unknown) => formNumber(x) != null) ? t : null;
}
/** Max + Avg from the throws, the editor's rule (Max as typed, Avg to 1 decimal). */
function setArmFromThrows(content: any, root: string, throws: unknown[]) {
  const ns = throws.map(formNumber).filter((n): n is number => n != null);
  const mx = ns.length ? Math.max(...ns) : null;
  const av = ns.length ? ns.reduce((a, b) => a + b, 0) / ns.length : null;
  const group = content[FORM_KEY[root]].manualSnapshot.armStrength;
  group.throws = throws;
  group.primary = mx === null ? '' : String(mx);
  group.secondary = av === null ? '' : av.toFixed(1);
  const snap = (pathAt(content, [root, 'manualSnapshot', 'armStrength']) as any);
  if (snap && typeof snap === 'object') {
    snap.primary = mx;
    snap.secondary = av === null ? null : parseFloat(av.toFixed(1));
  }
}

function contentOf(r: ReportLite): any {
  try {
    const c = JSON.parse(r.content || '{}');
    return typeof c === 'string' ? JSON.parse(c) : c;
  } catch {
    return {};
  }
}
/** "2026-12-22" -> "Dec 22, 2026". */
const dayText = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
const reportTitle = (r: ReportLite) => r.title?.trim() || `${r.reportType.charAt(0)}${r.reportType.slice(1).toLowerCase()} report`;

export function contentTables(reports: ReportLite[], now = Date.now()): Table[] {
  const typed = new Map<string, { block: TypedBlock; points: Point[] }>();
  const throws = new Map<string, { group: BoxGroup; points: Point[] }>();
  const move: Point[] = [];

  for (const r of reports) {
    const content = contentOf(r);
    const report = { id: r.id, title: reportTitle(r) };
    const at = iso(r.createdAt);

    for (const b of TYPED_BLOCKS) {
      if (b.reportType !== r.reportType) continue;
      const entry = typed.get(b.table) ?? { block: b, points: [] };
      const short = (label: string) => label.replace(/^(HitTrax|Full Swing) /, '');
      /* Dated entries: a row each. The block is only their summary then. */
      const spec = kindOf(b);
      const dated = spec ? entriesOf(content, spec.kind) : [];
      if (spec && dated.length) {
        for (const e of dated) {
          const got = entryFields(spec).filter((f) => typeof e.values[f.key] === 'number');
          const wrong = got.filter((f) => !isPossibleReading(f.metric, e.values[f.key]));
          entry.points.push({
            ref: { kind: 'entry', reportId: r.id, entryId: e.id },
            at: e.date, report, session: 'Manual entry',
            cells: Object.fromEntries(got.map((f) => [short(f.label), e.values[f.key]])), videos: [],
            label: `${oneOf(b)} · ${dayText(e.date)}`,
            warn: wrong.length ? `Can't be real: ${wrong.map((f) => `${f.label} ${e.values[f.key]}`).join(', ')}` : undefined,
          });
        }
        typed.set(b.table, entry);
        continue;
      }
      const vals = blockValues(b, content);
      if (!vals.length) continue;
      const cells: Record<string, Cell> = {};
      for (const v of vals) cells[short(v.label)] = v.value;
      const bad = vals.filter((v) => !isPossibleReading(v.metric, v.value!));
      entry.points.push({
        ref: { kind: 'typed', reportId: r.id, block: b.id, check: blockCheck(vals) },
        at, report, session: spec ? 'Manual entry' : 'Typed', cells, videos: [],
        label: `${oneOf(b)} · ${report.title}`,
        warn: bad.length ? `Can't be real: ${bad.map((v) => `${v.label} ${v.value}`).join(', ')}` : undefined,
      });
      typed.set(b.table, entry);
    }

    for (const g of BOX_GROUPS) {
      if (g.reportType !== r.reportType) continue;
      for (const spec of g.boxes) {
        const path = `${g.root}.${spec.key}`;
        const box = pathAt(content, path.split('.'));
        if (!box || typeof box !== 'object') continue;
        const lists: ['attempts' | 'csvAttempts', string][] = [['attempts', 'Typed'], ['csvAttempts', 'CSV']];
        for (const [list, from] of lists) {
          const arr: unknown[] = Array.isArray((box as any)[list]) ? (box as any)[list] : [];
          arr.forEach((raw, index) => {
            const value = typedNumber(raw);
            if (value == null) return;
            const entry = throws.get(g.table) ?? { group: g, points: [] };
            entry.points.push({
              ref: { kind: 'box', reportId: r.id, path, list, index, value },
              at, report, session: from === 'CSV' ? (pathAt(content, [...g.root.split('.'), 'csvFile']) as string) || 'CSV' : 'Typed',
              cells: { Measure: spec.label, Attempt: index + 1, Value: value, Unit: spec.unit, From: from },
              videos: [],
              label: `${spec.label} ${value}${spec.unit === '%' ? '%' : ` ${spec.unit}`} (${from.toLowerCase()} #${index + 1})`,
              warn: spec.metric && !isPossibleReading(spec.metric, value) ? `Can't be real: ${describeReading(spec.metric, value)}` : undefined,
            });
            throws.set(g.table, entry);
          });
        }
      }
    }

    // Arm Strength throws (kept in the form copy; Max + Avg come from them).
    for (const g of BOX_GROUPS) {
      if (g.reportType !== r.reportType || (r.reportType !== 'INFIELD' && r.reportType !== 'OUTFIELD')) continue;
      const root = g.root.split('.')[0] as 'infieldAssessment' | 'outfieldAssessment';
      const list = armThrowsOf(content, root);
      const velo = r.reportType === 'INFIELD' ? 'infield_velo' : 'outfield_velo';
      list?.forEach((raw, index) => {
        const value = formNumber(raw);
        if (value == null) return;
        const entry = throws.get(g.table) ?? { group: g, points: [] };
        entry.points.push({
          ref: { kind: 'armThrow', reportId: r.id, root, index, value },
          at, report, session: 'Typed',
          cells: { Measure: 'Arm Strength throw', Attempt: index + 1, Value: value, Unit: 'mph', From: 'Typed' },
          videos: [],
          label: `Arm Strength throw ${value} mph (typed #${index + 1})`,
          warn: !isPossibleReading(velo, value) ? `Can't be real: ${describeReading(velo, value)}` : undefined,
        });
        throws.set(g.table, entry);
      });
    }

    if (r.reportType === 'CATCHING') {
      const sessions: any[] = Array.isArray(content?.moveReceiving?.sessions) ? content.moveReceiving.sessions : [];
      for (const s of sessions) {
        const catches: any[] = Array.isArray(s?.catches) ? s.catches : [];
        for (const c of catches) {
          if (!c?.catchId) continue;
          const m = c.metrics ?? {};
          const r2 = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? round(v, d) : null);
          move.push({
            ref: { kind: 'move', reportId: r.id, sessionId: String(s.sessionId), catchId: String(c.catchId) },
            at: iso(c.contactAt ?? s.firstCatchAt) ?? at, report, session: s.moveSessionId ? `MOVE ${s.moveSessionId}` : 'MOVE',
            cells: {
              Catch: c.number ?? null,
              'Glove Speed': r2(m.gloveSpeedMph, 1), Approach: r2(m.approachMph, 1), 'Time to Stick': r2(m.timeToStickSec, 2),
              'Peak Accel (g)': r2(m.peakAccelG, 1), 'Peak Decel (g)': r2(m.peakDecelG, 1), 'Peak Vert': r2(m.peakVertMph, 1),
              Reach: c.reach ? 'Yes' : null, Withdrawn: c.withdrawn ? 'Yes' : null,
            },
            // MOVE's links expire after about a week -- an expired one is left out.
            videos: typeof c.video?.url === 'string' && /^https:\/\//i.test(c.video.url) && !(c.video.expiresAt && Date.parse(c.video.expiresAt) < now)
              ? [{ url: String(c.video.url), title: `MOVE catch ${c.number ?? ''}`.trim() }]
              : [],
            label: `MOVE catch #${c.number ?? '?'}${typeof m.gloveSpeedMph === 'number' ? ` · ${fmtNum(m.gloveSpeedMph)} mph glove` : ''}`,
          });
        }
      }
    }
  }

  const out: Table[] = [];
  for (const { block, points } of typed.values()) {
    out.push({ key: block.table, section: block.section, title: block.title, columns: columnsOf(points), points });
  }
  for (const { group, points } of throws.values()) {
    out.push({
      key: group.table, section: group.section, title: 'Throws (typed attempts + CSV readings)',
      columns: columnsOf(points), points,
    });
  }
  if (move.length) out.push({ key: 'MOVE', section: 'CATCHING', title: 'MOVE catches', columns: columnsOf(move), points: move });
  return out;
}

/** All tables, sections in order, newest point first in each. */
export function sortTables(tables: Table[]): Table[] {
  for (const t of tables) t.points.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
  return tables.sort((a, b) => SECTION_ORDER.indexOf(a.section) - SECTION_ORDER.indexOf(b.section));
}

/* ── Deleting from / restoring to report content ───────────────────────── */

export class PointConflict extends Error {}

/** A data point reference from the browser, checked field by field (null when
 *  it isn't one). Nothing else in it is trusted. */
export function cleanRef(raw: unknown): PointRef | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = (v: unknown) => (typeof v === 'string' && v.length > 0 && v.length <= 100 ? v : null);
  const int = (v: unknown, max: number) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? v : null);
  const fin = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  switch (r.kind) {
    case 'metrics': {
      if (!Array.isArray(r.ids) || !r.ids.length || r.ids.length > 5000) return null;
      const ids = r.ids.map(id);
      return ids.every((x): x is string => x != null) && new Set(ids).size === ids.length ? { kind: 'metrics', ids } : null;
    }
    case 'typed': {
      const reportId = id(r.reportId);
      const block = TYPED_BLOCKS.some((b) => b.id === r.block) ? (r.block as string) : null;
      const check = typeof r.check === 'string' && r.check.length <= 20000 ? r.check : null;
      return reportId && block && check != null ? { kind: 'typed', reportId, block, check } : null;
    }
    case 'entry': {
      const reportId = id(r.reportId);
      const entryId = id(r.entryId);
      if (!reportId || !entryId) return null;
      if (entryId !== LEGACY_ID) return { kind: 'entry', reportId, entryId };
      const spec = manualKind(r.of);
      return spec ? { kind: 'entry', reportId, entryId, of: spec.kind } : null;
    }
    case 'box': {
      const reportId = id(r.reportId);
      const path = typeof r.path === 'string' && findBox(r.path) ? r.path : null;
      const list = r.list === 'attempts' || r.list === 'csvAttempts' ? r.list : null;
      const index = int(r.index, 999);
      const value = fin(r.value);
      return reportId && path && list && index != null && value != null ? { kind: 'box', reportId, path, list, index, value } : null;
    }
    case 'move': {
      const reportId = id(r.reportId);
      const sessionId = id(r.sessionId);
      const catchId = id(r.catchId);
      return reportId && sessionId && catchId ? { kind: 'move', reportId, sessionId, catchId } : null;
    }
    case 'armThrow': {
      const reportId = id(r.reportId);
      const root = r.root === 'infieldAssessment' || r.root === 'outfieldAssessment' ? r.root : null;
      const index = int(r.index, 99);
      const value = fin(r.value);
      return reportId && root && index != null && value != null ? { kind: 'armThrow', reportId, root, index, value } : null;
    }
    default:
      return null;
  }
}

export type ContentUndo =
  | { op: 'typed'; block: string; values: { path: string; raw: unknown; formRaw?: unknown }[] }
  | { op: 'entry'; entry: ManualEntry }
  | {
      op: 'box'; path: string; list: 'attempts' | 'csvAttempts'; index: number; value: number; csvFile?: string | null;
      /** The form copy: the typed attempt as it was written / the CSV throw it was in. */
      formRaw?: unknown; formIndex?: number | null; formCsvShell?: unknown;
    }
  | { op: 'move'; sessionId: string; index: number; item: unknown }
  | { op: 'armThrow'; root: 'infieldAssessment' | 'outfieldAssessment'; index: number; raw: unknown };

function setAt(obj: any, path: string[], value: unknown) {
  let cur = obj;
  for (const k of path.slice(0, -1)) {
    if (cur[k] == null || typeof cur[k] !== 'object') cur[k] = {};
    cur = cur[k];
  }
  cur[path[path.length - 1]] = value;
}

const CHANGED = 'This changed since the page loaded — reload and try again.';

/** Where a content data point sits (table + section) and its name. */
export function describeContentRef(reportType: string, content: any, ref: PointRef, title: string): { key: string; section: Section; label: string } {
  if (ref.kind === 'typed') {
    const b = TYPED_BLOCKS.find((x) => x.id === ref.block);
    return { key: b?.table ?? 'TYPED', section: b?.section ?? 'OTHER', label: `${b ? oneOf(b) : 'Typed numbers'} · ${title}` };
  }
  if (ref.kind === 'entry') {
    const e = ref.entryId === LEGACY_ID ? null : entriesOf(content).find((x) => x.id === ref.entryId);
    const spec = manualKind(e?.kind ?? ref.of);
    const b = TYPED_BLOCKS.find((x) => x.id === spec?.block);
    return {
      key: b?.table ?? 'TYPED', section: b?.section ?? 'OTHER',
      label: `${b ? oneOf(b) : 'Manual entry'}${e ? ` · ${dayText(e.date)}` : ''} · ${title}`,
    };
  }
  if (ref.kind === 'box') {
    const found = findBox(ref.path);
    const unit = found?.spec.unit ?? '';
    return {
      key: found?.group.table ?? 'THROWS', section: found?.group.section ?? 'OTHER',
      label: `${found?.spec.label ?? 'Throw'} ${ref.value}${unit === '%' ? '%' : ` ${unit}`} (${ref.list === 'csvAttempts' ? 'csv' : 'typed'} #${ref.index + 1}) · ${title}`,
    };
  }
  if (ref.kind === 'move') {
    const s = (content?.moveReceiving?.sessions ?? []).find((x: any) => String(x?.sessionId) === ref.sessionId);
    const c = (s?.catches ?? []).find((x: any) => String(x?.catchId) === ref.catchId);
    return { key: 'MOVE', section: 'CATCHING', label: `MOVE catch #${c?.number ?? '?'} · ${title}` };
  }
  if (ref.kind === 'armThrow') {
    const infield = ref.root === 'infieldAssessment';
    return {
      key: infield ? 'THROWS_INFIELD' : 'THROWS_OUTFIELD', section: infield ? 'INFIELD' : 'OUTFIELD',
      label: `Arm Strength throw ${ref.value} mph (typed #${ref.index + 1}) · ${title}`,
    };
  }
  return { key: 'OTHER', section: 'OTHER', label: title };
}

/** Take one data point out of a report's content (and the editor's form
 *  copy). Throws PointConflict when it isn't there as listed (someone
 *  changed the report meanwhile). */
export function removeFromContent(reportType: string, content: any, ref: PointRef): { content: any; undo: ContentUndo } {
  const next = JSON.parse(JSON.stringify(content ?? {}));
  if (ref.kind === 'entry') {
    if (ref.entryId === LEGACY_ID) {
      const b = TYPED_BLOCKS.find((x) => x.id === manualKind(ref.of)?.block && x.reportType === reportType);
      if (!b) throw new PointConflict(CHANGED);
      return removeFromContent(reportType, content, { kind: 'typed', reportId: ref.reportId, block: b.id, check: blockCheck(blockValues(b, next)) });
    }
    const gone = removeEntry(next, ref.entryId);
    if (!gone) throw new PointConflict(CHANGED);
    return { content: gone.content, undo: { op: 'entry', entry: gone.entry } };
  }
  if (ref.kind === 'typed') {
    const b = TYPED_BLOCKS.find((x) => x.id === ref.block && x.reportType === reportType);
    if (!b) throw new PointConflict('That typed block isn\'t on this report.');
    // Dated entries were saved since: the block is their summary now.
    if (entriesOf(next, kindOf(b)?.kind).length && kindOf(b)) throw new PointConflict(CHANGED);
    const vals = blockValues(b, next);
    if (!vals.length || blockCheck(vals) !== ref.check) throw new PointConflict(CHANGED);
    const values = vals.map((v) => {
      const fp = formPathOf(v.path);
      const formRaw = fp ? pathAt(next, fp) : undefined;
      setAt(next, v.path.split('.'), null);
      // The form holds strings; '' is its blank box.
      if (fp && formRaw !== undefined) setAt(next, fp, '');
      return { path: v.path, raw: v.raw, ...(formRaw !== undefined ? { formRaw } : {}) };
    });
    return { content: next, undo: { op: 'typed', block: b.id, values } };
  }
  if (ref.kind === 'box') {
    const found = findBox(ref.path);
    if (!found || found.group.reportType !== reportType) throw new PointConflict('That throw isn\'t on this report.');
    const box = pathAt(next, ref.path.split('.')) as any;
    const arr: unknown[] | null = box && Array.isArray(box[ref.list]) ? box[ref.list] : null;
    if (!arr || typedNumber(arr[ref.index]) !== ref.value) throw new PointConflict(CHANGED);
    const csvFile = ((pathAt(next, found.group.root.split('.')) as any)?.csvFile as string | undefined) ?? null;
    const undo: Extract<ContentUndo, { op: 'box' }> = { op: 'box', path: ref.path, list: ref.list, index: ref.index, value: ref.value, csvFile };
    const formBox = formPathOf(ref.path);
    const form = formBox ? (pathAt(next, formBox) as any) : null;
    if (ref.list === 'attempts') {
      arr[ref.index] = null;
      // The form's attempt box, when it reads the same number.
      if (form && Array.isArray(form.attempts) && sameNumber(formNumber(form.attempts[ref.index]), ref.value)) {
        undo.formRaw = form.attempts[ref.index];
        form.attempts[ref.index] = '';
      }
    } else {
      arr.splice(ref.index, 1);
      removeFormCsvReading(next, found.spec.key, ref.index, ref.value, undo);
    }
    setAt(next, ref.path.split('.'), recomputeBox(box, found.spec));
    clearCsvFileIfEmpty(next, found.group);
    return { content: next, undo };
  }
  if (ref.kind === 'move') {
    const s = (next?.moveReceiving?.sessions ?? []).find((x: any) => String(x?.sessionId) === ref.sessionId);
    const catches: any[] | null = s && Array.isArray(s.catches) ? s.catches : null;
    const index = catches ? catches.findIndex((c) => String(c?.catchId) === ref.catchId) : -1;
    if (index < 0) throw new PointConflict(CHANGED);
    const [item] = catches!.splice(index, 1);
    s.catchCount = catches!.length;
    return { content: next, undo: { op: 'move', sessionId: ref.sessionId, index, item } };
  }
  if (ref.kind === 'armThrow') {
    const root = ref.root;
    if (!FORM_KEY[root] || (root === 'infieldAssessment') !== (reportType === 'INFIELD') || (reportType !== 'INFIELD' && reportType !== 'OUTFIELD')) {
      throw new PointConflict('That throw isn\'t on this report.');
    }
    const list = armThrowsOf(next, root);
    if (!list || !sameNumber(formNumber(list[ref.index]), ref.value)) throw new PointConflict(CHANGED);
    const raw = list[ref.index];
    const throws = [...list];
    throws[ref.index] = '';
    setArmFromThrows(next, root, throws);
    return { content: next, undo: { op: 'armThrow', root, index: ref.index, raw } };
  }
  throw new PointConflict('Unknown data point.');
}

/** Blank the CSV reading in the catching form copy: the `index`-th throw
 *  with a reading in that column (the readings list skips blanks). When the
 *  form's CSV has no readings left it's dropped, like the report's file name. */
function removeFormCsvReading(content: any, boxKey: string, index: number, value: number, undo: Extract<ContentUndo, { op: 'box' }>) {
  const field = CSV_FIELD[boxKey];
  const csv = content?.catchingFormData?.throwing?.csv;
  if (!field || !csv || !Array.isArray(csv.throws)) return;
  let seen = -1;
  const k = csv.throws.findIndex((t: any) => csvReadingOk(t?.[field]) && ++seen === index);
  if (k < 0 || !sameNumber(csv.throws[k][field], value)) return;
  csv.throws[k][field] = null;
  undo.formIndex = k;
  const left = csv.throws.some((t: any) => csvReadingOk(t?.pop) || csvReadingOk(t?.exchange) || csvReadingOk(t?.velocity));
  if (!left) {
    undo.formCsvShell = JSON.parse(JSON.stringify(csv));
    content.catchingFormData.throwing.csv = null;
  }
}

function clearCsvFileIfEmpty(content: any, group: BoxGroup) {
  if (group.reportType !== 'CATCHING') return;
  const root = pathAt(content, group.root.split('.')) as any;
  if (!root || typeof root !== 'object' || !root.csvFile) return;
  const anyCsv = group.boxes.some((b) => Array.isArray(root[b.key]?.csvAttempts) && root[b.key].csvAttempts.length);
  if (!anyCsv) root.csvFile = null;
}

/** Put a deleted content point back (and into the form copy). Throws
 *  PointConflict when its place now holds something else (a number typed
 *  since, a different CSV loaded) -- nothing is overwritten. */
export function restoreToContent(
  reportType: string, content: any, undo: ContentUndo,
  /** The report's own day + an id maker (undated numbers going back beside dated entries become one). */
  ctx: { reportDay: string; newId: () => string } = { reportDay: new Date().toISOString().slice(0, 10), newId: randomUUID },
): any {
  const next = JSON.parse(JSON.stringify(content ?? {}));
  if (undo.op === 'entry') {
    if (manualKind(undo.entry?.kind)?.reportType !== reportType) throw new PointConflict('That entry isn\'t for this kind of report.');
    const back = restoreEntry(next, undo.entry, ctx);
    if (!back) throw new PointConflict('That entry is already back on the report.');
    return back;
  }
  if (undo.op === 'typed') {
    const spec = MANUAL_KINDS.find((k) => k.block === undo.block);
    if (spec && entriesOf(next, spec.kind).length) {
      const values: Record<string, number> = {};
      for (const v of undo.values) {
        const n = typedNumber(v.raw);
        if (n != null) values[v.path.split('.')[1]] = n;
      }
      const entry: ManualEntry = { id: ctx.newId(), kind: spec.kind, date: ctx.reportDay, values, savedAt: new Date().toISOString() };
      return restoreEntry(next, entry, ctx);
    }
    const taken = undo.values.filter((v) => {
      const now = typedNumber(pathAt(next, v.path.split('.')));
      const fp = formPathOf(v.path);
      const formNow = fp ? formNumber(pathAt(next, fp)) : null;
      return (now != null && now !== 0) || (formNow != null && formNow !== 0);
    });
    if (taken.length) throw new PointConflict('Those boxes have new numbers typed in since — nothing was restored.');
    for (const v of undo.values) {
      setAt(next, v.path.split('.'), v.raw);
      const fp = formPathOf(v.path);
      if (fp && v.formRaw !== undefined && pathAt(next, fp.slice(0, -1)) && typeof pathAt(next, fp.slice(0, -1)) === 'object') {
        setAt(next, fp, v.formRaw);
      }
    }
    return next;
  }
  if (undo.op === 'box') {
    const found = findBox(undo.path);
    if (!found || found.group.reportType !== reportType) throw new PointConflict('That throw box isn\'t on this report any more.');
    const rootObj = pathAt(next, found.group.root.split('.')) as any;
    if (undo.list === 'csvAttempts' && undo.csvFile && rootObj?.csvFile && rootObj.csvFile !== undo.csvFile) {
      throw new PointConflict('A different CSV was loaded on that report since — nothing was restored.');
    }
    const box = (pathAt(next, undo.path.split('.')) as any) ?? {};
    const arr: unknown[] = Array.isArray(box[undo.list]) ? box[undo.list] : [];
    const formBox = formPathOf(undo.path);
    const form = formBox ? (pathAt(next, formBox) as any) : null;
    if (undo.list === 'attempts') {
      if (typedNumber(arr[undo.index]) != null) throw new PointConflict('That attempt box has a new number in it — nothing was restored.');
      if (form && Array.isArray(form.attempts) && formNumber(form.attempts[undo.index]) != null) {
        throw new PointConflict('That attempt box has a new number in it — nothing was restored.');
      }
      while (arr.length <= undo.index) arr.push(null);
      arr[undo.index] = undo.value;
      if (form && Array.isArray(form.attempts) && undo.formRaw !== undefined) {
        while (form.attempts.length <= undo.index) form.attempts.push('');
        form.attempts[undo.index] = undo.formRaw;
      }
    } else {
      arr.splice(Math.min(undo.index, arr.length), 0, undo.value);
      restoreFormCsvReading(next, found.spec.key, undo);
    }
    box[undo.list] = arr;
    setAt(next, undo.path.split('.'), recomputeBox(box, found.spec));
    if (undo.list === 'csvAttempts' && found.group.reportType === 'CATCHING') {
      const root = pathAt(next, found.group.root.split('.')) as any;
      if (root && !root.csvFile && undo.csvFile) root.csvFile = undo.csvFile;
    }
    return next;
  }
  if (undo.op === 'move') {
    const s = (next?.moveReceiving?.sessions ?? []).find((x: any) => String(x?.sessionId) === undo.sessionId);
    if (!s) throw new PointConflict('That MOVE session isn\'t on this report any more.');
    const catches: any[] = Array.isArray(s.catches) ? s.catches : [];
    const id = String((undo.item as any)?.catchId);
    if (!catches.some((c) => String(c?.catchId) === id)) catches.splice(Math.min(undo.index, catches.length), 0, undo.item);
    s.catches = catches;
    s.catchCount = catches.length;
    return next;
  }
  if (undo.op === 'armThrow') {
    const formSnap = next?.[FORM_KEY[undo.root]]?.manualSnapshot?.armStrength;
    if (!formSnap || typeof formSnap !== 'object') throw new PointConflict('That report\'s Arm Strength throws aren\'t there any more.');
    const throws: unknown[] = Array.isArray(formSnap.throws) ? [...formSnap.throws] : [];
    if (formNumber(throws[undo.index]) != null) throw new PointConflict('That throw box has a new number in it — nothing was restored.');
    while (throws.length <= undo.index) throws.push('');
    throws[undo.index] = undo.raw;
    setArmFromThrows(next, undo.root, throws);
    return next;
  }
  throw new PointConflict('Unknown data point.');
}

/** Put a CSV reading back into the catching form copy (the throw it was in). */
function restoreFormCsvReading(content: any, boxKey: string, undo: Extract<ContentUndo, { op: 'box' }>) {
  const field = CSV_FIELD[boxKey];
  const throwing = content?.catchingFormData?.throwing;
  if (!field || !throwing || typeof throwing !== 'object' || undo.formIndex == null) return;
  if (!throwing.csv && undo.formCsvShell) throwing.csv = JSON.parse(JSON.stringify(undo.formCsvShell));
  const csv = throwing.csv;
  if (!csv || !Array.isArray(csv.throws) || (undo.csvFile && csv.fileName && csv.fileName !== undo.csvFile)) return;
  const t = csv.throws[undo.formIndex];
  if (t && typeof t === 'object' && !csvReadingOk(t[field])) t[field] = undo.value;
}
