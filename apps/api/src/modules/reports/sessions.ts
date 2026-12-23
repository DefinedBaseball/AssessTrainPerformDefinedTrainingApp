/* ─────────────────────────────────────────────────────────────────────────
   What one session is, wherever sessions are shown one by one: a dot on the
   trend charts (trend-points) and a set of charts in Data -> Player Data
   (player-data/chart-sessions).

   A session is one upload on one day. A file covering many days (a season's
   HitTrax or TrackMan export) is one session per day; a session that runs
   past midnight stays one.

   The same session uploaded more than once is still one. A repeat has the
   same READINGS, never just the same day:
     1. A whole copy: every metric has the same count, low, high and average
        as another session from that device. Its date can differ (a TrackMan
        PDF saved before the app read the PDF's own date sits on the day it
        was uploaded), so the earliest copy is the one kept.
     2. Swings already in a bigger session: every reading is in the other
        one, at the same time to the second (a HitTrax session saved again
        with fewer swings; the morning's CSV, then the whole day's).

   Pure (no database) so it is unit-tested.
   ───────────────────────────────────────────────────────────────────────── */
import { localDate } from '../integrations/move/move-session';

export interface Reading {
  uploadId: string | null;
  source: string;
  metricType: string;
  value: number;
  recordedAt: Date;
  rawData?: string | null;
}
export interface MetricSum { metricType: string; count: number; min: number; max: number; avg: number }
export interface Session {
  /** `${uploadId}|${day}` */
  id: string;
  uploadId: string;
  source: string;
  /** YYYY-MM-DD, the academy's day it started. */
  day: string;
  from: Date;
  to: Date;
  metrics: MetricSum[];
  /** Every single reading, when they were loaded. */
  readings?: Reading[];
}

/** Rows no upload owns share this id. */
export const NO_UPLOAD = 'none';
const SECOND = 1000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
/** Fewer readings than this could match by chance on different days. */
const ENOUGH = 5;

/** A file whose dates have no time parses to exactly midnight UTC: that's a
 *  plain day, and must not slide to the evening before in a US time zone. */
export const isPlainDay = (d: Date) => d.getTime() % DAY === 0;
export const dayOf = (d: Date, tz: string) => (isPlainDay(d) ? d.toISOString().slice(0, 10) : localDate(d, { offsetMinutes: null, tz }));

/* ── Building sessions ─────────────────────────────────────────────────── */

export function sumUp(readings: Reading[]): MetricSum[] {
  const by = new Map<string, number[]>();
  for (const r of readings) {
    const list = by.get(r.metricType);
    if (list) list.push(r.value); else by.set(r.metricType, [r.value]);
  }
  return [...by].map(([metricType, v]) => ({
    metricType, count: v.length,
    min: v.reduce((a, b) => Math.min(a, b)), max: v.reduce((a, b) => Math.max(a, b)), avg: v.reduce((a, b) => a + b, 0) / v.length,
  }));
}

/** A Blast Motion file keeps its averages, not its swings. When it covers
 *  several days each average carries its value per day (`rawData.days`):
 *  read that as one reading a day. */
export function expandDays(rows: Reading[]): Reading[] {
  return rows.flatMap((r) => {
    if (!r.rawData?.includes('"days"')) return [r];
    try {
      const days: unknown = JSON.parse(r.rawData).days;
      const list = Array.isArray(days) ? days.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d?.day) && Number.isFinite(d?.value)) : [];
      return list.length ? list.map((d) => ({ ...r, value: d.value as number, recordedAt: new Date(d.day), rawData: null })) : [r];
    } catch {
      return [r];
    }
  });
}

/** Single readings -> sessions, oldest first. A new one starts on a new day
 *  after a break of 3 hours, so a late session isn't cut in two at midnight. */
