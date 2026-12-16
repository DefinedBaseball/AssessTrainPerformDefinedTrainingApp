'use client';

/* HitTrax swing videos on the capture review: point Chrome at HitTrax's
   video folder once, play any swing's clip, and on Save build each
   athlete's video from those clips — Quick Save (top 5 exit velo, no fouls,
   plus any swing starred in the live list),
   Select Save (the coach picks the swings) or no videos at all.
   The folder is only read — see lib/hittrax/video-folder.ts. */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { HitTraxReviewRow } from '@/lib/api';
import {
  canUseVideoFolder, folderPermission, indexClips, loadVideoFolder,
  matchClips, pickVideoFolder, type ClipHandle, type FsDir,
} from '@/lib/hittrax/video-folder';
import { joinClips, readClip } from '@/lib/hittrax/mp4-reel';
import theme from '../dashTheme.module.css';
import { StarIcon, fmtTime } from './ui';
import styles from './hittrax.module.css';

/** Swings in a Quick Save video. */
export const REEL_SIZE = 5;
/** Most swings a coach can pick for one video (4 s each at half speed). */
export const MAX_PICKED = 10;
/** Each 2 s clip plays for this long in the video. */
const CLIP_SECONDS = 4;
/** 2 = half speed: 120 fps clips play at 60 fps with every frame kept
 *  (Bunny encodes at most 60 fps, so real-time 120 fps would lose half). */
export const REEL_SLOW = 2;

export type FolderState = 'off' | 'unsupported' | 'loading' | 'none' | 'allow' | 'scanning' | 'ready' | 'error';

export interface SwingVideos {
  state: FolderState;
  folderName: string | null;
  /** CSV row number → its clip. */
  clips: Map<number, ClipHandle>;
  error: string | null;
  choose: () => Promise<void>;
  allow: () => Promise<void>;
  rescan: () => void;
}

const EMPTY = new Map<number, ClipHandle>();

