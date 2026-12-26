import { createHash, randomBytes, randomInt } from 'crypto';
import type { Selection } from './hittrax-match';

/* Pure rules for the cage tablet (see cage.service.ts), kept apart from the
   database so they can be tested on their own. */

/** What the capture page last told us (it checks in every second or so). */
export interface Beat {
  /** Server time it checked in. */
  at: number;
  /** HitTrax PC clock minus server clock (ms). */
  skew: number;
  /** Reading the shared HitTrax window (paused still counts as sharing). */
  sharing: boolean;
  paused: boolean;
  /** When the capture was started (server time). */
  startedAt: number;
}

/** A capture page not heard from for this long is closed. A page that isn't
 *  sharing yet and is covered only gets a timer once a minute in Chrome. */
export const BEAT_MS = 90_000;
/** A second page open on the same capture (not sharing) can't overrule the
 *  one that's reading HitTrax while that one is still checking in. */
export const BEAT_HOLD_MS = 5_000;
/** A tablet that asked for its screen this recently is on. */
export const SCREEN_ON_MS = 20_000;
/** The coach has this long to type a new code into the tablet. */
export const PAIR_MS = 10 * 60_000;
/** A tap that had to be resent (Wi-Fi blip) counts from when it was made, up to this long ago. */
export const MAX_TAP_AGE_MS = 30_000;
export const MIN_SEARCH = 2;
export const SEARCH_LIMIT = 8;

export function nextBeat(prev: Beat | undefined, next: Beat): Beat {
  if (prev && prev.sharing && !next.sharing && next.at - prev.at < BEAT_HOLD_MS) return prev;
  return next;
}

/** Captures the tablet could follow, best first: one that's reading HitTrax,
 *  then the one started last. Pages that went quiet are left out. */
export function activeCaptures(beats: Iterable<[string, Beat]>, now: number): string[] {
  return [...beats]
    .filter(([, b]) => now - b.at <= BEAT_MS)
    .sort(([, a], [, b]) => Number(b.sharing) - Number(a.sharing) || b.startedAt - a.startedAt)
    .map(([id]) => id);
}

/** The session's athletes. Never set → everyone picked, in the order first picked. */
export function lineupOf(json: string | null | undefined, selections: Selection[]): string[] {
  if (json != null) {
    try {
      const a = JSON.parse(json);
      if (Array.isArray(a)) return [...new Set(a.filter((x): x is string => typeof x === 'string' && !!x))];
    } catch { /* fall through to the picks */ }
  }
  return [...new Set(selections.map((s) => s.playerId).filter((x): x is string => !!x))];
}

/** Picks with one more, in time order. `latest`: made just now, so it must
 *  come after every pick already there even if the two clocks disagree a bit. */
export function addPick(selections: Selection[], pick: Selection, latest: boolean): Selection[] {
  const last = selections[selections.length - 1];
  const at = latest && last && last.at >= pick.at && last.at - pick.at < 10_000 ? last.at + 1 : pick.at;
  return [...selections, { ...pick, at }].sort((a, b) => a.at - b.at);
}

/** Lower case, no accents or apostrophes: "O'Brien" is found by "obrien",
 *  "José" by "jose" (nobody hunts for those on a tablet keyboard). */
function plain(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f'\u2018\u2019`.]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Athletes whose name matches what was typed, best first: names (first or
 *  last) that start with it, then names that contain it. */
export function searchNames<T extends { name: string }>(people: T[], q: string, limit = SEARCH_LIMIT): T[] {
  const s = plain(q);
  if (s.length < MIN_SEARCH) return [];
  const rank = (name: string) => {
    const n = plain(name);
    if (n.startsWith(s)) return 0;
    if (n.split(/[\s-]+/).some((w) => w.startsWith(s))) return 1;
    return n.includes(s) ? 2 : -1;
  };
  return people
    .map((p) => ({ p, r: rank(p.name) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.p.name.localeCompare(b.p.name))
    .slice(0, limit)
    .map((x) => x.p);
}

export function newPairCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

/** "123 456" / "123-456" → "123456"; anything that isn't six digits → null. */
export function cleanPairCode(raw: unknown): string | null {
  const digits = typeof raw === 'string' || typeof raw === 'number' ? String(raw).replace(/[\s-]/g, '') : '';
  return /^\d{6}$/.test(digits) ? digits : null;
}

export function newScreenKey(): string {
  return randomBytes(32).toString('base64url');
}

export function hashScreenKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

/** Wrong codes across everyone, so a code can't be guessed by trying them
 *  all from many places. Resets every PAIR_MS. */
export class WrongCodeCap {
  private from = 0;
  private count = 0;
  constructor(private max = 50) {}
  blocked(now: number): boolean {
    if (now - this.from >= PAIR_MS) { this.from = now; this.count = 0; }
    return this.count >= this.max;
  }
  miss(now: number) {
    if (!this.blocked(now)) this.count += 1;
  }
}
