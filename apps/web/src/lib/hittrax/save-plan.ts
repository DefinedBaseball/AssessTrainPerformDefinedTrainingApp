/* HitTrax capture Save: what each athlete gets.

   On "Check the match" each athlete has two boxes:
     Save w Data    their swing numbers go on their stats, plus their video
     Save w/o Data  only their video (weighted balls, drills) -- no numbers
   Ticking one unticks the other; neither = not saved now (their rows stay
   in the saved session, so the numbers can be added later). Save w Data is
   ticked to start.

   Each athlete's video starts as their top REEL_SIZE exit velo (no fouls)
   plus every swing starred in the live list. Clicking their name lists all
   their swings from the session to add or take out (up to MAX_PICKED).

   No React or DOM here, so it can be tested on its own. */

import type { HitTraxReviewRow } from '@/lib/api';

/** Swings in an athlete's default video (their top exit velo). */
export const REEL_SIZE = 5;
/** Most swings a coach can pick for one video (4 s each at half speed). */
export const MAX_PICKED = 10;

export type ReelOrder = 'ev' | 'time';
export type SaveMode = 'data' | 'video' | 'none';

/** Anything with the CSV rows that have a clip (the clip Map). */
export interface HasClips { has(n: number): boolean }

export const isFoul = (res: string) => /foul/i.test(res);

/** Hardest hit first, or in the order they happened. */
export function orderRows(list: HitTraxReviewRow[], order: ReelOrder): HitTraxReviewRow[] {
  return [...list].sort(order === 'ev' ? (a, b) => b.velo - a.velo || a.at - b.at : (a, b) => a.at - b.at);
}

/** Each athlete's default video swings, hardest hit first: their top
 *  REEL_SIZE balls in play (no fouls) that have a clip, plus every swing
 *  starred in the live list that isn't one of those (any result — the coach
 *  chose it). `withStars: false` gives just the top REEL_SIZE. */
export function reelRows(
  rows: HitTraxReviewRow[],
  picks: Record<number, string | null>,
  clips: HasClips,
  withStars = true,
): Map<string, HitTraxReviewRow[]> {
  const by = new Map<string, HitTraxReviewRow[]>();
  for (const r of rows) {
    const pid = picks[r.n];
    if (!pid || !clips.has(r.n)) continue;
    const list = by.get(pid);
    if (list) list.push(r); else by.set(pid, [r]);
  }
  const out = new Map<string, HitTraxReviewRow[]>();
  for (const [pid, list] of by) {
    const keep = new Set(
      list.filter((r) => r.velo > 0 && !isFoul(r.res))
        .sort((a, b) => b.velo - a.velo || a.at - b.at)
        .slice(0, REEL_SIZE),
    );
    if (withStars) for (const r of list) if (r.starred) keep.add(r);
    if (keep.size) out.set(pid, orderRows([...keep], 'ev'));
  }
  return out;
}

/** The coach's choices on the review, per athlete. */
export interface SaveChoices {
  /** Missing = 'data' (Save w Data, ticked to start). */
  mode: Record<string, SaveMode>;
  /** CSV rows picked for the athlete's video. Missing = the default
   *  (top REEL_SIZE + starred); [] = no video. */
  videos: Record<string, number[]>;
  /** Order in the video. Missing = hardest hit first. */
  order: Record<string, ReelOrder>;
  /** The CSV `videos` was picked on (the capture's csvAt): row numbers mean
   *  other swings in a different CSV, so `forCsv` drops them. */
  csv?: string;
}

export const NO_CHOICES: SaveChoices = { mode: {}, videos: {}, order: {} };

export const hasChoices = (c: SaveChoices) =>
  Object.keys(c.mode).length > 0 || Object.keys(c.videos).length > 0 || Object.keys(c.order).length > 0;

const MODES = new Set<string>(['data', 'video', 'none']);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Choices kept on this computer (localStorage), checked: anything odd is
 *  dropped. `oldNoData` = the athletes unticked under the old single "Data"
 *  box (before Save w Data / Save w/o Data): they were video only. */
export function readChoices(raw: unknown, oldNoData?: unknown): SaveChoices {
  const out: SaveChoices = { mode: {}, videos: {}, order: {} };
  if (Array.isArray(oldNoData)) for (const pid of oldNoData.slice(0, 1000)) if (typeof pid === 'string') out.mode[pid] = 'video';
  if (!isObj(raw)) return out;
  if (isObj(raw.mode)) {
    for (const [pid, m] of Object.entries(raw.mode).slice(0, 1000)) if (typeof m === 'string' && MODES.has(m)) out.mode[pid] = m as SaveMode;
  }
  if (isObj(raw.videos)) {
    for (const [pid, ns] of Object.entries(raw.videos).slice(0, 1000)) {
      if (!Array.isArray(ns)) continue;
      out.videos[pid] = [...new Set(ns.filter((n): n is number => Number.isInteger(n) && n > 0))].slice(0, 500);
    }
  }
  if (isObj(raw.order)) {
    for (const [pid, o] of Object.entries(raw.order).slice(0, 1000)) if (o === 'ev' || o === 'time') out.order[pid] = o;
  }
  if (typeof raw.csv === 'string' && raw.csv.length <= 64) out.csv = raw.csv;
  return out;
}

/** The choices for the capture's current CSV (`stamp` = its csvAt): picked
 *  swings made on another CSV are dropped -- the boxes and orders stay. */