export function splitByDay(rows: Reading[], tz: string): Session[] {
  const uploads = new Map<string, Reading[]>();
  for (const r of rows) {
    const id = r.uploadId ?? NO_UPLOAD;
    const list = uploads.get(id);
    if (list) list.push(r); else uploads.set(id, [r]);
  }
  const out: Session[] = [];
  for (const [uploadId, all] of uploads) {
    // A TrackMan file's own averages cover the whole file; its pitches are the session.
    const pitches = all.filter((r) => r.metricType === 'trackman_pitch');
    const list = (pitches.length ? pitches : all).sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime());
    let current: Reading[] = [];
    let day = '';
    const close = () => {
      if (!current.length) return;
      out.push({
        id: `${uploadId}|${day}`, uploadId, source: current[0].source, day,
        from: current[0].recordedAt, to: current[current.length - 1].recordedAt, metrics: sumUp(current), readings: current,
      });
    };
    for (const r of list) {
      const last = current[current.length - 1];
      const rested = !last || r.recordedAt.getTime() - last.recordedAt.getTime() > 3 * HOUR;
      if (rested && dayOf(r.recordedAt, tz) !== day) {
        close();
        current = [];
        day = dayOf(r.recordedAt, tz);
      }
      current.push(r);
    }
    close();
  }
  return out.sort((a, b) => a.from.getTime() - b.from.getTime() || a.id.localeCompare(b.id));
}

/* ── Repeats ───────────────────────────────────────────────────────────── */

/** What identifies a session: a TrackMan file's pitches, else everything. */
const core = (s: Session) => {
  const pitches = s.metrics.filter((m) => m.metricType === 'trackman_pitch');
  return pitches.length ? pitches : s.metrics;
};
const countOf = (s: Session) => core(s).reduce((n, m) => n + m.count, 0);
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;

function sameReadings(a: Session, b: Session): boolean {
  if (a.source !== b.source) return false;
  const [x, y] = [core(a), core(b)];
  if (x.length !== y.length) return false;
  return x.every((m) => {
    const o = y.find((n) => n.metricType === m.metricType);
    return !!o && o.count === m.count && near(o.min, m.min) && near(o.max, m.max) && near(o.avg, m.avg);
  });
}

/** Rule 1. Ids of the sessions that are whole copies; the earliest is kept
 *  (`first`: the ones to keep before any other copy, whatever its date). */
export function wholeCopies(sessions: Session[], first: (s: Session) => boolean = () => false): Set<string> {
  const kept: Session[] = [];
  const copies = new Set<string>();
  const order = [...sessions].sort((a, b) =>
    Number(first(b)) - Number(first(a)) || a.from.getTime() - b.from.getTime() || a.id.localeCompare(b.id));
  for (const s of order) {
    const same = kept.some((k) => sameReadings(k, s) && (countOf(s) >= ENOUGH || Math.abs(k.from.getTime() - s.from.getTime()) < DAY));
    if (same) copies.add(s.id);
    else kept.push(s);
  }
  return copies;
}

/** Is `small` within `big`'s clock times? (`big` needs real times: a file
 *  dated by day only can't show that two swings are the same one.) */
const within = (small: Session, big: Session) =>
  small.source === big.source && small.id !== big.id && big.to > big.from
  && small.from.getTime() >= big.from.getTime() - SECOND && small.to.getTime() <= big.to.getTime() + SECOND;

/** Sessions whose single readings are needed to settle rule 2 (usually none). */
export function sessionsToCompare(sessions: Session[]): Session[] {
  const copies = wholeCopies(sessions);
  const kept = sessions.filter((s) => !copies.has(s.id));
  return kept.filter((a) => kept.some((b) => within(a, b) || within(b, a)));
}

/** Ids of the sessions that are another one over again (both rules). */
export function findRepeats(sessions: Session[], first?: (s: Session) => boolean): Set<string> {
  const repeats = wholeCopies(sessions, first);
  const key = (r: Reading) => `${r.metricType}|${r.value.toFixed(4)}`;
  const times = new Map<string, Map<string, number[]>>();
  const timesOf = (s: Session) => {
    let m = times.get(s.id);
    if (!m) {
      m = new Map();
      for (const r of s.readings ?? []) {
        const list = m.get(key(r));
        if (list) list.push(r.recordedAt.getTime()); else m.set(key(r), [r.recordedAt.getTime()]);
      }
      times.set(s.id, m);
    }
    return m;
  };
  const bySize = sessions.filter((s) => !repeats.has(s.id))
    .sort((a, b) => countOf(b) - countOf(a) || a.from.getTime() - b.from.getTime() || a.id.localeCompare(b.id));
  bySize.forEach((small, i) => {
    const mine = small.readings;
    if (!mine?.length) return;
    const inside = bySize.slice(0, i).some((big) => !repeats.has(big.id) && within(small, big)
      && mine.every((r) => timesOf(big).get(key(r))?.some((t) => Math.abs(t - r.recordedAt.getTime()) <= SECOND)));
    if (inside) repeats.add(small.id);
  });
  return repeats;
}
