import { PdfPage, PdfTextItem } from './trackman-pdf-pitches';

/* ─────────────────────────────────────────────────────────────────────────
   Who and when, read off the top of a TrackMan "Player Session Report":

       Defined Baseball Academy                       <- academy line
       Connor Olson   Pitching practice   13 Jun 2026 <- athlete · session · date

   Used by the email inbox to find the athlete. Pure (no I/O) so it's
   unit-tested.
   ───────────────────────────────────────────────────────────────────────── */

export interface TrackmanPdfHeader {
  athleteName: string | null;
  /** YYYY-MM-DD as printed (a calendar date -- no time zone). */
  sessionDate: string | null;
  sessionType: string | null;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

const pad = (n: number) => String(n).padStart(2, '0');
function ymd(y: number, m: number, d: number): string | null {
  if (!(y >= 2000 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 ? `${y}-${pad(m)}-${pad(d)}` : null;
}

/** "13 Jun 2026" | "Jun 13, 2026" | "June 13 2026" | "2026-06-13" | "6/13/2026" -> "2026-06-13". */
export function parseTrackmanDate(text: string): string | null {
  const t = text.trim().replace(/\s+/g, ' ');
  let m = t.match(/^(\d{1,2}) ([A-Za-z]{3,9})\.?,? (\d{4})$/);
  if (m) { const mo = MONTHS[m[2].slice(0, 4).toLowerCase()] ?? MONTHS[m[2].slice(0, 3).toLowerCase()]; return mo ? ymd(+m[3], mo, +m[1]) : null; }
  m = t.match(/^([A-Za-z]{3,9})\.? (\d{1,2}),? (\d{4})$/);
  if (m) { const mo = MONTHS[m[1].slice(0, 4).toLowerCase()] ?? MONTHS[m[1].slice(0, 3).toLowerCase()]; return mo ? ymd(+m[3], mo, +m[2]) : null; }
  m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return ymd(+m[1], +m[2], +m[3]);
  m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return ymd(+m[3], +m[1], +m[2]);
  return null;
}

/** Text items on the same printed line (within 3 pt), top to bottom. */
function lines(items: PdfTextItem[]): PdfTextItem[][] {
  const sorted = items.filter((i) => i.t.trim()).sort((a, b) => (a.y - b.y) || (a.x - b.x));
  const out: PdfTextItem[][] = [];
  for (const it of sorted) {
    const line = out[out.length - 1];
    if (line && Math.abs(line[0].y - it.y) <= 3) line.push(it);
    else out.push([it]);
  }
  return out.map((l) => l.sort((a, b) => a.x - b.x));
}

/** Split a line into phrases at gaps wider than a word space. */
function phrases(line: PdfTextItem[]): string[] {
  const out: string[][] = [];
  let prevEnd: number | null = null;
  for (const it of line) {
    const h = it.h ?? 7;
    const gap = prevEnd == null ? 0 : it.x - prevEnd;
    // Without a width we can't measure the gap: each item is its own phrase.
    if (!out.length || it.w == null || prevEnd == null || gap > h * 0.9) out.push([it.t.trim()]);
    else out[out.length - 1].push(it.t.trim());
    prevEnd = it.w != null ? it.x + it.w : null;
  }
  const joined = out.map((p) => p.join(' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
  // A date printed close to the text before it can share its phrase: split it off.
  return joined.flatMap((p) => {
    if (parseTrackmanDate(p)) return [p];
    const tok = p.split(' ');
    for (const k of [3, 1]) {
      if (tok.length > k && parseTrackmanDate(tok.slice(-k).join(' '))) {
        return [tok.slice(0, -k).join(' '), tok.slice(-k).join(' ')];
      }
    }
    return [p];
  });
}

const looksLikeName = (s: string) =>
  s.length >= 3 && s.length <= 60 && /[A-Za-z]/.test(s) && /^[\p{L}'’.\-\s]+$/u.test(s) && s.trim().includes(' ');

export function readTrackmanHeader(pages: PdfPage[]): TrackmanPdfHeader {
  const none: TrackmanPdfHeader = { athleteName: null, sessionDate: null, sessionType: null };
  const items = pages[0]?.items ?? [];
  if (!items.length) return none;
  const top = lines(items).slice(0, 4);

  // The athlete line is the first line near the top that carries a date.
  for (const line of top) {
    const ph = phrases(line);
    const di = ph.findIndex((p) => parseTrackmanDate(p) != null);
    if (di < 1) continue;
    const name = ph[0];
    if (!looksLikeName(name)) continue;
    return {
      athleteName: name,
      sessionDate: parseTrackmanDate(ph[di]),
      sessionType: ph.slice(1, di).join(' ') || null,
    };
  }
  // No date found: take the second line's first phrase if it reads like a name.
  const ph = top[1] ? phrases(top[1]) : [];
  return ph[0] && looksLikeName(ph[0]) ? { ...none, athleteName: ph[0] } : none;
}

/** Accent marks left behind by NFD normalisation (U+0300 to U+036F). */
const COMBINING_MARKS = new RegExp(`[${String.fromCharCode(0x300)}-${String.fromCharCode(0x36f)}]`, 'g');

/** Compare names loosely: case, accents, punctuation, "Last, First". */
export function normName(s: string): string {
  let t = s.normalize('NFD').replace(COMBINING_MARKS, '').toLowerCase().trim();
  if (t.includes(',')) {
    const [last, first] = t.split(',', 2);
    t = `${first} ${last}`;
  }
  return t.replace(/[’']/g, '').replace(/[^a-z0-9\s-]/g, ' ').replace(/[\s-]+/g, ' ').trim();
}