export function forCsv(c: SaveChoices, stamp: string): SaveChoices {
  return c.csv === stamp ? c : { ...c, csv: stamp, videos: {} };
}

/** Tick a box: ticking one unticks the other; unticking leaves neither. */
export function tickMode(c: SaveChoices, pid: string, m: 'data' | 'video'): SaveChoices {
  const cur = c.mode[pid] ?? 'data';
  return { ...c, mode: { ...c.mode, [pid]: cur === m ? 'none' : m } };
}

/** The same box for every athlete in `pids`: tick it for all — or, when
 *  all of them already have it, untick it for all (none saved). */
export function tickAll(c: SaveChoices, pids: string[], m: 'data' | 'video'): SaveChoices {
  const all = pids.length > 0 && pids.every((pid) => (c.mode[pid] ?? 'data') === m);
  const mode = { ...c.mode };
  for (const pid of pids) mode[pid] = all ? 'none' : m;
  return { ...c, mode };
}

/** Add a swing to the athlete's video, or take it out. `current` = the rows
 *  in their video now (the default until the coach changes it). Adding stops
 *  at MAX_PICKED. */
export function toggleSwing(c: SaveChoices, pid: string, n: number, current: number[]): SaveChoices {
  const has = current.includes(n);
  if (!has && current.length >= MAX_PICKED) return c;
  return { ...c, videos: { ...c.videos, [pid]: has ? current.filter((x) => x !== n) : [...current, n] } };
}

/** Set the athlete's video swings outright; null = back to the default. */
export function setSwings(c: SaveChoices, pid: string, ns: number[] | null): SaveChoices {
  const videos = { ...c.videos };
  if (ns) videos[pid] = ns; else delete videos[pid];
  return { ...c, videos };
}

export function setOrder(c: SaveChoices, pid: string, o: ReelOrder): SaveChoices {
  return { ...c, order: { ...c.order, [pid]: o } };
}

/** What Save does for an athlete:
 *  data     their numbers go on their stats (+ their video, if any)
 *  video    only their video (Save w/o Data)
 *  noVideo  Save w/o Data but no swing in their video: nothing now
 *  none     neither box ticked: nothing now
 *  done     saved by an earlier Save that stopped part-way */
export type Outcome = 'data' | 'video' | 'noVideo' | 'none' | 'done';

export interface AthletePlan {
  playerId: string;
  mode: SaveMode;
  /** All their rows from the session, in the order they happened. */
  rows: HitTraxReviewRow[];
  order: ReelOrder;
  /** The swings in their video, in video order (empty = no video). */
  video: HitTraxReviewRow[];
  /** Still the default video (top REEL_SIZE + starred). */
  isDefault: boolean;
  /** Just the top REEL_SIZE, no extras: the video is titled "Top 5". */
  isTop: boolean;
  /** Starred swings the default video adds on top of the top REEL_SIZE. */
  stars: number;
  outcome: Outcome;
}

const sameRows = (a: HitTraxReviewRow[], b: HitTraxReviewRow[]) => {
  if (a.length !== b.length) return false;
  const s = new Set(a.map((r) => r.n));
  return b.every((r) => s.has(r.n));
};

/** Every athlete with rows (in the order they first swung) and what Save
 *  does for each. A picked swing only counts while it's still that
 *  athlete's row and has a clip. */
export function planSave(
  rows: HitTraxReviewRow[],
  picks: Record<number, string | null>,
  clips: HasClips,
  choices: SaveChoices,
  alreadySaved: Set<string>,
): AthletePlan[] {
  const by = new Map<string, HitTraxReviewRow[]>();
  for (const r of [...rows].sort((a, b) => a.at - b.at)) {
    const pid = picks[r.n];
    if (!pid) continue;
    const list = by.get(pid);
    if (list) list.push(r); else by.set(pid, [r]);
  }
  const withStars = reelRows(rows, picks, clips, true);
  const topOnly = reelRows(rows, picks, clips, false);
  const out: AthletePlan[] = [];
  for (const [pid, list] of by) {
    const mode = choices.mode[pid] ?? 'data';
    const order = choices.order[pid] ?? 'ev';
    const def = withStars.get(pid) ?? [];
    const top = topOnly.get(pid) ?? [];
    const picked = choices.videos[pid];
    const chosen = picked ? list.filter((r) => clips.has(r.n) && picked.includes(r.n)) : def;
    const video = orderRows(chosen, order);
    const outcome: Outcome = alreadySaved.has(pid) ? 'done'
      : mode === 'data' ? 'data'
      : mode === 'video' ? (video.length ? 'video' : 'noVideo')
      : 'none';
    out.push({
      playerId: pid,
      mode,
      rows: list,
      order,
      video,
      isDefault: sameRows(video, def),
      isTop: video.length > 0 && sameRows(video, top),
      stars: def.length - top.length,
      outcome,
    });
  }
  return out;
}

/** What the Save request sends: the athletes whose numbers are added, and
 *  the swings in the videos (how a Save w/o Data athlete is saved). */
export function saveRequest(plan: AthletePlan[]) {
  const go = plan.filter((p) => p.outcome === 'data' || p.outcome === 'video');
  return {
    athletes: go,
    dataPlayers: go.filter((p) => p.outcome === 'data').map((p) => p.playerId),
    videoRows: go.flatMap((p) => p.video.map((r) => r.n)),
  };
}
