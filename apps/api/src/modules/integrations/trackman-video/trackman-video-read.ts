/* ─────────────────────────────────────────────────────────────────────────
   TrackMan video reader -- the pure parts (no DOM, no files, no network).

   A TrackMan pitch video (exported from the TrackMan app on the iPad) has
   the stats panel on the left and the camera on the right, with the
   athlete's name in a see-through dark pill at the bottom middle of the
   camera half. We read that name (plus the pitch type and speed off the
   panel for the video's title) and find the athlete on the roster.

   The same code runs in two places, so this file is kept IDENTICAL in:
     apps/api/src/modules/integrations/trackman-video/trackman-video-read.ts
       (emailed videos -- frames from ffmpeg, drawn on @napi-rs/canvas)
     apps/web/src/lib/trackman-video-read.ts
       (bulk upload on the iPad -- frames from a <video>, drawn on a canvas)
   Change both together.

   Tested on real exports (2026-12-16): at full and half size the name was
   read right on every frame, and never matched a look-alike name. Smaller
   copies need the later "passes" below; a frame can then come back a
   letter or two off, so a near miss is only ever a "please check", and the
   frames of one video vote.
   ───────────────────────────────────────────────────────────────────────── */

/** A box on the frame, as fractions of its width / height. */
export interface Box { x: number; y: number; w: number; h: number }

/* Measured on 1146x1280 iPad exports. */
/** The name pill (bottom middle of the camera half). */
export const NAME_BOX: Box = { x: 0.45, y: 0.915, w: 0.5, h: 0.07 };
/** "PITCH | FASTBALL" at the top of the stats panel. */
export const PITCH_BOX: Box = { x: 0, y: 0, w: 0.37, h: 0.05 };
/** The PITCH SPEED number (the box's label and "mph" are left out). */
export const SPEED_BOX: Box = { x: 0.03, y: 0.305, w: 0.14, h: 0.065 };

/**
 * How to turn a crop into black ink on white paper before reading it:
 * zoom it (`up` times, or to `height` pixels tall), then keep only light
 * pixels (every channel above `level`: the name's white letters) or dark
 * ones (every channel below `level`: the panel's grey text). Everything
 * else -- turf, shoes, the mound showing through the pill -- becomes paper.
 */
export interface InkPass { up?: number; height?: number; keep: 'light' | 'dark'; level: number }

/** How much to zoom a crop `cropHeight` pixels tall for this pass. */
export function zoomFor(pass: InkPass, cropHeight: number): number {
  if (pass.height) return Math.max(0.5, Math.min(12, pass.height / Math.max(1, cropHeight)));
  return pass.up || 1;
}

/** Tried in order until a roster name turns up: smaller or softer videos
 *  need a lower bar and a bigger zoom. */
export const NAME_PASSES: InkPass[] = [
  { up: 2, keep: 'light', level: 215 },
  { up: 2, keep: 'light', level: 185 },
  { up: 4, keep: 'light', level: 185 },
  { up: 4, keep: 'light', level: 155 },
  { up: 4, keep: 'light', level: 125 },
];
/** The pitch type is light grey -- a higher bar keeps all of it (18/18 at
 *  every size tested; 170 lost it on smaller copies). */
export const PITCH_PASS: InkPass = { height: 96, keep: 'dark', level: 210 };
/** The speed's narrow digits read best at a fixed size (a "7" zoomed too far
 *  reads as "1"): two sizes per frame, and the reads vote. Tested 24/24 each
 *  at full, half and a third of the export size. */
export const SPEED_PASSES: InkPass[] = [
  { height: 80, keep: 'dark', level: 170 },
  { height: 100, keep: 'dark', level: 170 },
];

/** Where in the clip to look, as fractions of its length, in order. */
export const FRAME_AT = [0.4, 0.65, 0.2, 0.85];

