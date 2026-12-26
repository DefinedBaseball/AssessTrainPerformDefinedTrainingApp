/* HitTrax capture ↔ session CSV matching (pure: no Nest / Prisma).

   The capture page saves every pitch it saw on the HitTrax screen with the
   PC-clock time, the HitTrax pitch counter (P) and the athlete that was
   selected. The session CSV (Reports → Session Review → CSV File) has the
   exact numbers for every row. Confirmed on the academy's recordings:
     - P = running count of CSV rows with Pitch > 0 (tee rows, Pitch 0.0,
       never move it; no-contact rows do).
     - The CSV "Date" column is the same PC's wall clock, to the ms, with
       no time zone -> converted with the offset the capture page sent.
     - Every export starts at row 1, so only rows inside the capture's
       time window are used and a later export works just as well.
   Each CSV row is matched to a seen pitch by P (confirmed by time), else by
   time alone, else given to the athlete selected at that moment. Anything
   that isn't a clean P + time match carries a warning for the review. */

import * as Papa from 'papaparse';

export interface CsvRow {
  /** HitTrax row number ("#"). */
  n: number;
  /** Index into `records` (the parsed CSV objects). */
  idx: number;
  /** Epoch ms (CSV wall clock converted with the PC's offset). */
  at: number;
  pitch: number;
  /** Running count of Pitch > 0 rows; null for tee rows. */
  p: number | null;
  velo: number;
  la: number | null;
  dist: number | null;
  pts: number | null;
  res: string;
}

export interface ParsedHitTraxCsv {
  fields: string[];
  records: Record<string, string>[];
  rows: CsvRow[];
}

/** Columns every HitTrax session export has. */
const REQUIRED = ['#', 'date', 'pitch', 'velo'];

/** "12/2/2026 16:54:17.007" (HitTrax) or "2026-12-02 16:54:17" → epoch ms,
 *  reading it as the PC's local time (`tzOffsetMin` = Date.getTimezoneOffset()). */
export function hitTraxDateToMs(raw: string, tzOffsetMin: number): number | null {
  const s = (raw || '').trim();
  let y: number, mo: number, d: number;
  let rest: string;
  let m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(.*)$/.exec(s);
  if (m) { mo = +m[1]; d = +m[2]; y = +m[3]; rest = m[4]; }
  else {
    m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](.*)$/.exec(s);
    if (!m) return null;
    y = +m[1]; mo = +m[2]; d = +m[3]; rest = m[4];
  }
  const t = /^(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?\s*(AM|PM)?$/i.exec(rest.trim());
  if (!t) return null;
  let h = +t[1];
  const ap = t[5]?.toUpperCase();
  if (ap === 'PM' && h < 12) h += 12;
  if (ap === 'AM' && h === 12) h = 0;
  const ms = t[4] ? +t[4].padEnd(3, '0') : 0;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23) return null;
  return Date.UTC(y, mo - 1, d, h, +t[2], +t[3], ms) + tzOffsetMin * 60_000;
}

/** "2026-12-02T16:54:17.007-06:00" — the same instant with its offset, so the
 *  existing HitTrax parser stores the right time on any server. */
