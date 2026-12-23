/* ─────────────────────────────────────────────────────────────────────────
   Trend-chart points.

   Hitting and Pitching reports hold many sessions, so their charts plot ONE
   POINT PER SESSION, on the day it happened:
     - each day of each uploaded file (a CSV, a HitTrax capture, a TrackMan
       PDF), its rows collapsed with aggRuleFor (best for a Max, average
       otherwise);
     - each dated manual entry.
   The same session saved again is still one point (sessions.ts).
   Numbers typed before entries had dates count as one entry on the report's
   own day. Every other report type is one point per report, as before.

   Worked out when the chart loads, from the readings themselves -- nothing
   extra is stored, so old reports have every session with no backfill and a
   deleted swing or entry is gone from the chart at once. The REPORT_<id>
   rows (one set per report) stay what the leaderboards rank on.
   ───────────────────────────────────────────────────────────────────────── */
import { cleanPitchFields, withPossible } from '../../common/metric-limits';
import { TREND_METRIC_KEYS, aggRuleFor, collectUploadIds, extractReportMetrics } from './report-metrics.util';
import { MANUAL_KINDS, entriesOf, legacyValues } from './manual-entries';
import { MetricSum, NO_UPLOAD, Reading, Session, dayOf, expandDays, findRepeats, isPlainDay, sessionsToCompare, splitByDay, wholeCopies } from './sessions';
import { trackmanAggregates } from '../player-data/player-data-build';

export interface TrendPoint {
  value: number;
  /** An instant (ISO), or a plain "YYYY-MM-DD" when only the day is known. */
  recordedAt: string;
  /** What the session was: "HitTrax", "Manual entry · Blast Motion" ... */
  from?: string;
}

export interface TrendReport { id: string; reportType: string; content: string; createdAt: Date }
export interface ReportRow { source: string; metricType: string; value: number; recordedAt: Date }

const SESSION_TYPES = new Set(['HITTING', 'PITCHING']);
/** The averages a TrackMan file is saved with (trackmanAggregates). */
const TRACKMAN_KEYS = new Set(['fb_max_velo', 'fb_avg_velo', 'spin_rate', 'h_break', 'v_break', 'release_height', 'extension']);
const SOURCE_NAME: Record<string, string> = {
  HITTRAX: 'HitTrax', HITTRAX_POI: 'HitTrax', FULL_SWING: 'Full Swing', BLAST_MOTION: 'Blast Motion', TRACKMAN: 'TrackMan',
};

const when = (d: Date) => (isPlainDay(d) ? d.toISOString().slice(0, 10) : d.toISOString());

function parse(raw: string): any {
  try {
    const c = JSON.parse(raw || '{}');
    return typeof c === 'string' ? JSON.parse(c) : c ?? {};
  } catch {
    return {};
  }
}

/** Upload ids the player's Hitting / Pitching reports hold. */
export function sessionUploadIds(reports: TrendReport[]): string[] {
  return [...new Set(reports.filter((r) => SESSION_TYPES.has(r.reportType)).flatMap((r) => collectUploadIds(parse(r.content))))];
}