/** A fractional box in whole pixels, kept inside the frame. */
export function pixelBox(b: Box, width: number, height: number) {
  const x = Math.max(0, Math.min(width - 1, Math.round(b.x * width)));
  const y = Math.max(0, Math.min(height - 1, Math.round(b.y * height)));
  const w = Math.max(1, Math.min(width - x, Math.round(b.w * width)));
  const h = Math.max(1, Math.min(height - y, Math.round(b.h * height)));
  return { x, y, w, h };
}

/** Make an RGBA crop black ink (kept pixels) on white paper, in place. */
export function inkRgba(data: Uint8ClampedArray | Uint8Array, pass: InkPass): void {
  for (let i = 0; i + 3 < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const ink = pass.keep === 'light'
      ? Math.min(r, g, b) > pass.level
      : Math.max(r, g, b) < pass.level;
    const v = ink ? 0 : 255;
    data[i] = v; data[i + 1] = v; data[i + 2] = v; data[i + 3] = 255;
  }
}

/* ── Names ──────────────────────────────────────────────────────────────── */

const COMBINING = /[̀-ͯ]/g;

/** Lower-case letter words only: "@d Nick Steinbacher!" -> "d nick steinbacher". */
export function normRead(s: string): string {
  return String(s || '').normalize('NFD').replace(COMBINING, '').toLowerCase()
    .replace(/[’']/g, '').replace(/[^a-z]+/g, ' ').trim();
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/** One name an athlete may appear under: their name in the app, or the
 *  name TrackMan uses for them (a saved link). */
export interface RosterName { playerId: string; name: string }

export interface NameMatch {
  how: 'exact' | 'close' | 'ambiguous' | 'none';
  playerId: string | null;
  /** The roster name that matched. */
  name: string | null;
  /** Letters off, for a close match. */
  off?: number;
}

/** Letters a close match may be off by: 1 for short names, 2 for long ones. */
function allowance(key: string): number {
  return key.replace(/ /g, '').length >= 12 ? 2 : 1;
}

/**
 * Find the athlete whose name is in one read. "Exact" = the whole name
 * appears as its own words (or with the reader's stray space inside a
 * word, "St einbacher"). "Close" = a letter or two off, and clearly nearer
 * one athlete than any other. Junk the reader adds around the name (the
 * baseball icon reads as "@d", "tg)" ...) is ignored.
 */
export function matchName(read: string, roster: RosterName[]): NameMatch {
  const words = normRead(read).split(' ').filter(Boolean);
  if (!words.length) return { how: 'none', playerId: null, name: null };
  const exact = new Map<string, string>();
  const best = new Map<string, { off: number; name: string }>();
  for (const r of roster) {
    const key = normRead(r.name);
    const kw = key.split(' ').filter(Boolean);
    if (kw.length < 2) continue; // a first name alone matches too much
    const k = kw.length;
    const keyNs = kw.join('');
    let off = Infinity;
    let hit = false;
    for (let i = 0; i < words.length && !hit; i++) {
      if (i + k <= words.length) {
        const win = words.slice(i, i + k).join(' ');
        if (win === key) { hit = true; break; }
        off = Math.min(off, levenshtein(win, key));
      }
      for (let n = k; n <= k + 2 && i + n <= words.length; n++) {
        const joined = words.slice(i, i + n).join('');
        if (joined === keyNs) { hit = true; break; }
        if (n <= k + 1) off = Math.min(off, levenshtein(joined, keyNs));
      }
    }
    if (hit) { exact.set(r.playerId, r.name); continue; }
    if (off <= allowance(key)) {
      const was = best.get(r.playerId);
      if (!was || off < was.off) best.set(r.playerId, { off, name: r.name });
    }
  }
  if (exact.size === 1) {
    const [[playerId, name]] = [...exact];
    return { how: 'exact', playerId, name };
  }
  if (exact.size > 1) return { how: 'ambiguous', playerId: null, name: null };
  const ranked = [...best].sort((a, b) => a[1].off - b[1].off);
  if (!ranked.length) return { how: 'none', playerId: null, name: null };
  if (ranked.length > 1 && ranked[1][1].off === ranked[0][1].off) return { how: 'ambiguous', playerId: null, name: null };
  return { how: 'close', playerId: ranked[0][0], name: ranked[0][1].name, off: ranked[0][1].off };
}

export interface AthleteDecision {
  /** matched = sure; check = a near miss, a coach confirms; unknown = pick. */
  status: 'matched' | 'check' | 'unknown';
  playerId: string | null;
  /** The roster name it matched (matched / check). */
  name: string | null;
  /** What was read, tidied, for showing a coach (unknown). */
  read: string | null;
}

/**
 * The frames of one video vote. Any frame with the exact name wins, unless
 * another frame exactly names someone else (then a coach picks). With only
 * near misses, they must all point at the same athlete -- and even then a
 * coach confirms it.
 */
export function decideAthlete(reads: string[], roster: RosterName[]): AthleteDecision {
  const matches = reads.map((r) => matchName(r, roster));
  const shown = bestRead(reads);
  const exact = new Map(matches.filter((m) => m.how === 'exact').map((m) => [m.playerId as string, m.name]));
  if (exact.size === 1) {
    const [[playerId, name]] = [...exact];
    return { status: 'matched', playerId, name: name ?? null, read: shown };
  }
  if (exact.size > 1) return { status: 'unknown', playerId: null, name: null, read: shown };
  const close = matches.filter((m) => m.how === 'close');
  const ids = new Set(close.map((m) => m.playerId));
  if (close.length && ids.size === 1) {
    return { status: 'check', playerId: close[0].playerId, name: close[0].name, read: shown };
  }
  return { status: 'unknown', playerId: null, name: null, read: shown };
}

/** One read as plain name words, without the baseball icon's junk in front
 *  ("hg) Nick Smith" -> "nick smith"); '' when nothing is left. */
function tidyRead(read: string): string {
  const words = normRead(read).split(' ').filter((w) => w.length >= 2);
  while (words.length > 2 && words[0].length <= 2) words.shift();
  return words.join(' ');
}

/** Which of `reads` most of them agree on, once tidied (ties: the first). */
function agreedIndex(reads: string[]): number {
  const tidy = reads.map(tidyRead);
  const counts = new Map<string, number>();
  for (const t of tidy) if (t) counts.set(t, (counts.get(t) || 0) + 1);
  let pick = -1;
  for (let i = 0; i < tidy.length; i++) {
    if (tidy[i] && (pick < 0 || (counts.get(tidy[i]) || 0) > (counts.get(tidy[pick]) || 0))) pick = i;
  }
  return pick;
}

/** What was read, for showing a coach: the read most frames agree on (ties:
 *  the first frame, the clearest), as Title Case words. */
export function bestRead(reads: string[]): string | null {
  const i = agreedIndex(reads);
  if (i < 0) return null;
  return tidyRead(reads[i]).split(' ').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ').slice(0, 80);
}

/* ── Pitch type + speed (for the title) ────────────────────────────────── */

/** TrackMan's pitch types, as the panel prints them. */
const PITCH_TYPES = [
  'Fastball', 'Four-Seam', 'Two-Seam', 'Sinker', 'Cutter', 'Slider', 'Sweeper', 'Curveball',
  'Knuckle Curve', 'Slurve', 'Changeup', 'Splitter', 'Forkball', 'Knuckleball', 'Screwball',
];

/** "PITCH | FASTBALL" -> "Fastball"; null when it doesn't read as a known type. */
export function readPitchType(raw: string): string | null {
  const words = normRead(raw).split(' ').filter(Boolean);
  const at = words.findIndex((w) => w === 'pitch' || levenshtein(w, 'pitch') <= 1);
  const rest = at >= 0 ? words.slice(at + 1) : words;
  for (let n = Math.min(2, rest.length); n >= 1; n--) {
    for (let i = 0; i + n <= rest.length; i++) {
      const got = rest.slice(i, i + n).join('');
      if (got.length < 4) continue;
      for (const t of PITCH_TYPES) {
        const key = normRead(t).replace(/ /g, '');
        if (levenshtein(got, key) <= (key.length >= 8 ? 2 : 1)) return t;
      }
    }
  }
  return null;
}

/** "87.0" -> "87.0" (mph, one decimal); null outside 30-110 or unreadable. */
export function readSpeed(raw: string): string | null {
  const m = String(raw || '').match(/(\d{2,3})\s*[.,]\s*(\d)/);
  if (!m) return null;
  const v = Number(`${m[1]}.${m[2]}`);
  return v >= 30 && v <= 110 ? v.toFixed(1) : null;
}

/** The value most reads agree on (ties go to the first read). */
export function majority(values: (string | null)[]): string | null {
  const counts = new Map<string, number>();
  for (const v of values) if (v) counts.set(v, (counts.get(v) || 0) + 1);
  let top: string | null = null;
  let n = 0;
  for (const [v, c] of counts) if (c > n) { top = v; n = c; }
  return top;
}

export function videoTitle(pitchType: string | null, speed: string | null): string {
  const parts = ['TrackMan', pitchType, speed ? `${speed} mph` : null].filter(Boolean);
  return parts.length > 1 ? parts.join(' · ') : 'TrackMan Pitch';
}

/* ── Reading one video ──────────────────────────────────────────────────── */

/** What the platform supplies, for the frame at `at` (fraction of the clip). */
export interface FrameReader {
  /** Whether there is a frame there at all. */
  has(at: number): Promise<boolean>;
  /** The text in one box of that frame, after an ink pass ('' = none). */
  read(at: number, box: Box, pass: InkPass, digitsOnly?: boolean): Promise<string>;
}

export interface VideoReading {
  athlete: AthleteDecision;
  pitchType: string | null;
  speed: string | null;
  title: string;
  /** Raw name reads, one per frame looked at (kept so a later roster can re-match). */
  nameReads: string[];
}

/**
 * Read a video: the name on up to four frames (stopping once it's sure),
 * the pitch type, and the speed until two frames agree.
 */
export async function readVideo(reader: FrameReader, roster: RosterName[]): Promise<VideoReading> {
  const nameReads: string[] = [];
  const speeds: (string | null)[] = [];
  let pitchType: string | null = null;
  let pitchTries = 0;
  for (const at of FRAME_AT) {
    if (!(await reader.has(at))) continue;
    /* The name: each pass until one gives the exact name (once a frame has,
       later frames only get the first pass -- they are just a cross-check). */
    let chosen = '';
    let rank = -1;
    const tried: string[] = [];
    const passes = decideAthlete(nameReads, roster).status === 'matched' ? NAME_PASSES.slice(0, 1) : NAME_PASSES;
    for (const pass of passes) {
      const text = (await reader.read(at, NAME_BOX, pass)).trim();
      tried.push(text);
      const how = matchName(text, roster).how;
      const r = how === 'exact' ? 3 : how === 'close' ? 2 : how === 'ambiguous' ? 1 : 0;
      if (r > rank) { rank = r; chosen = text; }
      if (how === 'exact') break;
    }
    /* No pass found anyone (a name not on the roster): keep the read the
       passes agree on, so a coach sees "Nick Smith", not the roughest try. */
    if (rank === 0) chosen = tried[agreedIndex(tried)] ?? chosen;
    nameReads.push(chosen);
    if (!pitchType && pitchTries < 2) {
      pitchTries++;
      pitchType = readPitchType(await reader.read(at, PITCH_BOX, PITCH_PASS));
    }
    for (const pass of SPEED_PASSES) speeds.push(readSpeed(await reader.read(at, SPEED_BOX, pass, true)));

    /* Done once the name is sure and two frames' speeds mostly agree. */
    const sure = decideAthlete(nameReads, roster).status === 'matched';
    const known = speeds.filter(Boolean) as string[];
    const top = majority(known);
    const speedSettled = nameReads.length >= 2 && known.filter((s) => s === top).length >= Math.max(2, Math.ceil(known.length * 0.6));
    if (sure && (speedSettled || nameReads.length >= 3)) break;
  }
  const speed = majority(speeds);
  return {
    athlete: decideAthlete(nameReads, roster),
    pitchType,
    speed,
    title: videoTitle(pitchType, speed),
    nameReads,
  };
}
