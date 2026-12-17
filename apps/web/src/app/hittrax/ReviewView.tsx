'use client';

/* After Finish: add the HitTrax session CSV, check which athlete each row
   goes to, tick each athlete's Data and/or Video box (click their name to
   choose the swings in their video), and Save — numbers go onto their most
   recent Hitting report as their own session. Also shows a saved capture:
   who got what, every CSV row with the athlete it was saved to, and "Add
   the numbers" for an athlete saved video-only (or not saved). */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import * as api from '@/lib/api';
import type { HitTraxCapture, HitTraxReview, HitTraxSavedAthlete, Player } from '@/lib/api';
import { VIDEO_ATTACHED_EVENT, useUploadQueue, type NewUploadJob } from '@/lib/upload-queue';
import theme from '../dashTheme.module.css';
import { playerName } from './AthletePicker';
import {
  AthleteSwings, SwingClipPlayer, SwingVideosPanel, buildReel, reelTitle, skippedNote, useSwingVideos, type FolderState,
} from './SwingVideos';
import {
  NO_CHOICES, REEL_SIZE, forCsv, hasChoices, planSave, readChoices, saveRequest, setOrder, setSwings, tickAll, tickBox, toggleSwing,
  type AthletePlan, type SaveBox, type SaveChoices,
} from '@/lib/hittrax/save-plan';
import type { ClipHandle } from '@/lib/hittrax/video-folder';
import { ConfirmDialog, StarIcon, fmtTime, fmtWhen } from './ui';
import styles from './hittrax.module.css';

const HOW_LABEL: Record<string, string> = {
  counter: 'Pitch count',
  time: 'Time',
  tee: 'Tee swing',
  selection: 'Who was picked',
};

const fmt1 = (v: number | null) => (v == null ? '—' : v.toFixed(1));
const fmt0 = (v: number | null) => (v == null ? '—' : String(Math.round(v)));
const plural = (k: number, w: string) => `${k} ${w}${k === 1 ? '' : 's'}`;
const NO_CLIPS = new Map<number, ClipHandle>();

/** Why no swing can go in a video right now. */
const videoWhy = (s: FolderState) =>
  s === 'scanning' || s === 'loading' ? 'Still looking for this session’s swing videos.'
  : s === 'allow' ? <>Swing videos are off until you press <strong>Allow</strong> under Swing videos.</>
  : s === 'none' ? <>No video folder is chosen — choose it under <strong>Swing videos</strong>.</>
  : s === 'ready' ? 'No swing videos were found for this session.'
  : s === 'unsupported' ? 'Swing videos need Chrome on the HitTrax PC.'
  : 'Swing videos aren’t available right now.';

