/* HitTrax capture Save: what each athlete gets.

   On "Check the match" each athlete has two boxes, ticked on their own:
     Data   their swing numbers go on their stats
     Video  their swing video goes on their Hitting report
   Both, either one, or neither (not saved now -- their rows stay in the
   saved session, so the numbers can be added later). Both are ticked to
   start.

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
export type SaveBox = 'data' | 'video';
/** An athlete's two boxes. */
export interface Boxes { data: boolean; video: boolean }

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
  /** The Data / Video boxes. Missing = both ticked (how they start). */
  boxes: Record<string, Boxes>;
  /** CSV rows picked for the athlete's video. Missing = the default
   *  (top REEL_SIZE + starred). Kept while Video is unticked, so ticking it
   *  again brings the same swings back. */
  videos: Record<string, number[]>;
  /** Order in the video. Missing = hardest hit first. */
  order: Record<string, ReelOrder>;
  /** The CSV `videos` was picked on (the capture's csvAt): row numbers mean
   *  other swings in a different CSV, so `forCsv` drops them. */
  csv?: string;
}

export const NO_CHOICES: SaveChoices = { boxes: {}, videos: {}, order: {} };
const BOTH: Boxes = { data: true, video: true };

export const boxesOf = (c: SaveChoices, pid: string): Boxes => c.boxes[pid] ?? BOTH;

export const hasChoices = (c: SaveChoices) =>
  Object.keys(c.boxes).length > 0 || Object.keys(c.videos).length > 0 || Object.keys(c.order).length > 0;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Choices kept on this computer (localStorage), checked: anything odd is
 *  dropped. Older pages kept a `mode` per athlete instead of the boxes
 *  ('data' = both, 'video' = video only, 'none' = neither), and before that
 *  `oldNoData` = the athletes unticked under the single "Data" box (video
 *  only). */
export function readChoices(raw: unknown, oldNoData?: unknown): SaveChoices {
  const out: SaveChoices = { boxes: {}, videos: {}, order: {} };
  if (Array.isArray(oldNoData)) {
    for (const pid of oldNoData.slice(0, 1000)) if (typeof pid === 'string') out.boxes[pid] = { data: false, video: true };
  }
  if (!isObj(raw)) return out;
  if (isObj(raw.mode)) {
    for (const [pid, m] of Object.entries(raw.mode).slice(0, 1000)) {
      if (m === 'data') out.boxes[pid] = { data: true, video: true };
      else if (m === 'video') out.boxes[pid] = { data: false, video: true };
      else if (m === 'none') out.boxes[pid] = { data: false, video: false };
    }
  }
  if (isObj(raw.boxes)) {
    for (const [pid, b] of Object.entries(raw.boxes).slice(0, 1000)) {
      if (isObj(b) && typeof b.data === 'boolean' && typeof b.video === 'boolean') out.boxes[pid] = { data: b.data, video: b.video };
    }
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

/** Tick or untick one of an athlete's boxes (the other stays as it is). */
export function tickBox(c: SaveChoices, pid: string, box: SaveBox): SaveChoices {
  const b = boxesOf(c, pid);
  return { ...c, boxes: { ...c.boxes, [pid]: { ...b, [box]: !b[box] } } };
}

/** The same box for every athlete in `pids`: tick it for all — or, when
 *  all of them already have it, untick it for all. */
export function tickAll(c: SaveChoices, pids: string[], box: SaveBox): SaveChoices {
  const all = pids.length > 0 && pids.every((pid) => boxesOf(c, pid)[box]);
  const boxes = { ...c.boxes };
  for (const pid of pids) boxes[pid] = { ...boxesOf(c, pid), [box]: !all };
  return { ...c, boxes };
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
 *  both       numbers on their stats + their video
 *  data       numbers only (Video unticked, or no swing in their video)
 *  video      their video only, no numbers
 *  noVideo    Video only, but no swing in their video: nothing now
 *  none       neither box ticked: nothing now
 *  done       saved by an earlier Save that stopped part-way */
export type Outcome = 'both' | 'data' | 'video' | 'noVideo' | 'none' | 'done';

export interface AthletePlan {
  playerId: string;
  boxes: Boxes;
  /** All their rows from the session, in the order they happened. */
  rows: HitTraxReviewRow[];
  order: ReelOrder;
  /** The swings picked for their video, in video order (empty = none).
   *  Only made when Video is ticked -- see `makesVideo`. */
  video: HitTraxReviewRow[];
  /** Save makes their video (Video ticked and at least one swing). */
  makesVideo: boolean;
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
    const boxes = boxesOf(choices, pid);
    const order = choices.order[pid] ?? 'ev';
    const def = withStars.get(pid) ?? [];
    const top = topOnly.get(pid) ?? [];
    const picked = choices.videos[pid];
    const chosen = picked ? list.filter((r) => clips.has(r.n) && picked.includes(r.n)) : def;
    const video = orderRows(chosen, order);
    const done = alreadySaved.has(pid);
    const makesVideo = !done && boxes.video && video.length > 0;
    const outcome: Outcome = done ? 'done'
      : boxes.data ? (makesVideo ? 'both' : 'data')
      : boxes.video ? (makesVideo ? 'video' : 'noVideo')
      : 'none';
    out.push({
      playerId: pid,
      boxes,
      rows: list,
      order,
      video,
      makesVideo,
      isDefault: sameRows(video, def),
      isTop: video.length > 0 && sameRows(video, top),
      stars: def.length - top.length,
      outcome,
    });
  }
  return out;
}

/** What the Save request sends: the athletes saved now, the ones whose
 *  numbers are added, and the swings in the videos made (how a Video-only
 *  athlete is saved). */
export function saveRequest(plan: AthletePlan[]) {
  const go = plan.filter((p) => p.outcome === 'both' || p.outcome === 'data' || p.outcome === 'video');
  return {
    athletes: go,
    dataPlayers: go.filter((p) => p.boxes.data).map((p) => p.playerId),
    videoRows: go.filter((p) => p.makesVideo).flatMap((p) => p.video.map((r) => r.n)),
  };
}