export function useSwingVideos(rows: HitTraxReviewRow[] | null, tzOffsetMin: number, enabled: boolean): SwingVideos {
  const [state, setState] = useState<FolderState>(enabled ? 'loading' : 'off');
  const [dir, setDir] = useState<FsDir | null>(null);
  const [granted, setGranted] = useState(false);
  const [clips, setClips] = useState<Map<number, ClipHandle>>(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [scanTick, setScanTick] = useState(0);
  const scanId = useRef(0);

  // The folder picked on an earlier visit, if Chrome still has it.
  useEffect(() => {
    if (!enabled) { setState('off'); return; }
    if (!canUseVideoFolder()) { setState('unsupported'); return; }
    let live = true;
    void (async () => {
      const d = await loadVideoFolder();
      if (!live) return;
      if (!d) { setState('none'); return; }
      setDir(d);
      const p = await folderPermission(d);
      if (!live) return;
      if (p === 'granted') setGranted(true); else setState('allow');
    })();
    return () => { live = false; };
  }, [enabled]);

  // Find this CSV's clips: names only, rows' time span plus a few minutes.
  useEffect(() => {
    if (!enabled || !dir || !granted) return;
    if (!rows || rows.length === 0) { setClips(EMPTY); setState('ready'); return; }
    const id = ++scanId.current;
    setState('scanning');
    setError(null);
    let from = Infinity;
    let to = -Infinity;
    for (const r of rows) { from = Math.min(from, r.at); to = Math.max(to, r.at); }
    indexClips(dir, tzOffsetMin, from - 5 * 60_000, to + 5 * 60_000)
      .then((index) => {
        if (id !== scanId.current) return;
        setClips(matchClips(rows, index));
        setState('ready');
      })
      .catch((e: DOMException) => {
        if (id !== scanId.current) return;
        if (e?.name === 'NotAllowedError' || e?.name === 'SecurityError') { setGranted(false); setState('allow'); return; }
        setError(e?.name === 'NotFoundError'
          ? `The folder “${dir.name}” isn’t there any more. Choose it again.`
          : `Couldn’t read the video folder: ${e?.message || e}`);
        setState('error');
      });
  }, [enabled, dir, granted, rows, tzOffsetMin, scanTick]);

  const choose = useCallback(async () => {
    setError(null);
    try {
      const d = await pickVideoFolder();
      if (!d) return;
      setDir(d);
      setGranted(true);
      setScanTick((n) => n + 1);
    } catch (e) {
      setError(`Couldn’t open that folder: ${(e as Error).message || e}`);
      setState('error');
    }
  }, []);

  const allow = useCallback(async () => {
    if (!dir) return;
    setError(null);
    if ((await folderPermission(dir, true)) === 'granted') { setGranted(true); setScanTick((n) => n + 1); }
    else setError('Chrome didn’t allow it. Press Allow and choose “Allow on every visit” (or “Allow this time”).');
  }, [dir]);

  const rescan = useCallback(() => setScanTick((n) => n + 1), []);

  return { state, folderName: dir?.name ?? null, clips, error, choose, allow, rescan };
}

/* ── Reels ── */

const isFoul = (res: string) => /foul/i.test(res);

/** Each athlete's Quick Save swings, hardest hit first: their top REEL_SIZE
 *  balls in play (no fouls) that have a clip, plus every swing starred in the
 *  live list that isn't one of those (any result — the coach chose it).
 *  `withStars: false` gives just the top REEL_SIZE. */
export function reelRows(
  rows: HitTraxReviewRow[],
  picks: Record<number, string | null>,
  clips: Map<number, ClipHandle>,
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

/** Starred swings a Quick Save adds on top of the top REEL_SIZE. */
export function starredAdded(withStars: Map<string, HitTraxReviewRow[]>, top: Map<string, HitTraxReviewRow[]>): number {
  let n = 0;
  for (const [pid, list] of withStars) n += list.length - (top.get(pid)?.length ?? 0);
  return n;
}

/** "HitTrax Top 5 — Dec 10" (Quick Save) or "HitTrax 3 Swings — Dec 10" (picked). */
export function reelTitle(count: number, at: string | number, picked = false): string {
  const day = new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  if (picked) return `HitTrax ${count} Swing${count === 1 ? '' : 's'} — ${day}`;
  return `HitTrax ${count === 1 ? 'Best Swing' : `Top ${count}`} — ${day}`;
}

export type ReelOrder = 'ev' | 'time';

/** Hardest hit first, or in the order they happened. */
export function orderRows(list: HitTraxReviewRow[], order: ReelOrder): HitTraxReviewRow[] {
  return [...list].sort(order === 'ev' ? (a, b) => b.velo - a.velo || a.at - b.at : (a, b) => a.at - b.at);
}

export interface BuiltReel {
  file: File;
  title: string;
  /** Rows whose clip couldn't be read (e.g. HitTrax still writing it) — left out. */
  skipped: number[];
  /** Where each joined swing starts, in seconds (the order of the kept rows). */
  starts: number[];
}

/** Read the clips and join them (no re-encode) into one half-speed MP4.
 *  A clip that can't be read is left out rather than failing the video. */
export async function buildReel(
  list: HitTraxReviewRow[],
  clips: Map<number, ClipHandle>,
  titleFor: (count: number) => string,
): Promise<BuiltReel> {
  const good: Uint8Array[] = [];
  const skipped: number[] = [];
  for (const r of list) {
    try {
      const h = clips.get(r.n);
      if (!h) throw new Error('no clip');
      const bytes = new Uint8Array(await (await h.getFile()).arrayBuffer());
      readClip(bytes); // throws if the file is damaged or still being written
      good.push(bytes);
    } catch {
      skipped.push(r.n);
    }
  }
  if (!good.length) throw new Error(list.length === 1 ? 'its clip couldn’t be read' : 'none of its clips could be read');
  const title = titleFor(good.length);
  const reel = joinClips(good, { slow: REEL_SLOW });
  return { file: new File([reel.bytes as BlobPart], `${title}.mp4`, { type: 'video/mp4' }), title, skipped, starts: reel.starts };
}

/** "row 34's clip couldn't be read and was left out" */
export function skippedNote(rowsLeftOut: number[]): string {
  if (!rowsLeftOut.length) return '';
  const list = rowsLeftOut.map((n) => `#${n}`).join(', ');
  return `${rowsLeftOut.length === 1 ? 'swing' : 'swings'} ${list} couldn’t be read and ${rowsLeftOut.length === 1 ? 'was' : 'were'} left out`;
}

/* ── The review step ── */

export function SwingVideosPanel({ videos, rowCount }: { videos: SwingVideos; rowCount: number }) {
  const { state, folderName, clips, error } = videos;
  if (state === 'off' || state === 'loading') return null;

  if (state === 'unsupported') {
    return (
      <div className={`${theme.bubble} ${styles.pad}`}>
        <h2 className={styles.sectionTitle}>Swing videos</h2>
        <p className={`${styles.small} ${styles.muted}`} style={{ margin: 0 }}>
          Open this page in Chrome on the HitTrax PC to watch each swing and make each athlete&apos;s swing video.
        </p>
      </div>
    );
  }

  return (
    <div className={`${theme.bubble} ${styles.pad}`}>
      <div className={styles.row} style={{ alignItems: 'flex-start' }}>
        <div style={{ flex: 1, minWidth: 260 }}>
          <h2 className={styles.sectionTitle}>Swing videos</h2>
          {state === 'none' && (
            <p className={`${styles.small} ${styles.muted}`} style={{ margin: 0 }}>
              HitTrax saves a short video of every pitch. Choose its video folder once
              (<strong>C:\InMotion\Video</strong>) to watch each swing here and make each athlete&apos;s swing video
              when you save. This only reads the folder; HitTrax&apos;s files aren&apos;t changed.
            </p>
          )}
          {state === 'allow' && (
            <p className={`${styles.small} ${styles.muted}`} style={{ margin: 0 }}>
              Chrome needs your OK to read the HitTrax video folder{folderName ? ` (“${folderName}”)` : ''} again.
            </p>
          )}
          {state === 'scanning' && (
            <p className={`${styles.small} ${styles.muted}`} style={{ margin: 0 }}>Looking for this session&apos;s videos in “{folderName}”…</p>
          )}
          {state === 'ready' && (
            <>
              <p className={styles.small} style={{ margin: 0 }}>
                <strong>{clips.size} of {rowCount}</strong> swing{rowCount === 1 ? ' has' : 's have'} video
                <span className={styles.muted}> · folder “{folderName}”</span>
              </p>
              {rowCount > 0 && clips.size === 0 && (
                <p className={`${styles.small} ${styles.muted}`} style={{ margin: '6px 0 0' }}>
                  No clips from this session&apos;s times were found. Check that this is HitTrax&apos;s video folder
                  (C:\InMotion\Video) and that this is the PC HitTrax ran on.
                </p>
              )}
              {clips.size > 0 && (
                <p className={`${styles.small} ${styles.muted}`} style={{ margin: '6px 0 0' }}>
                  When you save, choose <strong>Quick Save</strong> (each athlete&apos;s top {REEL_SIZE} exit velo plus any swings starred ★ in the live list),{' '}
                  <strong>Select Save</strong> (pick the swings for each video) or save without videos.
                  Videos play at half speed with every frame kept and go to the athlete&apos;s Hitting videos.
                </p>
              )}
            </>
          )}
          {error && <div className={styles.errorBox}>{error}</div>}
        </div>
        <div className={styles.row}>
          {state === 'none' && <button type="button" className="btn btn-primary" onClick={() => void videos.choose()}>Choose the video folder</button>}
          {state === 'allow' && <button type="button" className="btn btn-primary" onClick={() => void videos.allow()}>Allow</button>}
          {state === 'ready' && rowCount > 0 && <button type="button" className="btn btn-outline btn-sm" onClick={videos.rescan}>Look again</button>}
          {(state === 'ready' || state === 'error' || state === 'allow') && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void videos.choose()}>Change folder</button>
          )}
        </div>
      </div>
    </div>
  );
}