export function ReviewView({
  capture, onChange, onClose,
}: {
  capture: HitTraxCapture;
  onChange: (c: HitTraxCapture) => void;
  onClose: () => void;
}) {
  const id = capture.id;
  const [players, setPlayers] = useState<Player[]>([]);
  const [review, setReview] = useState<HitTraxReview | null>(null);
  const [picks, setPicks] = useState<Record<number, string | null>>({});
  const [loadingReview, setLoadingReview] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [over, setOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [giveTo, setGiveTo] = useState('');
  const [confirm, setConfirm] = useState<'save' | 'discard' | null>(null);
  const [working, setWorking] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  /* Saved screen: rows shown (all / one athlete / nobody), and "Add the numbers". */
  const [show, setShow] = useState('all');
  const [confirmAdd, setConfirmAdd] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  /* Each athlete's Data / Video boxes and the swings in their video
     (save-plan.ts). Kept on this computer per capture until it's saved, so
     going back to All captures (or a reload) doesn't quietly undo them.
     `oldKey`: the single "Data" tick from before these boxes.
     Picked swings are CSV row numbers, so they only count for the CSV they
     were picked on (`csvStamp`; a new CSV drops them). */
  const choiceKey = `hittrax-save:${id}`;
  const oldKey = `hittrax-nodata:${id}`;
  const csvStamp = capture.csvAt ?? '';
  const [choices, setChoices] = useState<SaveChoices>(() => {
    try {
      return forCsv(readChoices(JSON.parse(localStorage.getItem(choiceKey) || 'null'), JSON.parse(localStorage.getItem(oldKey) || 'null')), csvStamp);
    } catch {
      return forCsv(NO_CHOICES, csvStamp);
    }
  });
  useEffect(() => { setChoices((c) => forCsv(c, csvStamp)); }, [csvStamp]);

  const saved = capture.status === 'SAVED';
  useEffect(() => {
    try {
      localStorage.removeItem(oldKey);
      if (saved || !hasChoices(choices)) localStorage.removeItem(choiceKey);
      else localStorage.setItem(choiceKey, JSON.stringify(choices));
    } catch { /* storage off: the choices just aren't remembered */ }
  }, [choices, saved, choiceKey, oldKey]);
  const priorSaved = capture.result?.saved ?? [];

  /* HitTrax's own swing clips (read-only from its folder) + each athlete's swing video. */
  const videos = useSwingVideos(review?.rows ?? null, capture.tzOffsetMin, !saved);
  const [playing, setPlaying] = useState<number | null>(null);
  /* The athlete whose swings are open (clicked their name). */
  const [openAthlete, setOpenAthlete] = useState<string | null>(null);
  const [reelNote, setReelNote] = useState<string | null>(null);
  const { enqueue, jobs: uploadJobs, retry: retryUpload } = useUploadQueue();
  /* Reels sent from this page (player → title) and the ones that landed. The
     queue drops a finished job after a moment, so remember the result here. */
  const [reelsSent, setReelsSent] = useState<Record<string, { title: string; reportId: string }>>({});
  const [reelsDone, setReelsDone] = useState<Set<string>>(new Set());
  useEffect(() => {
    const onAttached = (e: Event) => {
      const d = (e as CustomEvent<{ playerId?: string; reportId?: string }>).detail;
      if (d?.playerId && d.reportId) setReelsDone((s) => new Set(s).add(`${d.playerId}|${d.reportId}`));
    };
    window.addEventListener(VIDEO_ATTACHED_EVENT, onAttached);
    return () => window.removeEventListener(VIDEO_ATTACHED_EVENT, onAttached);
  }, []);
  const hasVideo = videos.state === 'ready' && videos.clips.size > 0;

  useEffect(() => {
    if (saved) return;
    api.getPlayers().then(setPlayers).catch(() => undefined);
  }, [saved]);

  const applyReview = useCallback((r: HitTraxReview) => {
    setReview(r);
    setPicks(Object.fromEntries(r.rows.map((row) => [row.n, row.playerId])));
    setSelected(new Set());
  }, []);

  // A CSV added earlier (or a saved capture): show its rows straight away.
  useEffect(() => {
    if (!capture.csvName) return;
    setLoadingReview(true);
    api.getHitTraxReview(id)
      .then(applyReview)
      .catch((e) => setError((e as Error).message || 'Couldn’t load the review.'))
      .finally(() => setLoadingReview(false));
  }, [id, saved, capture.csvName, applyReview]);

  const names = useMemo(() => {
    const m: Record<string, string> = { ...capture.athletes, ...(review?.names ?? {}) };
    for (const p of players) m[p.id] = playerName(p);
    return m;
  }, [players, capture.athletes, review]);

  /* Choices for a row: everyone in this capture. The bulk
     "Give to" list has the whole roster. */
  const rowChoices = useMemo(() => {
    const ids = new Set<string>([
      ...Object.keys(capture.athletes),
      ...Object.keys(review?.names ?? {}),
      ...Object.values(picks).filter(Boolean) as string[],
    ]);
    return [...ids].filter((x) => names[x]).sort((a, b) => names[a].localeCompare(names[b]));
  }, [capture.athletes, review, picks, names]);
  const roster = useMemo(() => [...players].sort((a, b) => playerName(a).localeCompare(playerName(b))), [players]);

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setUploading(true);
    try {
      const r = await api.uploadHitTraxCsv(id, file);
      applyReview(r);
      // A different CSV: the picked swings' row numbers mean other swings now.
      setChoices((c) => ({ ...c, videos: {} }));
      onChange(await api.getHitTraxCapture(id));
    } catch (e) {
      setError((e as Error).message || 'Couldn’t read that CSV.');
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  const resume = async () => {
    setWorking(true);
    setError(null);
    try { onChange(await api.resumeHitTraxCapture(id)); }
    catch (e) { setError((e as Error).message || 'Couldn’t continue the capture.'); }
    finally { setWorking(false); }
  };

  const discard = async () => {
    setWorking(true);
    setError(null);
    try {
      await api.discardHitTraxCapture(id);
      try { localStorage.removeItem(choiceKey); localStorage.removeItem(oldKey); } catch { /* storage off */ }
      onClose();
    } catch (e) {
      setError((e as Error).message || 'Couldn’t discard the capture.');
      setConfirm(null);
    } finally {
      setWorking(false);
    }
  };

  /* Per-athlete totals from the coach's current picks. */
  const totals = useMemo(() => {
    if (!review) return [];
    const m = new Map<string, { rows: number; inPlay: number; noContact: number; tee: number; from: number; to: number; warn: number }>();
    for (const r of review.rows) {
      const pid = picks[r.n];
      if (!pid) continue;
      const t = m.get(pid) ?? { rows: 0, inPlay: 0, noContact: 0, tee: 0, from: r.at, to: r.at, warn: 0 };
      t.rows++;
      if (r.velo > 0) t.inPlay++; else t.noContact++;
      if (r.tee) t.tee++;
      t.from = Math.min(t.from, r.at);
      t.to = Math.max(t.to, r.at);
      if (r.warn) t.warn++;
      m.set(pid, t);
    }
    return [...m.entries()].sort((a, b) => a[1].from - b[1].from);
  }, [review, picks]);
  const unassigned = review ? review.rows.filter((r) => !picks[r.n]).length : 0;

  /* What Save does for each athlete, from their boxes and video swings.
     Athletes saved by an earlier Save that stopped part-way are 'done' --
     save() never saves anyone (or makes their video) twice. */
  const clips = hasVideo ? videos.clips : NO_CLIPS;
  const doneIds = useMemo(() => new Set((capture.result?.saved ?? []).map((s) => s.playerId)), [capture.result]);
  const plan = useMemo(
    () => (review ? planSave(review.rows, picks, clips, choices, doneIds) : []),
    [review, picks, clips, choices, doneIds],
  );
  const planBy = useMemo(() => new Map(plan.map((p) => [p.playerId, p])), [plan]);
  /* An athlete saved by an earlier Save that stopped part-way shows what
     that Save did (its boxes; no swing ticks -- their video was made then),
     not today's defaults. */
  const asSaved = (p: AthletePlan): AthletePlan => {
    if (p.outcome !== 'done') return p;
    const s = priorSaved.find((x) => x.playerId === p.playerId);
    return { ...p, boxes: { data: !!s?.uploadId, video: !!(s?.noData || s?.videoRows) }, video: [] };
  };
  const request = useMemo(() => saveRequest(plan), [plan]);
  /* The athletes whose boxes can still change (header ticks). */
  const open = plan.filter((p) => p.outcome !== 'done').map((p) => p.playerId);
  const allIn = (box: SaveBox) => open.length > 0 && open.every((pid) => planBy.get(pid)?.boxes[box]);

  /* Build the videos for athletes this Save just saved and hand them to the
     background upload queue (it attaches each to the athlete's report). */
  const queueReels = async (athletes: HitTraxSavedAthlete[], reels: Map<string, AthletePlan>) => {
    const out: NewUploadJob[] = [];
    const notes: string[] = [];
    for (const s of athletes) {
      const p = reels.get(s.playerId);
      if (!p?.video.length) continue;
      const who = s.name || names[s.playerId] || 'Athlete';
      try {
        /* "HitTrax Top 5" only when it is just the top 5; starred or picked
           swings make it "HitTrax 6 Swings". */
        const built = await buildReel(p.video, videos.clips, (k) => reelTitle(k, capture.startedAt, !p.isTop));
        /* Which swings the video holds, in order (Data -> Player Data lists
           it beside each one, starting at that swing). */
        const rows = p.video.filter((r) => !built.skipped.includes(r.n)).map((r) => r.n);
        out.push({
          file: built.file, playerId: s.playerId, title: built.title, category: 'HITTING', section: 'swing', reportId: s.reportId,
          hittrax: { captureId: capture.id, rows, starts: built.starts },
        });
        if (built.skipped.length) notes.push(`${who}: ${skippedNote(built.skipped)}`);
      } catch (e) {
        notes.push(`${who}: no video — ${(e as Error).message || e}`);
      }
    }
    if (out.length) {
      setReelsSent((sent) => ({ ...sent, ...Object.fromEntries(out.map((j) => [j.playerId, { title: j.title, reportId: j.reportId }])) }));
      enqueue(out);
    }
    setReelNote(notes.length ? `Video notes — ${notes.join(' · ')}.` : null);
  };

  /* Save the rows, then build + upload each athlete's video. Data: their
     numbers go on their stats. Video: their video goes on their report (for
     a Video-only athlete the server is told which swings are in it and saves
     just that). Neither: nothing now. Every row's athlete is sent either
     way: the server keeps it so the session can be looked at (and the
     numbers added) later. */
  const save = async () => {
    if (!review) return;
    const { athletes, dataPlayers, videoRows } = request;
    if (!athletes.length) {
      setError('Tick Data or Video for at least one athlete (Video needs a swing in their video).');
      setConfirm(null);
      return;
    }
    const reels = new Map(athletes.filter((p) => p.makesVideo).map((p) => [p.playerId, p]));
    setWorking(true);
    setError(null);
    /* Athletes saved before this Save, plus any whose video this Save has
       already queued — never queue an athlete's video twice. */
    const done = new Set(priorSaved.map((s) => s.playerId));
    const queue = async (list: HitTraxSavedAthlete[]) => {
      const fresh = list.filter((s) => !done.has(s.playerId));
      fresh.forEach((s) => done.add(s.playerId));
      if (fresh.length) await queueReels(fresh, reels);
    };
    try {
      const rows = review.rows.map((r) => ({ n: r.n, playerId: picks[r.n] ?? null }));
      const res = await api.saveHitTraxCapture(id, rows, { withData: true, videoRows, dataPlayers });
      await queue(res.saved);
      onChange(await api.getHitTraxCapture(id));
      /* A server from before per-athlete data (mid-update) adds everyone's
         numbers: say so, rather than leave them on their stats unseen. */
      const before = new Set(priorSaved.map((s) => s.playerId));
      const wrong = res.saved.filter((s) => s.uploadId && !dataPlayers.includes(s.playerId) && !before.has(s.playerId));
      if (wrong.length) {
        setError(`${wrong.map((s) => s.name || names[s.playerId] || 'Athlete').join(', ')}: swing numbers were added even though Data wasn’t ticked (the server was being updated). Delete them in Data → Player Data if they shouldn’t count.`);
      }
    } catch (e) {
      setError((e as Error).message || 'Saving failed.');
      // The server keeps whatever was saved; refresh to show it (and make those athletes' videos).
      api.getHitTraxCapture(id)
        .then(async (c) => {
          await queue(c.result?.saved ?? []);
          onChange(c);
        })
        .catch(() => undefined);
    } finally {
      setWorking(false);
      setConfirm(null);
    }
  };

  /* Saved screen: put an athlete's swing numbers on their stats after all. */
  const addNumbers = async (pid: string) => {
    setAdding(pid);
    setError(null);
    try {
      onChange(await api.addHitTraxNumbers(id, pid));
    } catch (e) {
      setError((e as Error).message || 'Couldn’t add the numbers.');
      api.getHitTraxCapture(id).then(onChange).catch(() => undefined);
    } finally {
      setAdding(null);
      setConfirmAdd(null);
    }
  };

  const toggle = (n: number) => setSelected((s) => {
    const next = new Set(s);
    if (next.has(n)) next.delete(n); else next.add(n);
    return next;
  });
  const allSelected = !!review && review.rows.length > 0 && review.rows.every((r) => selected.has(r.n));
  const give = () => {
    const pid = giveTo === '__nobody' ? null : giveTo;
    setPicks((p) => {
      const next = { ...p };
      for (const n of selected) next[n] = pid;
      return next;
    });
    setSelected(new Set());
    setGiveTo('');
  };

  /* ── Saved ── */
  const reelJobs = uploadJobs.filter((j) => j.title.startsWith('HitTrax ') && priorSaved.some((s) => s.reportId === j.reportId));
  if (saved) {
    const exact = review?.assignment === 'saved';
    const entryOf = (pid: string) => priorSaved.find((s) => s.playerId === pid);
    const rowsOf = (pid: string) => totals.find(([p]) => p === pid)?.[1];
    /* Everyone with rows in the session (+ anyone saved without, which
       shouldn't happen). An older capture, matched again: just who was saved. */
    const people = exact
      ? [...totals.map(([pid]) => pid), ...priorSaved.map((s) => s.playerId).filter((pid) => !rowsOf(pid))]
      : priorSaved.map((s) => s.playerId);
    const withNumbers = people.filter((pid) => entryOf(pid)?.uploadId);
    const without = people.filter((pid) => !entryOf(pid)?.uploadId);
    /* An older capture, matched again: say so when it doesn't add up to what was saved. */
    const differs = !!review && !exact && (
      priorSaved.some((s) => !s.noData && (rowsOf(s.playerId)?.rows ?? 0) !== s.rows)
      || totals.some(([pid]) => !entryOf(pid))
    );
    const shown = !review ? [] : review.rows.filter((r) => {
      const pid = picks[r.n] ?? null;
      return show === 'all' || (show === '__nobody' ? !pid : pid === show);
    });
    const nm = (pid: string) => names[pid] || entryOf(pid)?.name || 'Athlete';
    return (
      <div className={theme.stack}>
        <div className={`${theme.bubble} ${styles.pad}`}>
          <h2 className={styles.sectionTitle}>Saved {capture.savedAt ? fmtWhen(capture.savedAt) : ''}</h2>
          <p className={`${styles.small} ${styles.muted}`} style={{ marginTop: 0 }}>
            Captured {fmtWhen(capture.startedAt)}.{' '}
            {withNumbers.length > 0 && <>Swing numbers are on each athlete&apos;s Hitting report as their own session — pick it under <strong>Session</strong> in the report&apos;s date menu. </>}
            {without.length > 0 && (withNumbers.length > 0
              ? <>Athletes marked <strong>video only</strong> or <strong>not saved</strong> have no numbers from this session on their stats — press <strong>Add the numbers</strong> if they should.</>
              : <>Saved without data: no swing numbers were added to anyone&apos;s stats{priorSaved.length > 0 ? ' — each athlete’s video is on their most recent Hitting report' : ''}. Press <strong>Add the numbers</strong> if an athlete&apos;s should count.</>)}
          </p>
          <div className={styles.savedList}>
            {people.map((pid) => {
              const s = entryOf(pid);
              const t = rowsOf(pid);
              const job = s ? reelJobs.find((j) => j.playerId === pid && j.reportId === s.reportId) : undefined;
              const sent = reelsSent[pid];
              const canAdd = exact && !s?.uploadId && !!t?.rows;
              return (
                <div key={pid} className={styles.savedLine}>
                  <span>
                    <Link href={`/athletes/${pid}?tab=hitting`}>{nm(pid)}</Link>
                    <span className={styles.muted}>
                      {' '}· {s?.uploadId
                        ? <>{plural(s.rows, 'swing')} on their stats{s.addedAt ? ` (added ${fmtWhen(s.addedAt)})` : ''}{s.videoRows ? ` · video of ${plural(s.videoRows, 'swing')}` : ''}</>
                        : s?.noData
                          ? <><strong className={styles.noDataTag}>video only</strong> — {plural(s.rows, 'swing')} in the video{t ? `, ${plural(t.rows, 'swing')} in the session` : ''}, no numbers on their stats</>
                          : <><strong className={styles.noDataTag}>not saved</strong> — {t ? plural(t.rows, 'swing') : 'no swings'}, no video and no numbers</>}
                      {s?.reportCreated ? ' · new “HitTrax Session” report (they had no Hitting report)' : ''}
                    </span>
                    {!job && sent && reelsDone.has(`${pid}|${sent.reportId}`) && (
                      <span className={styles.reelState}> · {sent.title.replace(/ — .*$/, '')} video uploaded</span>
                    )}
                    {job && (
                      <span className={`${styles.reelState} ${job.status === 'error' ? styles.reelFailed : ''}`}>
                        {' '}· {job.title.replace(/ — .*$/, '')} video{' '}
                        {job.status === 'done' ? 'uploaded'
                          : job.status === 'error' ? 'upload failed'
                          : job.status === 'attaching' ? 'finishing…'
                          : job.status === 'uploading' ? `uploading ${job.progress}%`
                          : 'waiting to upload'}
                        {job.status === 'error' && (
                          <>{' '}<button type="button" className={styles.linkBtn} onClick={() => retryUpload(job.id)}>Retry</button></>
                        )}
                      </span>
                    )}
                  </span>
                  {canAdd && (
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      disabled={!!adding}
                      onClick={() => setConfirmAdd(pid)}
                    >
                      {adding === pid ? 'Adding…' : `Add the numbers (${t!.rows})`}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          {reelJobs.some((j) => j.status === 'queued' || j.status === 'uploading' || j.status === 'attaching') && (
            <div className={styles.problem}>Keep this tab open until the videos finish uploading.</div>
          )}
          {reelNote && <div className={styles.problem}>{reelNote}</div>}
          {error && <div className={styles.errorBox}>{error}</div>}
          <div className={styles.row} style={{ marginTop: 16 }}>
            <button type="button" className="btn btn-outline" onClick={onClose}>All captures</button>
          </div>
        </div>

        {/* The session's CSV rows, read-only, with the athlete each was saved to. */}
        {loadingReview && !review && (
          <p className={theme.inner} style={{ color: 'var(--text-muted)', textAlign: 'center', padding: 36, margin: 0 }}>Loading the session…</p>
        )}
        {review && (
          <div className={`${theme.bubble} ${styles.pad}`}>
            <div className={styles.row} style={{ marginBottom: 10 }}>
              <h2 className={styles.sectionTitle} style={{ margin: 0 }}>Session data</h2>
              <span className={styles.spacer} />
              <select
                className={`${theme.field} ${styles.athleteSelect}`}
                value={show}
                onChange={(e) => setShow(e.target.value)}
                aria-label="Show rows for"
              >
                <option value="all">All athletes ({review.rows.length})</option>
                {people.filter((pid) => rowsOf(pid)).map((pid) => <option key={pid} value={pid}>{nm(pid)} ({rowsOf(pid)!.rows})</option>)}
                {unassigned > 0 && <option value="__nobody">No athlete ({unassigned})</option>}
              </select>
            </div>
            <p className={`${styles.small} ${styles.muted}`} style={{ marginTop: 0 }}>
              {capture.csvName || 'Session CSV'} · {plural(review.rows.length, 'row')}
              {review.rows.length > 0 && ` (${fmtTime(Math.min(...review.rows.map((r) => r.at)))} – ${fmtTime(Math.max(...review.rows.map((r) => r.at)))})`}.
            </p>
            {differs && (
              <div className={styles.problem} style={{ marginTop: 0, marginBottom: 12 }}>
                This session was saved before the app kept each row&apos;s athlete, so the Athlete column is matched again from the capture —
                a few rows may show a different athlete than they were saved to.
              </div>
            )}
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Time</th>
                    <th>P</th>
                    <th className={styles.num}>EV</th>
                    <th className={styles.num}>LA</th>
                    <th className={styles.num}>Dist</th>
                    <th>Result</th>
                    <th>Athlete</th>
                    <th>Numbers</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => {
                    const pid = picks[r.n] ?? null;
                    const on = !!pid && !!entryOf(pid)?.uploadId;
                    return (
                      <tr key={r.n}>
                        <td>
                          {r.n}
                          {r.starred && <span className={styles.starMark} title="Starred in the live list"><StarIcon on /></span>}
                        </td>
                        <td>{fmtTime(r.at)}</td>
                        <td>{r.tee ? 'Tee' : r.p ?? '—'}</td>
                        <td className={styles.num}>{r.velo > 0 ? fmt1(r.velo) : '—'}</td>
                        <td className={styles.num}>{r.velo > 0 ? fmt0(r.la) : '—'}</td>
                        <td className={styles.num}>{r.velo > 0 ? fmt0(r.dist) : '—'}</td>
                        <td>{r.res || (r.velo > 0 ? '' : 'No contact')}</td>
                        <td>{pid ? nm(pid) : <span className={styles.muted}>Nobody</span>}</td>
                        <td className={on ? '' : styles.muted}>{on ? 'On stats' : pid ? 'Not added' : '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {confirmAdd && (() => {
          const s = entryOf(confirmAdd);
          const k = rowsOf(confirmAdd)?.rows ?? 0;
          return (
            <ConfirmDialog
              title={`Add ${nm(confirmAdd)}’s swing numbers?`}
              text={(
                <>
                  Their {plural(k, 'swing')} from this session go onto their stats —{' '}
                  {s ? 'on the Hitting report their video from this session is on' : 'on their most recent Hitting report'}, as their own session.
                  <br /><br />
                  To take them off again later, delete them in <strong>Data → Player Data</strong>.
                </>
              )}
              confirm="Add the numbers"
              busy={!!adding}
              onConfirm={() => void addNumbers(confirmAdd)}
              onCancel={() => setConfirmAdd(null)}
            />
          );
        })()}
      </div>
    );
  }

  const live = capture.pitches.filter((p) => !p.removed);
  const liveBy = new Map<string, number>();
  for (const p of live) if (p.playerId) liveBy.set(p.playerId, (liveBy.get(p.playerId) ?? 0) + 1);

  return (
    <div className={theme.stack}>
      {/* CSV step */}
      <div className={`${theme.bubble} ${styles.pad}`}>
        <div className={styles.row} style={{ alignItems: 'flex-start' }}>
          <div style={{ flex: 1, minWidth: 260 }}>
            <h2 className={styles.sectionTitle}>{review ? 'Session CSV' : 'Add the session CSV'}</h2>
            <p className={`${styles.small} ${styles.muted}`} style={{ marginTop: 0 }}>
              Captured {fmtWhen(capture.startedAt)}
              {capture.endedAt ? ` – ${fmtTime(new Date(capture.endedAt).getTime())}` : ''} · {live.length} pitch{live.length === 1 ? '' : 'es'}
              {liveBy.size > 0 && ` · ${[...liveBy.entries()].map(([pid, n]) => `${names[pid] || 'Athlete'} ${n}`).join(', ')}`}
            </p>
            {!review && (
              <ol className={styles.steps}>
                <li>On HitTrax, open <strong>Reports → Session Review</strong>.</li>
                <li>Pick today&apos;s session and export it with <strong>CSV File</strong>.</li>
                <li>Drop that file below (or click to choose it).</li>
              </ol>
            )}
          </div>
          <div className={styles.row}>
            <button type="button" className="btn btn-outline" onClick={resume} disabled={working || uploading || capture.status !== 'WAITING_CSV'}>
              Keep reading
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setConfirm('discard')} disabled={working || uploading}>
              Discard
            </button>
          </div>
        </div>

        <div
          className={`${styles.drop} ${over ? styles.dropOver : ''}`}
          style={{ marginTop: 14, padding: review ? '14px 16px' : undefined }}
          onClick={() => fileInput.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); void upload(e.dataTransfer.files?.[0]); }}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') fileInput.current?.click(); }}
        >
          <span className={styles.dropTitle}>
            {uploading ? 'Reading the CSV…' : review ? `${capture.csvName || 'CSV'} — drop a different file to replace it` : 'Drop the HitTrax CSV here'}
          </span>
          {!review && !uploading && <span className={`${styles.small} ${styles.muted}`}>or click to choose it · up to 5 MB</span>}
          <input
            ref={fileInput}
            type="file"
            accept=".csv,text/csv"
            style={{ display: 'none' }}
            onChange={(e) => void upload(e.target.files?.[0])}
          />
        </div>

        {capture.result?.error && !error && (
          <div className={styles.errorBox}>
            The last Save stopped: {capture.result.error}
            {priorSaved.length > 0 && ` Already saved: ${priorSaved.map((s) => s.name).join(', ')} — press Save to finish the rest.`}
          </div>
        )}
        {capture.status === 'SAVING' && <div className={styles.problem}>A Save is running. Refresh in a moment to see the result.</div>}
        {error && <div className={styles.errorBox}>{error}</div>}
        {reelNote && <div className={styles.problem}>{reelNote}</div>}
      </div>

      {loadingReview && <p className={theme.inner} style={{ color: 'var(--text-muted)', textAlign: 'center', padding: 36, margin: 0 }}>Matching the CSV…</p>}

      {review && (
        <>
          {/* Who gets what */}
          <div className={`${theme.bubble} ${styles.pad}`}>
            <div className={styles.row} style={{ marginBottom: 10 }}>
              <h2 className={styles.sectionTitle} style={{ margin: 0 }}>Check the match</h2>
              <span className={styles.spacer} />
              <button
                type="button"
                className="btn btn-primary"
                disabled={working || request.athletes.length === 0 || capture.status === 'SAVING'}
                title={request.athletes.length === 0 && totals.length > 0 ? 'Tick Data or Video for an athlete (Video needs a swing in their video)' : undefined}
                onClick={() => setConfirm('save')}
              >
                {request.athletes.length ? `Save to ${plural(request.athletes.length, 'athlete')}` : 'Save'}
              </button>
            </div>
            <p className={`${styles.small} ${styles.muted}`} style={{ marginTop: 0 }}>
              {review.rows.length} CSV row{review.rows.length === 1 ? '' : 's'} from this capture
              {review.rows.length > 0 && ` (${fmtTime(Math.min(...review.rows.map((r) => r.at)))} – ${fmtTime(Math.max(...review.rows.map((r) => r.at)))})`}.
              {review.offsetMs != null && Math.abs(review.offsetMs) >= 1000 && ` HitTrax's clock is ${(review.offsetMs / 1000).toFixed(1)} s off this page's — allowed for.`}
            </p>
            {review.warnings.length > 0 && (
              <div className={styles.problem} style={{ marginTop: 0, marginBottom: 12 }}>
                {review.warnings.map((w, i) => <div key={i}>{w}</div>)}
              </div>
            )}
            {totals.length === 0 ? (
              <p className={styles.muted} style={{ margin: 0 }}>No rows are given to an athlete yet.</p>
            ) : (
              <div className={styles.tableWrap} style={{ maxHeight: 'none' }}>
                <table className={`${styles.table} ${styles.summaryTable}`}>
                  <thead>
                    <tr>
                      <th className={styles.saveCol} title="Their swing numbers go on their stats.">
                        <label className={styles.dataHead}>
                          <input
                            type="checkbox"
                            checked={allIn('data')}
                            disabled={open.length === 0}
                            onChange={() => setChoices((c) => tickAll(c, open, 'data'))}
                            aria-label="Save every athlete's data"
                          />
                          Data
                        </label>
                      </th>
                      <th className={styles.saveCol} title="Their swing video goes on their Hitting report.">
                        <label className={styles.dataHead}>
                          <input
                            type="checkbox"
                            checked={allIn('video')}
                            disabled={open.length === 0}
                            onChange={() => setChoices((c) => tickAll(c, open, 'video'))}
                            aria-label="Save every athlete's video"
                          />
                          Video
                        </label>
                      </th>
                      <th>Athlete</th>
                      <th className={styles.num}>Swings</th>
                      <th className={styles.num}>In play</th>
                      <th className={styles.num}>No contact</th>
                      <th className={styles.num}>Tee</th>
                      <th>Time</th>
                      <th className={styles.num}>To check</th>
                      {hasVideo && <th>Video</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {totals.map(([pid, t]) => {
                      const planned = planBy.get(pid);
                      if (!planned) return null;
                      const p = asSaved(planned);
                      const nm = names[pid] || 'Athlete';
                      const done = p.outcome === 'done';
                      const k = p.video.length;
                      const why = hasVideo ? 'no video picked' : 'no swing videos';
                      return (
                        <tr key={pid} className={p.outcome === 'none' || p.outcome === 'noVideo' ? styles.rowNoData : ''}>
                          <td className={styles.saveCol}>
                            <input
                              type="checkbox"
                              checked={p.boxes.data}
                              disabled={done}
                              onChange={() => setChoices((c) => tickBox(c, pid, 'data'))}
                              aria-label={`Save ${nm}'s data`}
                            />
                          </td>
                          <td className={styles.saveCol}>
                            <input
                              type="checkbox"
                              checked={p.boxes.video}
                              disabled={done}
                              onChange={() => setChoices((c) => tickBox(c, pid, 'video'))}
                              aria-label={`Save ${nm}'s video`}
                            />
                          </td>
                          <td>
                            <button type="button" className={styles.nameBtn} onClick={() => setOpenAthlete(pid)} title="See all their swings and choose the ones in their video">
                              {nm}
                            </button>
                            {done ? <span className={styles.muted}> · saved</span>
                              : p.outcome === 'data' ? <span className={styles.noDataTag}> · data only{p.boxes.video ? ` — ${why}` : ''}</span>
                              : p.outcome === 'video' ? <span className={styles.noDataTag}> · video only</span>
                              : p.outcome === 'noVideo' ? <span className={styles.noDataTag}> · {why} — not saved</span>
                              : p.outcome === 'none' ? <span className={styles.noDataTag}> · not saved</span>
                              : null}
                          </td>
                          <td className={styles.num}>{t.rows}</td>
                          <td className={styles.num}>{t.inPlay}</td>
                          <td className={styles.num}>{t.noContact}</td>
                          <td className={styles.num}>{t.tee}</td>
                          <td>{fmtTime(t.from)} – {fmtTime(t.to)}</td>
                          <td className={styles.num}>{t.warn || ''}</td>
                          {hasVideo && (
                            <td>
                              <button type="button" className={styles.cellBtn} onClick={() => setOpenAthlete(pid)} title="Choose the swings in their video">
                                {done ? 'Saved'
                                  : !p.boxes.video ? 'Off'
                                  : !k ? (p.rows.some((r) => clips.has(r.n)) ? 'No video' : 'No clips')
                                  : p.isTop ? `Top ${k}`
                                  : p.isDefault ? `Top ${k - p.stars} + ${p.stars} ★`
                                  : `${plural(k, 'swing')} (picked)`}
                              </button>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {totals.length > 0 && (
              <div className={`${styles.small} ${styles.muted}`} style={{ marginTop: 10 }}>
                <strong>Data</strong>: their swing numbers go on their stats.{' '}
                <strong>Video</strong>: their swing video goes on their Hitting report.{' '}
                Tick both, either one (Video only for weighted balls or drills), or neither: not saved now — numbers left off can be added later from the saved session.{' '}
                Click an athlete&apos;s name to see all their swings{hasVideo ? <> and choose the ones in their video (it starts with their top {REEL_SIZE} exit velo plus any starred ★)</> : ''}.
              </div>
            )}
            {unassigned > 0 && (
              <div className={`${styles.small} ${styles.muted}`} style={{ marginTop: 10 }}>
                {unassigned} row{unassigned === 1 ? ' has' : 's have'} no athlete and won&apos;t be saved — give {unassigned === 1 ? 'it' : 'them'} one below if they should be.
              </div>
            )}
          </div>

          <SwingVideosPanel videos={videos} rowCount={review.rows.length} />

          {/* Every row */}
          <div className={`${theme.bubble} ${styles.pad}`}>
            <h2 className={styles.sectionTitle}>Rows</h2>
            {selected.size > 0 && (
              <div className={styles.bulk}>
                <strong>{selected.size} selected</strong>
                <select className={`${theme.field} ${styles.bulkSelect}`} value={giveTo} onChange={(e) => setGiveTo(e.target.value)}>
                  <option value="">Give to…</option>
                  {roster.map((p) => <option key={p.id} value={p.id}>{playerName(p)}</option>)}
                  <option value="__nobody">Nobody (don&apos;t save)</option>
                </select>
                <button type="button" className="btn btn-outline btn-sm" disabled={!giveTo} onClick={give}>Give</button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSelected(new Set())}>Clear</button>
              </div>
            )}
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th className={styles.check}>
                      <input
                        type="checkbox"
                        checked={allSelected}
                        onChange={() => setSelected(allSelected ? new Set() : new Set(review.rows.map((r) => r.n)))}
                        aria-label="Select all rows"
                      />
                    </th>
                    <th>#</th>
                    <th>Time</th>
                    <th>P</th>
                    <th className={styles.num}>EV</th>
                    <th className={styles.num}>LA</th>
                    <th className={styles.num}>Dist</th>
                    <th>Result</th>
                    {hasVideo && <th>Video</th>}
                    <th>Athlete</th>
                    <th>Matched by</th>
                  </tr>
                </thead>
                <tbody>
                  {review.rows.map((r) => {
                    const pid = picks[r.n] ?? null;
                    const changed = pid !== r.playerId;
                    return (
                      <tr key={r.n} className={r.warn ? styles.rowWarn : ''}>
                        <td className={styles.check}>
                          <input type="checkbox" checked={selected.has(r.n)} onChange={() => toggle(r.n)} aria-label={`Select row ${r.n}`} />
                        </td>
                        <td>
                          {r.n}
                          {r.starred && <span className={styles.starMark} title="Starred in the live list: goes in the athlete's video"><StarIcon on /></span>}
                        </td>
                        <td>{fmtTime(r.at)}</td>
                        <td>{r.tee ? 'Tee' : r.p ?? '—'}</td>
                        <td className={styles.num}>{r.velo > 0 ? fmt1(r.velo) : '—'}</td>
                        <td className={styles.num}>{r.velo > 0 ? fmt0(r.la) : '—'}</td>
                        <td className={styles.num}>{r.velo > 0 ? fmt0(r.dist) : '—'}</td>
                        <td>{r.res || (r.velo > 0 ? '' : 'No contact')}</td>
                        {hasVideo && (
                          <td>
                            {videos.clips.has(r.n) && (
                              <button type="button" className={styles.playBtn} onClick={() => setPlaying(r.n)} aria-label={`Play row ${r.n}'s video`} title="Play this swing">
                                <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 1l7 4-7 4z" /></svg>
                              </button>
                            )}
                          </td>
                        )}
                        <td>
                          <select
                            className={`${theme.field} ${styles.athleteSelect}`}
                            value={pid ?? ''}
                            onChange={(e) => setPicks((p) => ({ ...p, [r.n]: e.target.value || null }))}
                            aria-label={`Athlete for row ${r.n}`}
                          >
                            <option value="">Nobody</option>
                            {rowChoices.map((x) => <option key={x} value={x}>{names[x]}</option>)}
                          </select>
                          {changed && <span className={styles.changed}>changed</span>}
                        </td>
                        <td>
                          {HOW_LABEL[r.how] || r.how}
                          {r.warn && <div className={styles.warnText}>{r.warn}</div>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {playing != null && review && (
        <SwingClipPlayer
          rows={review.rows.filter((r) => videos.clips.has(r.n))}
          clips={videos.clips}
          start={playing}
          nameFor={(n) => { const pid = picks[n]; return pid ? names[pid] || 'Athlete' : 'Nobody'; }}
          onClose={() => setPlaying(null)}
        />
      )}

      {confirm === 'save' && review && (() => {
        const nm = (p: AthletePlan) => names[p.playerId] || 'Athlete';
        const vid = (p: AthletePlan) => `video of ${plural(p.video.length, 'swing')}`;
        const why = hasVideo ? 'no video picked' : 'no swing videos';
        const list = (ps: AthletePlan[], what: (p: AthletePlan) => string) => ps.map((p) => `${nm(p)} (${what(p)})`).join(', ');
        const both = plan.filter((p) => p.outcome === 'both');
        const dataOnly = plan.filter((p) => p.outcome === 'data');
        const videoOnly = plan.filter((p) => p.outcome === 'video');
        const notSaved = plan.filter((p) => p.outcome === 'none' || p.outcome === 'noVideo');
        const reels = request.athletes.filter((p) => p.makesVideo).length;
        const wantVideo = plan.some((p) => p.outcome !== 'done' && p.boxes.video);
        const skipped = unassigned > 0 ? ` ${plural(unassigned, 'row')} with no athlete won’t be saved.` : '';
        return (
          <ConfirmDialog
            title={`Save to ${plural(request.athletes.length, 'athlete')}?`}
            text={(
              <>
                {both.length > 0 && <><strong>Data + Video:</strong> {list(both, (p) => `${plural(p.rows.length, 'swing')} · ${vid(p)}`)}.<br /></>}
                {dataOnly.length > 0 && <><strong>Data only:</strong> {list(dataOnly, (p) => `${plural(p.rows.length, 'swing')}${p.boxes.video ? `, ${why}` : ''}`)}.<br /></>}
                {videoOnly.length > 0 && <><strong className={styles.noDataTag}>Video only:</strong> {list(videoOnly, vid)}.<br /></>}
                {notSaved.length > 0 && <><strong>Not saved:</strong> {list(notSaved, (p) => (p.outcome === 'noVideo' ? `Video only, ${why}` : 'no box ticked'))}.<br /></>}
                <br />
                Each athlete&apos;s numbers and video go onto their most recent Hitting report (the numbers as their own session).
                Numbers left off stay in the saved session, so they can be added later.{skipped}
                {reels > 0 && ' The videos upload in the background — keep this tab open until they finish.'}
                {!hasVideo && wantVideo && <><br /><br />{videoWhy(videos.state)} This Save makes no videos.</>}
              </>
            )}
            confirm="Save"
            busy={working}
            onConfirm={() => void save()}
            onCancel={() => setConfirm(null)}
          />
        );
      })()}
      {openAthlete && review && planBy.get(openAthlete) && (
        <AthleteSwings
          name={names[openAthlete] || 'Athlete'}
          plan={asSaved(planBy.get(openAthlete)!)}
          clips={clips}
          videoNote={hasVideo ? null : videoWhy(videos.state)}
          startedAt={capture.startedAt}
          locked={doneIds.has(openAthlete)}
          onTick={(box) => setChoices((c) => tickBox(c, openAthlete, box))}
          onToggle={(n) => setChoices((c) => toggleSwing(c, openAthlete, n, planBy.get(openAthlete)!.video.map((r) => r.n)))}
          onSet={(ns) => setChoices((c) => setSwings(c, openAthlete, ns))}
          onOrder={(o) => setChoices((c) => setOrder(c, openAthlete, o))}
          onClose={() => setOpenAthlete(null)}
        />
      )}
      {confirm === 'discard' && (
        <ConfirmDialog
          title="Discard this capture?"
          text="The pitches noted in this capture are thrown away. Nothing has been saved to any athlete."
          confirm="Discard"
          danger
          busy={working}
          onConfirm={() => void discard()}
          onCancel={() => setConfirm(null)}
        />
      )}
    </div>
  );
}