/** Every trend point, by metric, oldest first. Pure. */
export function buildTrendPoints(
  metricTypes: string[],
  reports: TrendReport[],
  sessions: Session[],
  reportRows: ReportRow[],
  /** Sessions that are another one over again: no point of their own. */
  repeats: ReadonlySet<string> = new Set(),
): Record<string, TrendPoint[]> {
  const wanted = new Set(metricTypes);
  const out: Record<string, TrendPoint[]> = {};
  const add = (metric: string, p: TrendPoint) => { if (wanted.has(metric)) (out[metric] ||= []).push(p); };

  const byUpload = new Map<string, Session[]>();
  for (const s of sessions) byUpload.set(s.uploadId, [...(byUpload.get(s.uploadId) ?? []), s]);

  const plotted = new Set<string>(repeats);    // ... and a file on two reports is still one session
  const entered = new Set<string>();           // the same manual entry saved twice is one too
  const covered = new Set<string>();           // `${reportId}|${metric}` its sessions already plot
  const sessionReports = reports.filter((r) => SESSION_TYPES.has(r.reportType));
  for (const r of sessionReports) {
    const content = parse(r.content);

    for (const session of [...new Set(collectUploadIds(content))].flatMap((id) => byUpload.get(id) ?? [])) {
      const swings = session.metrics.find((m) => m.metricType === 'max_exit_velo');
      for (const m of session.metrics) {
        // Avg Exit Velo is always the mean of the swings (see report-metrics).
        if (m.metricType === 'avg_exit_velo' && swings) continue;
        point(m[aggRuleFor(m.metricType)], m.metricType);
      }
      if (swings) point(swings.avg, 'avg_exit_velo');
      plotted.add(session.id);

      function point(value: number, metric: string) {
        if (!Number.isFinite(value)) return;
        covered.add(`${r.id}|${metric}`);
        // The session's own start, so it sits on the same day on every chart.
        if (!plotted.has(session.id)) add(metric, { value, recordedAt: when(session.from), from: SOURCE_NAME[session.source] ?? session.source });
      }
    }

    for (const e of entriesOf(content)) {
      const spec = MANUAL_KINDS.find((k) => k.kind === e.kind)!;
      const same = JSON.stringify([e.kind, e.date, Object.entries(e.values).sort(([a], [b]) => a.localeCompare(b))]);
      typed({ [spec.block]: e.values }, e.date, `Manual entry · ${spec.name}`, !entered.has(same));
      entered.add(same);
    }
    // Undated typed numbers, together as one point (HitTrax over Full Swing).
    const legacy = Object.fromEntries(MANUAL_KINDS
      .filter((k) => k.reportType === r.reportType)
      .map((k) => [k.block, legacyValues(content, k)])
      .filter(([, v]) => v));
    typed(legacy, r.createdAt.toISOString(), 'Manual entry');

    function typed(blocks: Record<string, unknown>, recordedAt: string, from: string, plot = true) {
      for (const m of extractReportMetrics(r.reportType, blocks)) {
        covered.add(`${r.id}|${m.metricType}`);
        if (plot) add(m.metricType, { value: m.value, recordedAt, from });
      }
    }
  }

  /* One point per report for everything else -- and for anything a Hitting /
     Pitching report carries that none of its sessions does. */
  const isSession = new Set(sessionReports.map((r) => r.id));
  for (const row of reportRows) {
    const id = row.source.replace(/^REPORT_/, '');
    if (isSession.has(id) && covered.has(`${id}|${row.metricType}`)) continue;
    add(row.metricType, { value: row.value, recordedAt: row.recordedAt.toISOString() });
  }

  for (const list of Object.values(out)) list.sort((a, b) => a.recordedAt.localeCompare(b.recordedAt));
  return out;
}

/** Every session the uploads hold, and which are repeats. Reads the database's
 *  sums per upload; single readings only for files covering several days and
 *  for sessions that could be part of another. */