/* ── Clip player ── */

const SPEEDS = [1, 0.5, 0.25] as const;

export function SwingClipPlayer({
  rows, clips, start, nameFor, onClose,
}: {
  /** Rows that have a clip, in table order. */
  rows: HitTraxReviewRow[];
  clips: Map<number, ClipHandle>;
  /** Row number to open on. */
  start: number;
  nameFor: (n: number) => string;
  onClose: () => void;
}) {
  const [i, setI] = useState(() => Math.max(0, rows.findIndex((r) => r.n === start)));
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [speed, setSpeed] = useState<number>(0.5);
  const videoRef = useRef<HTMLVideoElement>(null);
  const row = rows[i];

  useEffect(() => {
    const h = row ? clips.get(row.n) : undefined;
    if (!h) return;
    let live = true;
    let made: string | null = null;
    setErr(null);
    setUrl(null);
    h.getFile()
      .then((f) => {
        if (!live) return;
        made = URL.createObjectURL(f);
        setUrl(made);
      })
      .catch((e) => live && setErr(`Couldn’t open this clip: ${(e as Error).message || e}`));
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [row, clips]);

  useEffect(() => {
    const v = videoRef.current;
    if (v) { v.defaultPlaybackRate = speed; v.playbackRate = speed; }
  }, [speed, url]);

  const go = useCallback((d: number) => setI((x) => Math.min(rows.length - 1, Math.max(0, x + d))), [rows.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === 'ArrowRight') go(1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, onClose]);

  const stats = useMemo(() => {
    if (!row) return '';
    if (!(row.velo > 0)) return row.res || 'No contact';
    const bits = [`${row.velo.toFixed(1)} mph`];
    if (row.la != null) bits.push(`${Math.round(row.la)}°`);
    if (row.dist != null) bits.push(`${Math.round(row.dist)} ft`);
    if (row.res) bits.push(row.res);
    return bits.join(' · ');
  }, [row]);

  if (!row) return null;
  return (
    <div className={styles.overlay} onClick={onClose}>
      <div className={`${styles.dialog} ${styles.clipDialog}`} role="dialog" aria-modal="true" aria-label="Swing video" onClick={(e) => e.stopPropagation()}>
        <div className={styles.row} style={{ marginBottom: 10 }}>
          <h2 className={styles.dialogTitle} style={{ margin: 0 }}>
            #{row.n} <span className={styles.muted} style={{ fontWeight: 600 }}>· {nameFor(row.n)}</span>
          </h2>
          <span className={styles.spacer} />
          <span className={styles.small}>{stats}</span>
        </div>
        {err ? <div className={styles.errorBox}>{err}</div> : (
          <video
            key={url ?? 'none'}
            ref={videoRef}
            className={styles.clipVideo}
            src={url ?? undefined}
            autoPlay
            muted
            loop
            playsInline
            controls
            onLoadedMetadata={(e) => { e.currentTarget.playbackRate = speed; }}
          />
        )}
        <div className={styles.row} style={{ marginTop: 12 }}>
          <div className={styles.chips} style={{ margin: 0 }}>
            {SPEEDS.map((s) => (
              <button key={s} type="button" className={`${styles.chip} ${speed === s ? styles.chipOn : ''}`} onClick={() => setSpeed(s)}>
                {s === 1 ? 'Real time' : `${s}×`}
              </button>
            ))}
          </div>
          <span className={styles.spacer} />
          <span className={`${styles.small} ${styles.muted}`}>{i + 1} of {rows.length}</span>
          <button type="button" className="btn btn-outline btn-sm" onClick={() => go(-1)} disabled={i === 0}>‹ Prev</button>
          <button type="button" className="btn btn-outline btn-sm" onClick={() => go(1)} disabled={i >= rows.length - 1}>Next ›</button>
          <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

/* ── Save: Quick / Select / no videos ── */

export function SaveChoiceDialog({
  title, text, quickCount, starredCount = 0, dataCount, athleteCount, busy, onQuick, onSelect, onQuickNoData, onSelectNoData, onNone, onCancel,
}: {
  title: string;
  text: React.ReactNode;
  /** Athletes who'd get a Quick Save video. */
  quickCount: number;
  /** Athletes ticked for swing numbers, of `athleteCount` (not sent = all).
   *  The rest are video only in the data saves; none = data saves are off. */
  dataCount?: number;
  athleteCount?: number;
  /** Starred swings the Quick Save videos add on top of the top 5s. */
  starredCount?: number;
  busy: boolean;
  onQuick: () => void;
  onSelect: () => void;
  /** The same two, but only the videos are saved -- no swing numbers. */
  onQuickNoData: () => void;
  onSelectNoData: () => void;
  onNone: () => void;
  onCancel: () => void;
}) {
  const quickSub = quickCount === 0
    ? 'No swings with video to use.'
    : `Top ${REEL_SIZE} exit velo for each athlete (no fouls)${starredCount ? ` + ${starredCount} starred swing${starredCount === 1 ? '' : 's'}` : ''} · ${quickCount} video${quickCount === 1 ? '' : 's'}`;
  const noneTicked = dataCount === 0;
  const someTicked = dataCount != null && athleteCount != null && dataCount > 0 && dataCount < athleteCount;
  const offSub = 'No athlete is ticked under Data — use a save without Data below';
  return (
    <div className={styles.overlay} onClick={busy ? undefined : onCancel}>
      <div className={`${styles.dialog} ${styles.choiceDialog}`} role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <h2 className={styles.dialogTitle}>{title}</h2>
        <div className={styles.dialogText}>{text}</div>

        <div className={styles.choiceGroup}>
          Swing data + videos
          {someTicked && <span className={styles.choiceGroupNote}> — numbers for the {dataCount} ticked athlete{dataCount === 1 ? '' : 's'}; the other {athleteCount! - dataCount!} get{athleteCount! - dataCount! === 1 ? 's' : ''} video only</span>}
        </div>
        <div className={styles.choiceGrid}>
          <button type="button" className={`${styles.choiceBtn} ${styles.choiceMain}`} onClick={onQuick} disabled={busy || quickCount === 0 || noneTicked}>
            <span className={styles.choiceTitle}>Quick Save</span>
            <span className={styles.choiceSub}>{noneTicked ? offSub : quickSub}</span>
          </button>
          <button type="button" className={styles.choiceBtn} onClick={onSelect} disabled={busy || noneTicked}>
            <span className={styles.choiceTitle}>Select Save</span>
            <span className={styles.choiceSub}>{noneTicked ? offSub : 'Pick the swings for each athlete’s video, watch it, or skip an athlete'}</span>
          </button>
        </div>

        <div className={styles.choiceGroup}>
          Videos only <span className={styles.choiceGroupNote}>— swing numbers aren&apos;t added to anyone&apos;s stats (weighted balls, drills). The session stays here, so you can add them later.</span>
        </div>
        <div className={styles.choiceGrid}>
          <button type="button" className={styles.choiceBtn} onClick={onQuickNoData} disabled={busy || quickCount === 0}>
            <span className={styles.choiceTitle}>Quick Save without Data</span>
            <span className={styles.choiceSub}>{quickCount === 0 ? quickSub : `Same videos as Quick Save · ${quickCount} video${quickCount === 1 ? '' : 's'}`}</span>
          </button>
          <button type="button" className={styles.choiceBtn} onClick={onSelectNoData} disabled={busy}>
            <span className={styles.choiceTitle}>Select Save without Data</span>
            <span className={styles.choiceSub}>Pick the swings for each athlete&apos;s video</span>
          </button>
        </div>

        <div className={styles.choiceList} style={{ marginTop: 12 }}>
          <button type="button" className={styles.choiceBtn} onClick={onNone} disabled={busy || noneTicked}>
            <span className={styles.choiceTitle}>Save without videos</span>
            <span className={styles.choiceSub}>
              {noneTicked ? 'No athlete is ticked under Data' : someTicked ? 'Only the ticked athletes’ swing numbers are saved' : 'Only the swing numbers are saved'}
            </span>
          </button>
        </div>
        <div className={styles.dialogActions} style={{ alignItems: 'center' }}>
          {busy && <span className={styles.small} style={{ marginRight: 'auto' }}>Saving…</span>}
          <button type="button" className="btn btn-outline" onClick={onCancel} disabled={busy}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

/* ── Select Save: pick each athlete's swings ── */

export function SwingPicker({
  rows, picks, clips, athletes, nameFor, startedAt, busy, withData = true, videoOnly, onBack, onSave,
}: {
  rows: HitTraxReviewRow[];
  picks: Record<number, string | null>;
  clips: Map<number, ClipHandle>;
  /** Athletes being saved, in the order to show them. */
  athletes: string[];
  nameFor: (playerId: string) => string;
  startedAt: string;
  busy: boolean;
  /** false = "Select Save without Data": only the videos are saved. */
  withData?: boolean;
  /** With data: athletes unticked under Data -- they get only their video. */
  videoOnly?: Set<string>;
  onBack: () => void;
  /** Each athlete's swings for their video, in video order (no entry = no video). */
  onSave: (plan: Map<string, HitTraxReviewRow[]>) => void;
}) {
  // Each athlete's swings that have video.
  const byAthlete = useMemo(() => {
    const m = new Map<string, HitTraxReviewRow[]>();
    for (const r of rows) {
      const pid = picks[r.n];
      if (!pid || !clips.has(r.n)) continue;
      const list = m.get(pid);
      if (list) list.push(r); else m.set(pid, [r]);
    }
    return m;
  }, [rows, picks, clips]);

  const quick = useMemo(() => reelRows(rows, picks, clips), [rows, picks, clips]);
  /* Whose swing numbers this Save adds: nobody's without data, else the
     athletes ticked under Data. Nobody's -> it saves only videos. */
  const numbersFor = (pid: string) => withData && !videoOnly?.has(pid);
  const anyNumbers = athletes.some(numbersFor);
  const someVideoOnly = withData && athletes.some((pid) => !numbersFor(pid));
  const [chosen, setChosen] = useState<Record<string, number[]>>(() => {
    const out: Record<string, number[]> = {};
    for (const pid of athletes) out[pid] = (quick.get(pid) ?? []).map((r) => r.n);
    return out;
  });
  const [order, setOrder] = useState<ReelOrder>('ev');
  const [playing, setPlaying] = useState<{ pid: string; n: number } | null>(null);
  const [preview, setPreview] = useState<{ title: string; url: string } | null>(null);
  const [building, setBuilding] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // The preview's blob URL, freed on close and if the picker goes away.
  const previewUrl = useRef<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
      previewUrl.current = null;
    };
  }, []);

  const planFor = useCallback((pid: string) => {
    const set = new Set(chosen[pid] ?? []);
    return orderRows((byAthlete.get(pid) ?? []).filter((r) => set.has(r.n)), order);
  }, [chosen, byAthlete, order]);

  const toggle = (pid: string, n: number) => setChosen((c) => {
    const cur = c[pid] ?? [];
    if (cur.includes(n)) return { ...c, [pid]: cur.filter((x) => x !== n) };
    if (cur.length >= MAX_PICKED) return c;
    return { ...c, [pid]: [...cur, n] };
  });

  const showPreview = async (pid: string) => {
    const list = planFor(pid);
    if (!list.length) return;
    setBuilding(pid);
    setErr(null);
    try {
      const built = await buildReel(list, clips, (k) => reelTitle(k, startedAt, true));
      if (!alive.current) return;
      if (built.skipped.length) setErr(`${nameFor(pid)}: ${skippedNote(built.skipped)}.`);
      const url = URL.createObjectURL(built.file);
      previewUrl.current = url;
      setPreview({ title: `${nameFor(pid)} — ${built.title}`, url });
    } catch (e) {
      setErr(`Couldn’t build ${nameFor(pid)}’s video: ${(e as Error).message || e}`);
    } finally {
      setBuilding(null);
    }
  };
  const closePreview = () => {
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = null;
    setPreview(null);
  };

  const plan = useMemo(() => {
    const m = new Map<string, HitTraxReviewRow[]>();
    for (const pid of athletes) {
      const list = planFor(pid);
      if (list.length) m.set(pid, list);
    }
    return m;
  }, [athletes, planFor]);

  const playRows = playing ? orderRows(byAthlete.get(playing.pid) ?? [], order) : [];

  return (
    <div className={styles.overlay}>
      <div className={`${styles.dialog} ${styles.pickerDialog}`} role="dialog" aria-modal="true" aria-label={withData ? 'Select Save' : 'Select Save without Data'}>
        <div className={styles.row} style={{ marginBottom: 6 }}>
          <h2 className={styles.dialogTitle} style={{ margin: 0 }}>{withData ? 'Select Save' : 'Select Save without Data'} — choose each athlete&apos;s swings</h2>
          <span className={styles.spacer} />
          <span className={`${styles.small} ${styles.muted}`}>Order in the video:</span>
          <div className={styles.chips} style={{ margin: 0 }}>
            <button type="button" className={`${styles.chip} ${order === 'ev' ? styles.chipOn : ''}`} onClick={() => setOrder('ev')}>Hardest hit first</button>
            <button type="button" className={`${styles.chip} ${order === 'time' ? styles.chipOn : ''}`} onClick={() => setOrder('time')}>As they happened</button>
          </div>
        </div>
        <p className={`${styles.small} ${styles.muted}`} style={{ margin: '0 0 8px' }}>
          Each athlete starts with their top {REEL_SIZE} exit velo plus any swings starred (★) in the live list. Tick swings to add them (up to {MAX_PICKED}), untick to take them out,
          or press <strong>No video</strong> to skip that athlete. Each swing plays for {CLIP_SECONDS} s (half speed).
          {!withData && <> <strong>Only the videos are saved</strong> — no swing numbers go on anyone&apos;s stats, and an athlete with no video gets nothing. Their numbers can still be added later from this saved session.</>}
          {someVideoOnly && <> Athletes marked <strong className={styles.noDataTag}>no data</strong> get just their video — no swing numbers (they can be added later from the saved session).</>}
        </p>
        {err && <div className={styles.errorBox} style={{ marginTop: 0 }}>{err}</div>}

        <div className={styles.pickerBody}>
          {athletes.map((pid) => {
            const list = orderRows(byAthlete.get(pid) ?? [], order);
            const sel = new Set(chosen[pid] ?? []);
            const full = sel.size >= MAX_PICKED;
            const hasStars = list.some((r) => r.starred);
            return (
              <section key={pid} className={styles.pickBlock}>
                <div className={styles.row} style={{ marginBottom: 8 }}>
                  <strong className={styles.pickName}>{nameFor(pid)}</strong>
                  {withData && !numbersFor(pid) && <span className={`${styles.small} ${styles.noDataTag}`}>no data · video only</span>}
                  <span className={`${styles.small} ${styles.muted}`}>
                    {list.length === 0 ? 'no swings with video'
                      : sel.size === 0 ? 'no video'
                      : `${sel.size} swing${sel.size === 1 ? '' : 's'} · ${sel.size * CLIP_SECONDS} s video`}
                    {withData && !numbersFor(pid) && (list.length === 0 || sel.size === 0) ? ' — not saved now' : ''}
                  </span>
                  <span className={styles.spacer} />
                  {list.length > 0 && (
                    <>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setChosen((c) => ({ ...c, [pid]: (quick.get(pid) ?? []).map((r) => r.n) }))}>
                        Top {REEL_SIZE}{hasStars ? ' + ★' : ''}
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setChosen((c) => ({ ...c, [pid]: [] }))} disabled={sel.size === 0}>
                        No video
                      </button>
                      <button type="button" className="btn btn-outline btn-sm" onClick={() => void showPreview(pid)} disabled={sel.size === 0 || building != null}>
                        {building === pid ? 'Building…' : 'Watch video'}
                      </button>
                    </>
                  )}
                </div>
                {list.length > 0 && (
                  <div className={styles.tableWrap} style={{ maxHeight: 300 }}>
                    <table className={styles.table}>
                      <thead>
                        <tr>
                          <th className={styles.check} aria-label="In the video" />
                          <th>#</th>
                          <th>Time</th>
                          <th className={styles.num}>EV</th>
                          <th className={styles.num}>LA</th>
                          <th className={styles.num}>Dist</th>
                          <th>Result</th>
                          <th>Video</th>
                        </tr>
                      </thead>
                      <tbody>
                        {list.map((r) => {
                          const on = sel.has(r.n);
                          return (
                            <tr key={r.n} className={on ? styles.rowPicked : ''}>
                              <td className={styles.check}>
                                <input
                                  type="checkbox"
                                  checked={on}
                                  disabled={!on && full}
                                  onChange={() => toggle(pid, r.n)}
                                  aria-label={`Put row ${r.n} in ${nameFor(pid)}’s video`}
                                />
                              </td>
                              <td>
                                {r.n}
                                {r.starred && <span className={styles.starMark} title="Starred in the live list"><StarIcon on /></span>}
                              </td>
                              <td>{fmtTime(r.at)}</td>
                              <td className={styles.num}>{r.velo > 0 ? r.velo.toFixed(1) : '—'}</td>
                              <td className={styles.num}>{r.velo > 0 && r.la != null ? Math.round(r.la) : '—'}</td>
                              <td className={styles.num}>{r.velo > 0 && r.dist != null ? Math.round(r.dist) : '—'}</td>
                              <td>
                                {r.tee && <span className={`${styles.tag} ${styles.tagTee}`}>Tee</span>}{' '}
                                {isFoul(r.res) ? <span className={`${styles.tag} ${styles.tagFoul}`}>Foul</span>
                                  : r.velo > 0 ? r.res : <span className={`${styles.tag} ${styles.tagMiss}`}>No contact</span>}
                              </td>
                              <td>
                                <button type="button" className={styles.playBtn} onClick={() => setPlaying({ pid, n: r.n })} aria-label={`Play row ${r.n}'s video`} title="Play this swing">
                                  <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 1l7 4-7 4z" /></svg>
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            );
          })}
        </div>

        <div className={styles.row} style={{ marginTop: 12 }}>
          <span className={styles.small}>
            {plan.size === 0 ? 'No videos will be made.'
              : `${plan.size} video${plan.size === 1 ? '' : 's'}: ${[...plan.entries()].map(([pid, l]) => `${nameFor(pid)} (${l.length})`).join(', ')}`}
          </span>
          <span className={styles.spacer} />
          <button type="button" className="btn btn-outline" onClick={onBack} disabled={busy}>Back</button>
          <button type="button" className="btn btn-primary" onClick={() => onSave(plan)} disabled={busy || (!anyNumbers && plan.size === 0)}>
            {busy ? 'Saving…'
              : !anyNumbers ? (plan.size === 0 ? 'Pick a swing to upload' : `Upload ${plan.size} video${plan.size === 1 ? '' : 's'} (no data)`)
              : plan.size === 0 ? 'Save without videos' : `Save + upload ${plan.size} video${plan.size === 1 ? '' : 's'}`}
          </button>
        </div>
      </div>

      {playing && (
        <SwingClipPlayer
          rows={playRows}
          clips={clips}
          start={playing.n}
          nameFor={() => nameFor(playing.pid)}
          onClose={() => setPlaying(null)}
        />
      )}
      {preview && <ReelPreview title={preview.title} url={preview.url} onClose={closePreview} />}
    </div>
  );
}

/** The built video, played here before anything uploads. */
function ReelPreview({ title, url, onClose }: { title: string; url: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className={styles.overlay} onClick={onClose}>
      <div className={`${styles.dialog} ${styles.clipDialog}`} role="dialog" aria-modal="true" aria-label="Video preview" onClick={(e) => e.stopPropagation()}>
        <div className={styles.row} style={{ marginBottom: 10 }}>
          <h2 className={styles.dialogTitle} style={{ margin: 0 }}>{title}</h2>
          <span className={styles.spacer} />
          <span className={`${styles.small} ${styles.muted}`}>Half speed, every frame</span>
        </div>
        <video className={styles.clipVideo} src={url} autoPlay muted playsInline controls />
        <div className={styles.row} style={{ marginTop: 12 }}>
          <span className={`${styles.small} ${styles.muted}`}>This is exactly what uploads when you save.</span>
          <span className={styles.spacer} />
          <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
