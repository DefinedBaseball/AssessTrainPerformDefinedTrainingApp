'use client';

/* After Finish: add the HitTrax session CSV, check which athlete each row
   goes to, and Save — each athlete's rows go onto their most recent Hitting
   report as their own session. Also shows a saved capture: who got what,
   every CSV row with the athlete it was saved to, and "Add the numbers" for
   an athlete saved video-only (or left out for having no video). */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import * as api from '@/lib/api';
import type { HitTraxCapture, HitTraxReview, HitTraxReviewRow, HitTraxSavedAthlete, Player } from '@/lib/api';
import { VIDEO_ATTACHED_EVENT, useUploadQueue, type NewUploadJob } from '@/lib/upload-queue';
import theme from '../dashTheme.module.css';
import { playerName } from './AthletePicker';
import {
  SaveChoiceDialog, SwingClipPlayer, SwingPicker, SwingVideosPanel, buildReel, reelRows, reelTitle, skippedNote, starredAdded, useSwingVideos,
} from './SwingVideos';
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
  /* Athletes unticked under "Data": with a data save their swing numbers
     stay off their stats (video only) -- added later from the saved session.
     Kept on this computer per capture until it's saved, so going back to
     All captures (or a reload) doesn't quietly tick everyone again. */
  const tickKey = `hittrax-nodata:${id}`;
  const [noData, setNoData] = useState<Set<string>>(() => {
    try {
      const v: unknown = JSON.parse(localStorage.getItem(tickKey) || '[]');
      return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    } catch {
      return new Set();
    }
  });

  const saved = capture.status === 'SAVED';
  useEffect(() => {
    try {
      if (saved || !noData.size) localStorage.removeItem(tickKey);
      else localStorage.setItem(tickKey, JSON.stringify([...noData]));
    } catch { /* storage off: the ticks just aren't remembered */ }
  }, [noData, saved, tickKey]);
  const priorSaved = capture.result?.saved ?? [];

  /* HitTrax's own swing clips (read-only from its folder) + each athlete's swing video. */
  const videos = useSwingVideos(review?.rows ?? null, capture.tzOffsetMin, !saved);
  const [playing, setPlaying] = useState<number | null>(null);
  /* The Select Save picker: open with data, open video-only ("without Data"), or closed. */
  const [picking, setPicking] = useState<'data' | 'videoOnly' | null>(null);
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
      applyReview(await api.uploadHitTraxCsv(id, file));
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
      try { localStorage.removeItem(tickKey); } catch { /* storage off */ }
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
  const dataIds = totals.map(([pid]) => pid).filter((pid) => !noData.has(pid));
  const allData = dataIds.length === totals.length;
  const tickData = (pid: string) => setNoData((s) => {
    const next = new Set(s);
    if (next.has(pid)) next.delete(pid); else next.add(pid);
    return next;
  });

  /* Quick Save: each athlete's top 5 exit velo with the current picks, plus
     any swing starred in the live list. Athletes saved by an earlier Save
     that stopped part-way are left out — their video was made then, and
     save() never makes one twice. `quickTop` = the top 5 alone (titles). */
  const savedBefore = capture.result?.saved;
  const [quickPlan, quickTop] = useMemo(() => {
    const plans = [true, false].map((withStars) => {
      const m = review && hasVideo ? reelRows(review.rows, picks, videos.clips, withStars) : new Map<string, HitTraxReviewRow[]>();
      for (const s of savedBefore ?? []) m.delete(s.playerId);
      return m;
    });
    return [plans[0], plans[1]] as const;
  }, [review, hasVideo, picks, videos.clips, savedBefore]);

  /* Build the reels for athletes this Save just saved and hand them to the
     background upload queue (it attaches each to the athlete's report). */
  const queueReels = async (athletes: HitTraxSavedAthlete[], plan: Map<string, HitTraxReviewRow[]>, picked: boolean) => {
    const out: NewUploadJob[] = [];
    const notes: string[] = [];
    for (const s of athletes) {
      const list = plan.get(s.playerId);
      if (!list?.length) continue;
      const who = s.name || names[s.playerId] || 'Athlete';
      /* "HitTrax Top 5" only when it is just the top 5; starred swings on
         top make it "HitTrax 6 Swings". */
      const top = quickTop.get(s.playerId) ?? [];
      const asPicked = picked || list.some((r) => !top.includes(r));
      try {
        const built = await buildReel(list, videos.clips, (k) => reelTitle(k, capture.startedAt, asPicked));
        /* Which swings the video holds, in order (Data -> Player Data lists
           it beside each one, starting at that swing). */
        const rows = list.filter((r) => !built.skipped.includes(r.n)).map((r) => r.n);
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

  /* Save the rows, then build + upload each athlete's video from `plan`
     (Quick Save = top 5, Select Save = the coach's picks, empty = no videos).
     `withData` false ("without Data", e.g. weighted balls): only the videos
     are saved -- the server is told which swings are in them, and an
     athlete with no video gets nothing. With data, only athletes ticked
     under Data get their numbers -- the rest are saved that same video-only
     way. Every row's athlete is sent either way: the server keeps it so the
     session can be looked at (and the numbers added) later. */
  const save = async (plan: Map<string, HitTraxReviewRow[]>, picked = false, withData = true) => {
    if (!review) return;
    const inVideo = new Map<number, string>();
    for (const [pid, list] of plan) for (const r of list) inVideo.set(r.n, pid);
    if (!withData && !inVideo.size) {
      setError('Pick at least one swing for a video — saving without data saves only videos.');
      return;
    }
    if (withData && !dataIds.length && !inVideo.size) {
      setError('Tick at least one athlete under Data, or pick a swing for a video.');
      return;
    }
    setWorking(true);
    setError(null);
    /* Athletes saved before this Save, plus any whose video this Save has
       already queued — never queue an athlete's video twice. */
    const done = new Set(priorSaved.map((s) => s.playerId));
    const queue = async (athletes: HitTraxSavedAthlete[]) => {
      const fresh = athletes.filter((s) => !done.has(s.playerId));
      fresh.forEach((s) => done.add(s.playerId));
      if (fresh.length) await queueReels(fresh, plan, picked);
    };
    try {
      const rows = review.rows.map((r) => ({ n: r.n, playerId: picks[r.n] ?? null }));
      const res = await api.saveHitTraxCapture(id, rows, {
        withData, videoRows: [...inVideo.keys()], ...(withData ? { dataPlayers: dataIds } : {}),
      });
      await queue(res.saved);
      onChange(await api.getHitTraxCapture(id));
      /* A server from before Data ticks (mid-update) ignores them: say so,
         rather than leave unticked athletes' numbers on their stats unseen. */
      const before = new Set(priorSaved.map((s) => s.playerId));
      const wrong = withData ? res.saved.filter((s) => s.uploadId && noData.has(s.playerId) && !before.has(s.playerId)) : [];
      if (wrong.length) {
        setError(`${wrong.map((s) => s.name || names[s.playerId] || 'Athlete').join(', ')}: swing numbers were added even though Data was unticked (the server was being updated). Delete them in Data → Player Data if they shouldn’t count.`);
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
      setPicking(null);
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
    const plural = (k: number, w: string) => `${k} ${w}${k === 1 ? '' : 's'}`;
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
                disabled={working || totals.length === 0 || capture.status === 'SAVING' || (!hasVideo && dataIds.length === 0)}
                title={!hasVideo && totals.length > 0 && dataIds.length === 0 ? 'Tick an athlete under Data — with no swing videos, only numbers can be saved' : undefined}
                onClick={() => setConfirm('save')}
              >
                Save to {totals.length} athlete{totals.length === 1 ? '' : 's'}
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
                      <th className={styles.check} title="Ticked: their swing numbers go on their stats. Unticked: video only.">
                        <label className={styles.dataHead}>
                          <input
                            type="checkbox"
                            checked={allData}
                            onChange={() => setNoData(allData ? new Set(totals.map(([pid]) => pid)) : new Set())}
                            aria-label="Swing numbers for every athlete"
                          />
                          Data
                        </label>
                      </th>
                      <th>Athlete</th>
                      <th className={styles.num}>Swings</th>
                      <th className={styles.num}>In play</th>
                      <th className={styles.num}>No contact</th>
                      <th className={styles.num}>Tee</th>
                      <th>Time</th>
                      <th className={styles.num}>To check</th>
                      {hasVideo && <th className={styles.num}>Top 5</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {totals.map(([pid, t]) => (
                      <tr key={pid} className={noData.has(pid) ? styles.rowNoData : ''}>
                        <td className={styles.check}>
                          <input
                            type="checkbox"
                            checked={!noData.has(pid)}
                            onChange={() => tickData(pid)}
                            aria-label={`Swing numbers for ${names[pid] || 'Athlete'}`}
                          />
                        </td>
                        <td>
                          {names[pid] || 'Athlete'}
                          {noData.has(pid) && <span className={styles.noDataTag}> · no data</span>}
                        </td>
                        <td className={styles.num}>{t.rows}</td>
                        <td className={styles.num}>{t.inPlay}</td>
                        <td className={styles.num}>{t.noContact}</td>
                        <td className={styles.num}>{t.tee}</td>
                        <td>{fmtTime(t.from)} – {fmtTime(t.to)}</td>
                        <td className={styles.num}>{t.warn || ''}</td>
                        {hasVideo && (
                          <td className={styles.num}>{(() => {
                            const k = quickPlan.get(pid)?.length ?? 0;
                            const stars = k - (quickTop.get(pid)?.length ?? 0);
                            return k ? `${k} swing${k === 1 ? '' : 's'}${stars ? ` (+${stars} ★)` : ''}` : '—';
                          })()}</td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {totals.length > 0 && (
              <div className={`${styles.small} ${styles.muted}`} style={{ marginTop: 10 }}>
                {allData
                  ? <>Untick an athlete under <strong>Data</strong> to keep their swing numbers off their stats (weighted balls, drills) — they still get their video.</>
                  : <>
                      <strong className={styles.noDataTag}>{dataIds.length === 0 ? 'No athlete is ticked for data' : `${totals.length - dataIds.length} athlete${totals.length - dataIds.length === 1 ? ' has' : 's have'} no data`}</strong>
                      {' '}— no swing numbers go on their stats, only their video (if they have one). You can add their numbers later from the saved session.
                    </>}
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
        const title = `Save to ${totals.length} athlete${totals.length === 1 ? '' : 's'}?`;
        const list = (ts: typeof totals) => ts.map(([pid, t]) => `${names[pid] || 'Athlete'} (${t.rows})`).join(', ');
        const videoOnly = totals.filter(([pid]) => noData.has(pid));
        /* Some unticked under Data: say who gets numbers and who doesn't. */
        const who = allData ? <>{list(totals)}.<br /></> : (
          <>
            Swing numbers for: {dataIds.length ? list(totals.filter(([pid]) => !noData.has(pid))) : 'nobody'}.<br />
            <strong className={styles.noDataTag}>No data</strong>{hasVideo ? ' (video only)' : ''}: {list(videoOnly)}.<br />
          </>
        );
        const skipped = unassigned > 0 ? ` ${unassigned} row${unassigned === 1 ? '' : 's'} with no athlete won’t be saved.` : '';
        /* No videos to save (folder not chosen / not allowed / none matched):
           this box can only save the swing numbers, so say so -- a coach
           saving weighted-ball swings must not add them by accident. */
        const noVideosWhy =
          videos.state === 'scanning' ? 'Still looking for the swing videos — wait a moment and the video choices appear (including saving videos only, without data).'
          : videos.state === 'allow' ? <>Swing videos are off until you press <strong>Allow</strong> under Swing videos. Allow them first to save videos only (without data).</>
          : videos.state === 'none' ? <>No video folder is chosen. To save videos only (without data), press <strong>Cancel</strong> and choose the video folder under Swing videos first.</>
          : videos.state === 'ready' ? 'No swing videos were found for these swings, so only the swing numbers can be saved.'
          : 'Swing videos aren’t available here, so only the swing numbers can be saved.';
        return hasVideo ? (
          <SaveChoiceDialog
            title={title}
            text={allData
              ? <>{who}With data, each athlete&apos;s rows go onto their most recent Hitting report as their own session. Without data, only their video goes there.{skipped}</>
              : <>{who}With data, the ticked athletes&apos; rows go onto their most recent Hitting report as their own session; the no-data athletes get just their video. Without data, nobody&apos;s numbers are added.{skipped}</>}
            quickCount={quickPlan.size}
            dataCount={dataIds.length}
            athleteCount={totals.length}
            starredCount={starredAdded(quickPlan, quickTop)}
            busy={working}
            onQuick={() => void save(quickPlan)}
            onSelect={() => { setConfirm(null); setPicking('data'); }}
            onQuickNoData={() => void save(quickPlan, false, false)}
            onSelectNoData={() => { setConfirm(null); setPicking('videoOnly'); }}
            onNone={() => void save(new Map())}
            onCancel={() => setConfirm(null)}
          />
        ) : (
          <ConfirmDialog
            title={title}
            text={(
              <>
                {who}
                This saves the <strong>swing numbers</strong> — each {allData ? '' : 'ticked '}athlete&apos;s rows go onto their most recent Hitting report as their own session.
                {!allData && ' The no-data athletes aren’t saved now — their rows stay in the saved session, so their numbers can be added later.'}{skipped}
                <br /><br />{noVideosWhy}
              </>
            )}
            confirm="Save swing numbers"
            busy={working}
            onConfirm={() => void save(new Map())}
            onCancel={() => setConfirm(null)}
          />
        );
      })()}
      {picking && review && (
        <SwingPicker
          rows={review.rows}
          picks={picks}
          clips={videos.clips}
          athletes={totals.map(([pid]) => pid).filter((pid) => !priorSaved.some((s) => s.playerId === pid))}
          videoOnly={noData}
          nameFor={(pid) => names[pid] || 'Athlete'}
          startedAt={capture.startedAt}
          busy={working}
          withData={picking === 'data'}
          onBack={() => { setPicking(null); setConfirm('save'); }}
          onSave={(plan) => void save(plan, true, picking === 'data')}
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