export function isoWithOffset(ms: number, tzOffsetMin: number): string {
  const local = new Date(ms - tzOffsetMin * 60_000);
  const sign = tzOffsetMin <= 0 ? '+' : '-';
  const abs = Math.abs(tzOffsetMin);
  const off = `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
  return local.toISOString().replace('Z', off);
}

export function parseHitTraxCsv(text: string, tzOffsetMin: number): ParsedHitTraxCsv {
  const parsed = Papa.parse<Record<string, string>>(text.replace(/^﻿/, ''), {
    header: true,
    skipEmptyLines: true,
    transformHeader: (h: string) => h.trim(),
  });
  const fields = (parsed.meta.fields || []).map((f) => f.trim());
  const lower = fields.map((f) => f.toLowerCase());
  const missing = REQUIRED.filter((r) => !lower.includes(r));
  if (missing.length) {
    throw new Error(`This isn't a HitTrax session CSV (missing ${missing.join(', ')}). Export it from Reports → Session Review → CSV File.`);
  }
  const key = (name: string) => fields[lower.indexOf(name)];
  const num = (v: string | undefined) => {
    if (v == null || v.trim() === '') return null;
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : null;
  };
  const records = parsed.data;
  const rows: CsvRow[] = [];
  let p = 0;
  records.forEach((r, idx) => {
    const n = parseInt(r[key('#')], 10);
    const at = hitTraxDateToMs(r[key('date')], tzOffsetMin);
    if (!Number.isFinite(n) || at == null) return;
    const pitch = num(r[key('pitch')]) ?? 0;
    if (pitch > 0) p++;
    const get = (name: string) => (lower.includes(name) ? r[key(name)] : undefined);
    rows.push({
      n, idx, at, pitch,
      p: pitch > 0 ? p : null,
      velo: num(get('velo')) ?? 0,
      la: num(get('la')),
      dist: num(get('dist')),
      pts: num(get('pts')),
      res: (get('res') || '').trim(),
    });
  });
  if (!rows.length) throw new Error('No HitTrax rows with a date were found in this CSV.');
  return { fields, records, rows };
}

export interface CapturedPitch {
  localId: number;
  p: number | null;
  at: number;
  kind: string;
  ev: number | null;
  la: number | null;
  playerId: string | null;
  removed: boolean;
  /** Starred in the live list (always goes in the athlete's video). */
  starred?: boolean;
}

export interface Selection {
  at: number;
  playerId: string | null;
  /** Picked on the cage tablet (absent = on the capture page). */
  by?: 'cage';
}

export type MatchHow = 'counter' | 'time' | 'tee' | 'selection';

export interface MatchedRow {
  n: number;
  at: number;
  p: number | null;
  tee: boolean;
  velo: number;
  la: number | null;
  dist: number | null;
  pts: number | null;
  res: string;
  playerId: string | null;
  localId: number | null;
  how: MatchHow;
  warn: string | null;
  /** The live pitch it matched was starred (and not removed). */
  starred: boolean;
}

export interface MatchResult {
  rows: MatchedRow[];
  /** Live time minus CSV time (ms); null when nothing matched by counter. */
  offsetMs: number | null;
  /** Pitches seen live that no CSV row matched (inside the CSV's time span). */
  unmatchedLocalIds: number[];
  warnings: string[];
  /** CSV time span, epoch ms. */
  csvFrom: number;
  csvTo: number;
}

/** How far a CSV time may be from the live time (after the offset). */
const TIME_TOLERANCE_MS = 2500;

export function selectionAt(selections: Selection[], at: number): string | null {
  let who: string | null = null;
  for (const s of selections) {
    if (s.at <= at) who = s.playerId;
    else break;
  }
  return who;
}