async function loadSessions(prisma: any, playerId: string, uploadIds: string[], tz: string, metricTypes: string[]) {
  const mine = (ids: string[], more: object = {}) =>
    withPossible({ playerId, uploadId: { in: ids }, NOT: { source: { startsWith: 'REPORT_' } }, ...more });
  const select = { uploadId: true, source: true, metricType: true, value: true, recordedAt: true };
  const groups: any[] = await prisma.metric.groupBy({
    by: ['uploadId', 'source', 'metricType'],
    where: mine(uploadIds),
    _count: { _all: true },
    _max: { value: true, recordedAt: true },
    _min: { value: true, recordedAt: true },
    _avg: { value: true },
  });

  // Each upload as if it were one session.
  const whole = new Map<string, Session>();
  for (const g of groups) {
    const sum: MetricSum = { metricType: g.metricType, count: g._count._all, min: g._min.value, max: g._max.value, avg: g._avg.value };
    const [from, to] = [g._min.recordedAt as Date, g._max.recordedAt as Date];
    const id = g.uploadId ?? NO_UPLOAD;
    const s = whole.get(id);
    if (!s) { whole.set(id, { id, uploadId: id, source: g.source, day: '', from, to, metrics: [sum] }); continue; }
    s.metrics.push(sum);
    if (from < s.from) s.from = from;
    if (to > s.to) s.to = to;
  }

  // Copies go first, so a big file uploaded twice is only read once.
  const blast = [...whole.values()].filter((s) => s.source === 'BLAST_MOTION').map((s) => s.uploadId);
  const byDay: Reading[] = blast.length
    ? await prisma.metric.findMany({ where: mine(blast, { rawData: { contains: '"days"' } }), select: { ...select, rawData: true } })
    : [];
  const dated = new Set(byDay.map((r) => r.uploadId));
  const copies = wholeCopies([...whole.values()], (s) => dated.has(s.uploadId));
  const uploads = [...whole.values()].filter((s) => !copies.has(s.id));
  const manyDays = uploads.filter((s) => !dated.has(s.uploadId) && dayOf(s.from, tz) !== dayOf(s.to, tz));
  const split = new Set(manyDays.map((s) => s.uploadId));

  const pitchFiles = manyDays.filter((s) => s.metrics.some((m) => m.metricType === 'trackman_pitch')).map((s) => s.uploadId);
  const others = manyDays.map((s) => s.uploadId).filter((id) => !pitchFiles.includes(id));
  const wantsPitches = metricTypes.some((k) => TRACKMAN_KEYS.has(k));
  const [pitches, rows]: [Reading[], Reading[]] = await Promise.all([
    pitchFiles.length
      ? prisma.metric.findMany({ where: mine(pitchFiles, { metricType: 'trackman_pitch' }), select: { ...select, rawData: wantsPitches } })
      : [],
    others.length ? prisma.metric.findMany({ where: mine(others), select }) : [],
  ]);

  const sessions = [
    ...uploads.filter((s) => !split.has(s.uploadId) && !dated.has(s.uploadId))
      .map((s) => ({ ...s, id: `${s.uploadId}|${dayOf(s.from, tz)}`, day: dayOf(s.from, tz) })),
    ...splitByDay(expandDays(byDay.filter((r) => !copies.has(r.uploadId!))), tz),
    ...splitByDay(rows, tz),
    ...splitByDay(pitches, tz),
  ];

  const missing = sessionsToCompare(sessions).filter((s) => !s.readings);
  if (missing.length) {
    const loaded: Reading[] = await prisma.metric.findMany({ where: mine(missing.map((s) => s.uploadId)), select });
    for (const s of missing) {
      const own = loaded.filter((r) => r.uploadId === s.uploadId);
      const thrown = own.filter((r) => r.metricType === 'trackman_pitch');
      s.readings = thrown.length ? thrown : own;
    }
  }
  const repeats = findRepeats(sessions);
  // A whole copy still says its report's numbers are plotted (by the original).
  for (const s of whole.values()) if (copies.has(s.id)) { sessions.push(s); repeats.add(s.id); }

  // A day of a TrackMan file: its averages, worked out from that day's pitches.
  if (wantsPitches) {
    for (const s of sessions) {
      if (!pitchFiles.includes(s.uploadId) || repeats.has(s.id)) continue;
      const thrown = s.readings!.flatMap((r) => {
        const raw = parse(r.rawData ?? '');
        const p = cleanPitchFields(raw)?.pitch;
        return p ? [p] : [];
      });
      s.metrics.push(...trackmanAggregates(thrown, 'csv').map((a) => ({ metricType: a.metricType, count: 1, min: a.value, max: a.value, avg: a.value })));
    }
  }
  return { sessions, repeats };
}

/** Load + build a player's trend points (`prisma`: the Nest service or a
 *  plain client; `tz`: the academy's time zone, whose days sessions fall on). */
export async function trendPointsFor(prisma: any, playerId: string, metricTypes: string[], tz: string): Promise<Record<string, TrendPoint[]>> {
  const [allRows, reports, live] = await Promise.all([
    prisma.metric.findMany({
      where: withPossible({ playerId, metricType: { in: metricTypes }, source: { startsWith: 'REPORT_' } }),
      select: { source: true, metricType: true, value: true, recordedAt: true },
    }) as Promise<ReportRow[]>,
    prisma.report.findMany({
      where: { playerId, reportType: { in: [...SESSION_TYPES] } },
      select: { id: true, reportType: true, content: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    }) as Promise<TrendReport[]>,
    prisma.report.findMany({ where: { playerId }, select: { id: true } }) as Promise<{ id: string }[]>,
  ]);
  // A row whose report is gone is no session.
  const reportIds = new Set(live.map((r) => `REPORT_${r.id}`));
  const reportRows = allRows.filter((r) => reportIds.has(r.source));
  const uploadIds = sessionUploadIds(reports);
  if (!uploadIds.length || !metricTypes.some((k) => TREND_METRIC_KEYS.includes(k))) {
    return buildTrendPoints(metricTypes, reports, [], reportRows);
  }
  const { sessions, repeats } = await loadSessions(prisma, playerId, uploadIds, tz || 'UTC', metricTypes);
  return buildTrendPoints(metricTypes, reports, sessions, reportRows, repeats);
}
