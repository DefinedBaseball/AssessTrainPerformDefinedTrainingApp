/* ─────────────────────────────────────────────────────────────────────────
   Data -> Player Data -> Charts: the sessions to draw, each on its own charts.

   The same sessions the trend charts plot (reports/sessions): one per upload
   per day, a repeat left out. Here for every device that records where a ball
   went or a pitch moved -- Blast Motion measures the swing, not the ball.

   Pure (no database) so it is unit-tested.
   ───────────────────────────────────────────────────────────────────────── */
import { isPossibleReading } from '../../common/metric-limits';
import { NO_UPLOAD, Session, findRepeats, splitByDay } from '../reports/sessions';
import { BuildCtx, MetricRow, isEstimatedPitch, parseObj, reportOf } from './player-data-build';

export type ChartKind = 'spray' | 'zone' | 'contact' | 'pitches';
export interface ChartSession {
  id: string;
  section: 'HITTING' | 'PITCHING';
  source: 'HITTRAX' | 'FULL_SWING' | 'TRACKMAN';
  /** First and last reading: a many-day file is asked for one day at a time. */
  from: string;
  to: string;
  /** Batted balls, or pitches. */
  count: number;
  uploadId: string;
  /** A HitTrax POI file of the same session. */
  poiUploadId: string | null;
  report: string | null;
  file: string | null;
  /** Charts it has readings for ([] = numbers only, nothing to draw). */
  charts: ChartKind[];
}
export interface ChartSessions {
  /** Newest first. */
  sessions: ChartSession[];
  /** Copies left out, so each session shows once. */
  repeated: { HITTING: number; PITCHING: number };
}

const SECTION: Record<string, ChartSession['section']> = { HITTRAX: 'HITTING', HITTRAX_POI: 'HITTING', FULL_SWING: 'HITTING', TRACKMAN: 'PITCHING' };
const SECOND = 1000;

function chartsOf(s: Session): ChartKind[] {
  const has = (k: string) => s.metrics.some((m) => m.metricType === k);
  if (s.source === 'TRACKMAN') return has('trackman_pitch') ? ['pitches'] : [];
  if (s.source === 'FULL_SWING') return has('spray_angle') && has('distance') ? ['spray'] : [];
  const out: ChartKind[] = [];
  if (has('spray_z') || (has('spray_angle') && has('spray_dist'))) out.push('spray');
  if (has('strike_zone')) out.push('zone');
  if (has('poi_depth')) out.push('contact');
  return out;
}

export function chartSessions(metrics: MetricRow[], ctx: BuildCtx, tz: string): ChartSessions {
  const rows = metrics.filter((r) => SECTION[r.source] && isPossibleReading(r.metricType, r.value)
    // Pitches made up from a PDF's averages weren't thrown: such a file has its averages only.
    && !(r.metricType === 'trackman_pitch' && isEstimatedPitch(parseObj(r.rawData)))
    // The hitting charts load by file, so a loose reading has nothing to load.
    && (r.uploadId || r.source === 'TRACKMAN'));
  const all = splitByDay(rows, tz || 'UTC');
  const repeats = findRepeats(all, (s) => !!reportOf(ctx, s.uploadId).report); // of two copies, the one on a report (the one Trends plots)
  const repeated = { HITTING: 0, PITCHING: 0 };
  const out: ChartSession[] = [];
  const poi: Session[] = [];

  for (const s of all) {
    const charts = chartsOf(s);
    if (repeats.has(s.id)) { if (charts.length) repeated[SECTION[s.source]]++; continue; }
    if (s.source === 'HITTRAX_POI') { poi.push(s); continue; }
    out.push(toChart(s, charts));
  }
  // A POI file is the same export as a HitTrax file: draw them together.
  for (const p of poi) {
    const mate = out.find((s) => s.source === 'HITTRAX' && !s.poiUploadId
      && Date.parse(s.from) <= p.to.getTime() + SECOND && Date.parse(s.to) >= p.from.getTime() - SECOND);
    if (!mate) { out.push(toChart(p, ['contact'])); continue; }
    mate.poiUploadId = p.uploadId;
    if (!mate.charts.includes('contact')) mate.charts.push('contact');
    mate.from = new Date(Math.min(Date.parse(mate.from), p.from.getTime())).toISOString();
    mate.to = new Date(Math.max(Date.parse(mate.to), p.to.getTime())).toISOString();
  }
  out.sort((a, b) => b.from.localeCompare(a.from) || a.id.localeCompare(b.id));
  return { sessions: out, repeated };

  function toChart(s: Session, charts: ChartKind[]): ChartSession {
    const onlyPoi = s.source === 'HITTRAX_POI';
    const { report, session } = reportOf(ctx, s.uploadId === NO_UPLOAD ? null : s.uploadId);
    const main = s.source === 'TRACKMAN' ? 'trackman_pitch' : onlyPoi ? 'poi_depth' : 'max_exit_velo';
    return {
      id: s.id, section: SECTION[s.source], source: onlyPoi ? 'HITTRAX' : s.source as ChartSession['source'],
      from: s.from.toISOString(), to: s.to.toISOString(),
      count: s.metrics.find((m) => m.metricType === main)?.count ?? 0,
      uploadId: s.uploadId, poiUploadId: onlyPoi ? s.uploadId : null,
      report: report?.title ?? null, file: session, charts,
    };
  }
}