export function matchCapture(
  csv: CsvRow[],
  pitches: CapturedPitch[],
  selections: Selection[],
  window: { from: number; to: number },
): MatchResult {
  const sels = [...selections].sort((a, b) => a.at - b.at);
  const csvFrom = Math.min(...csv.map((r) => r.at));
  const csvTo = Math.max(...csv.map((r) => r.at));
  const warnings: string[] = [];

  // Clock offset from counter matches (normally a fraction of a second).
  const byP = new Map<number, CsvRow>();
  for (const r of csv) if (r.p != null) byP.set(r.p, r);
  const diffs: number[] = [];
  for (const s of pitches) {
    if (s.p == null) continue;
    const r = byP.get(s.p);
    if (r && Math.abs(s.at - r.at) < 10_000) diffs.push(s.at - r.at);
  }
  diffs.sort((a, b) => a - b);
  const offsetMs = diffs.length ? diffs[diffs.length >> 1] : null;
  const off = offsetMs ?? 0;

  const inWindow = csv.filter((r) => r.at + off >= window.from - 500 && r.at + off <= window.to + 5000);
  const used = new Set<number>();
  const live = pitches.filter((s) => s.kind !== 'tee');
  const tees = pitches.filter((s) => s.kind === 'tee');

  const rows: MatchedRow[] = inWindow.map((r) => {
    const t = r.at + off;
    let hit: CapturedPitch | undefined;
    let how: MatchHow = 'selection';
    let warn: string | null = null;

    if (r.p == null) {
      const cands = tees.filter((s) => !used.has(s.localId) && Math.abs(s.at - t) <= 4000);
      hit = cands.find((s) => s.ev != null && Math.abs(s.ev - r.velo) < 0.05) ?? cands[0];
      if (hit) how = 'tee';
      else warn = 'Tee swing not seen live: given to the athlete selected then';
    } else {
      hit = live.find((s) => !used.has(s.localId) && s.p === r.p && Math.abs(s.at - t) <= TIME_TOLERANCE_MS);
      if (hit) how = 'counter';
      else {
        const near = live
          .filter((s) => !used.has(s.localId) && Math.abs(s.at - t) <= TIME_TOLERANCE_MS)
          .sort((a, b) => Math.abs(a.at - t) - Math.abs(b.at - t));
        hit = near[0];
        if (hit) { how = 'time'; warn = "Pitch counter didn't match: placed by time"; }
        else warn = 'Not seen live: given to the athlete selected then';
      }
    }

    let playerId: string | null;
    if (hit) {
      used.add(hit.localId);
      playerId = hit.removed ? null : hit.playerId;
      if (hit.removed) warn = 'Removed in the live list';
      else if (hit.ev != null && r.velo > 0 && Math.abs(hit.ev - r.velo) >= 0.05) {
        warn = `Screen showed ${hit.ev} mph, CSV says ${r.velo}`;
      } else if (hit.kind === 'contact' && r.velo <= 0) {
        warn = 'Screen showed contact, CSV has no contact';
      } else if (hit.kind === 'noContact' && r.velo > 0) {
        warn = 'Screen showed no contact, CSV has a ball in play';
      }
    } else {
      playerId = selectionAt(sels, t);
    }
    if (!playerId && !hit?.removed && !warn) warn = 'No athlete was selected';

    return {
      n: r.n, at: r.at, p: r.p, tee: r.p == null,
      velo: r.velo, la: r.la, dist: r.dist, pts: r.pts, res: r.res,
      playerId, localId: hit?.localId ?? null, how, warn,
      starred: !!hit?.starred && !hit.removed,
    };
  });

  const unmatchedLocalIds = pitches
    .filter((s) => !s.removed && !used.has(s.localId) && s.at >= csvFrom + off - 5000 && s.at <= csvTo + off + 5000)
    .map((s) => s.localId);
  const firstLive = pitches.length ? Math.min(...pitches.map((s) => s.at)) : window.from;
  const lastLive = pitches.length ? Math.max(...pitches.map((s) => s.at)) : window.to;
  if (!rows.length) {
    warnings.push("This CSV has no rows from this capture's time. Export the CSV after the session, from the same HitTrax session.");
  } else if (csvTo + off < lastLive - 5000) {
    warnings.push('This CSV ends before the capture did: export it again after the last pitch.');
  }
  if (csvFrom + off > firstLive + 5000) {
    warnings.push('This CSV starts after the capture did: HitTrax may have been reset during the capture.');
  }
  if (unmatchedLocalIds.length) {
    warnings.push(`${unmatchedLocalIds.length} pitch${unmatchedLocalIds.length === 1 ? '' : 'es'} seen live ${unmatchedLocalIds.length === 1 ? "isn't" : "aren't"} in this CSV.`);
  }
  return { rows, offsetMs, unmatchedLocalIds, warnings, csvFrom, csvTo };
}

/** One athlete's rows as a CSV the existing HitTrax parser reads: the same
 *  columns, with Date rewritten to an ISO time carrying the PC's offset. */
export function athleteCsv(parsed: ParsedHitTraxCsv, ns: Set<number>, tzOffsetMin: number): string {
  const dateKey = parsed.fields.find((f) => f.toLowerCase() === 'date')!;
  const data = parsed.rows
    .filter((r) => ns.has(r.n))
    .map((r) => {
      const rec: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed.records[r.idx])) rec[k] = typeof v === 'string' ? v.trim() : v;
      rec[dateKey] = isoWithOffset(r.at, tzOffsetMin);
      return rec;
    });
  return Papa.unparse({ fields: parsed.fields, data });
}
