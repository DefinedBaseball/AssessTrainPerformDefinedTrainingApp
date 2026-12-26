'use client';

/* Live capture: share the HitTrax window, pick who's hitting, watch the
   pitches come in. Pitches are saved to the server as they happen (every
   couple of seconds, from the frame loop so a covered tab keeps saving).
   Nothing reaches an athlete from here: Finish leads to the CSV + review. */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as api from '@/lib/api';
import type { HitTraxCapture, HitTraxPitch, Player } from '@/lib/api';
import type { TrackedSwing, TrackerEvent } from '@/lib/hittrax/tracker';
import { mergePicks, movedSwings, type Pick as Sel } from '@/lib/hittrax/picks';
import theme from '../dashTheme.module.css';
import { CaptureEngine, type EngineStatus } from './capture-engine';
import { AthletePicker, playerName } from './AthletePicker';
import { CageTablets } from './CageTablets';
import { SessionAthletes } from './SessionAthletes';
import { usePipWindow } from './usePipWindow';
import { ConfirmDialog, StarIcon, fmtTime, fmtWhen } from './ui';
import styles from './hittrax.module.css';

const FLUSH_MS = 2000;
const RETRY_MS = 5000;
const BATCH = 250;
/** Ask what was tapped in the cage this often while a tablet is on, else rarely. */
const SYNC_MS = 1000;
const SYNC_IDLE_MS = 5000;

function toSwing(p: HitTraxPitch): TrackedSwing {
  return {
    id: p.localId, p: p.p, block: p.block, at: p.at, kind: p.kind,
    ev: p.ev, la: p.la, dist: p.dist, pts: p.pts, foul: p.foul, marked: p.marked, late: p.late,
  };
}

function swingFields(s: TrackedSwing) {
  return {
    localId: s.id, p: s.p, block: s.block, at: s.at, kind: s.kind,
    ev: s.ev, la: s.la, dist: s.dist, pts: s.pts, foul: s.foul, marked: s.marked, late: s.late,
  };
}

/** What happened on the pitch, for the live list (the CSV has the final word). */
export function resultLabel(p: Pick<HitTraxPitch, 'kind' | 'foul' | 'marked' | 'pts'>): { text: string; cls: string } {
  if (p.kind === 'tee') return { text: 'Tee', cls: styles.tagTee };
  if (p.kind === 'pending') return { text: '…', cls: '' };
  if (p.kind === 'noContact') return p.marked ? { text: 'Whiff / foul tip', cls: styles.tagMiss } : { text: 'No contact', cls: styles.tagMiss };
  if (p.foul) return { text: 'Foul', cls: styles.tagFoul };
  return { text: 'In play', cls: '' };
}

const fmt1 = (v: number | null) => (v == null ? '—' : v.toFixed(1));
const fmt0 = (v: number | null) => (v == null ? '—' : String(Math.round(v)));

export function CaptureView({ capture, onChange }: { capture: HitTraxCapture; onChange: (c: HitTraxCapture) => void }) {
  const id = capture.id;

  /* ── Pitches: a map is the truth, `version` re-renders ── */
  const pitchMap = useRef(new Map<number, HitTraxPitch>(capture.pitches.map((p) => [p.localId, p])));
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);
  const dirty = useRef(new Set<number>());
  const selQueue = useRef<Sel[]>([]);
  const mountedAt = useRef(Date.now());

  /* ── Who's hitting ── */
  const lastSel = capture.selections.length ? capture.selections[capture.selections.length - 1].playerId : null;
  const [current, setCurrent] = useState<string | null>(lastSel);
  const currentRef = useRef<string | null>(lastSel);
  const [players, setPlayers] = useState<Player[]>([]);
  /* The session's athletes (the buttons here and on the cage tablet): the
     ones the coach put in plus everyone picked. Kept with the capture, so a
     reload keeps them and a new capture starts empty. */
  const [sessionIds, setSessionIds] = useState<string[]>(() => {
    if (capture.lineup) return capture.lineup;
    const ids: string[] = [];
    for (const s of capture.selections) if (s.playerId && !ids.includes(s.playerId)) ids.push(s.playerId);
    return ids;
  });
  const [editSession, setEditSession] = useState(false);
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  const beforePause = useRef<string | null>(null);

  /* ── The cage tablet ── */
  /** Every pick of this capture, from here and from the cage, in time order. */
  const picks = useRef<Sel[]>(capture.selections.map((s) => ({ at: s.at, playerId: s.playerId })));
  const cageSince = useRef(Math.max(0, ...capture.selections.filter((s) => s.by === 'cage').map((s) => s.at)));
  /** Swings a coach moved by hand: a late tap from the cage never moves them again. */
  const movedByHand = useRef(new Set<number>());
  const [fromCage, setFromCage] = useState(capture.selections[capture.selections.length - 1]?.by === 'cage');
  const [tablets, setTablets] = useState(0);
  const [showTablets, setShowTablets] = useState(false);
  const syncing = useRef(false);
  const nextSyncAt = useRef(0);
  /** Session athletes changed here since a sync was sent: its list is already old. */
  const lineupChanges = useRef(0);

  /* ── Engine + saving status ── */
  const engineRef = useRef<CaptureEngine | null>(null);
  const [status, setStatus] = useState<EngineStatus | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [unsaved, setUnsaved] = useState(0);
  const [lastSaved, setLastSaved] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const flushing = useRef(false);
  const nextFlushAt = useRef(0);

  /* ── List ── */
  const [filter, setFilter] = useState<string>('all');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [moveTo, setMoveTo] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmFinish, setConfirmFinish] = useState(false);
  const [finishing, setFinishing] = useState(false);

  const pip = usePipWindow();

  useEffect(() => {
    api.getPlayers().then(setPlayers).catch(() => setActionError('Couldn’t load the athlete list. Refresh the page.'));
  }, []);
  /* Someone added to the app since this page opened and picked in the cage:
     load the list again so they show by name (once per athlete). */
  const lookedFor = useRef(new Set<string>());
  useEffect(() => {
    if (!players.length) return;
    const missing = [current, ...sessionIds].filter((x): x is string => !!x && !lookedFor.current.has(x) && !players.some((p) => p.id === x));
    if (!missing.length) return;
    missing.forEach((x) => lookedFor.current.add(x));
    api.getPlayers().then(setPlayers).catch(() => missing.forEach((x) => lookedFor.current.delete(x)));
  }, [players, current, sessionIds]);

  const names = useMemo(() => {
    const m: Record<string, string> = { ...capture.athletes };
    for (const p of players) m[p.id] = playerName(p);
    return m;
  }, [players, capture.athletes]);

  /* ── Saving to the server ── */
  const flush = useCallback(async (force = false): Promise<boolean> => {
    if (flushing.current) return false;
    if (!force && Date.now() < nextFlushAt.current) return false;
    if (!dirty.current.size && !selQueue.current.length) return true;
    flushing.current = true;
    const ids = [...dirty.current].slice(0, BATCH);
    ids.forEach((x) => dirty.current.delete(x));
    try {
      // Athlete changes first, in order, so the server's timeline is right.
      while (selQueue.current.length) {
        const s = selQueue.current[0];
        await api.selectHitTraxAthlete(id, s.playerId, s.at);
        selQueue.current.shift();
      }
      if (ids.length) {
        const batch = ids.map((x) => pitchMap.current.get(x)).filter(Boolean) as HitTraxPitch[];
        const eng = engineRef.current;
        await api.saveHitTraxPitches(id, {
          pitches: batch.map(({ removed: _removed, ...p }) => p),
          lastP: eng?.counter ?? null,
          block: eng?.block ?? capture.block,
        });
      }
      setSaveError(null);
      setLastSaved(Date.now());
      nextFlushAt.current = Date.now() + FLUSH_MS;
      return true;
    } catch (e) {
      ids.forEach((x) => dirty.current.add(x));
      nextFlushAt.current = Date.now() + RETRY_MS;
      setSaveError((e as Error).message || 'Couldn’t reach the server.');
      return false;
    } finally {
      flushing.current = false;
      setUnsaved(dirty.current.size + selQueue.current.length);
    }
  }, [id, capture.block]);

  const flushRef = useRef(flush);
  flushRef.current = flush;

  /* ── Checking in: what was tapped in the cage ── */
  const sync = useCallback(async () => {
    if (syncing.current || Date.now() < nextSyncAt.current) return;
    syncing.current = true;
    const changes = lineupChanges.current;
    let wait = SYNC_IDLE_MS;
    try {
      const r = await api.syncHitTraxCapture(id, {
        since: cageSince.current, clientNow: Date.now(), sharing: !!engineRef.current?.isSharing, paused: pausedRef.current,
      });
      if (!r.live) return;
      if (r.screens > 0) wait = SYNC_MS;
      setTablets(r.screens);

      const merged = mergePicks(picks.current, r.picks);
      if (merged.from != null) {
        picks.current = merged.picks;
        cageSince.current = Math.max(cageSince.current, ...r.picks.map((p) => p.at));
        const moved = movedSwings(pitchMap.current.values(), merged.picks, merged.from, movedByHand.current);
        for (const [localId, playerId] of moved) {
          pitchMap.current.set(localId, { ...pitchMap.current.get(localId)!, playerId });
          dirty.current.add(localId);
        }
        if (moved.length) bump();
        const last = merged.picks[merged.picks.length - 1];
        const cage = r.picks.some((p) => p.at === last.at && p.playerId === last.playerId);
        if (cage && pausedRef.current) {
          /* Tapped just as the coach paused: they're up when it resumes. */
          beforePause.current = last.playerId;
          pickRef.current(null, true);
        } else if (cage) {
          currentRef.current = last.playerId;
          setCurrent(last.playerId);
          setFromCage(true);
        }
      }

      if (changes === lineupChanges.current) {
        /* Someone picked here a moment ago may not be on the server's list yet. */
        const extra = [currentRef.current, ...selQueue.current.map((s) => s.playerId)].filter((x): x is string => !!x);
        const next = [...new Set([...r.lineup, ...extra])];
        setSessionIds((cur) => (cur.length === next.length && cur.every((x, i) => x === next[i]) ? cur : next));
      }
    } catch {
      /* No connection: the saving status already says so. Try again shortly. */
    } finally {
      syncing.current = false;
      nextSyncAt.current = Date.now() + wait - 50;
    }
  }, [id, bump]);
  const syncRef = useRef(sync);
  syncRef.current = sync;

  /** Save everything now (Finish). */
  const flushAll = useCallback(async () => {
    for (let i = 0; i < 40; i++) {
      while (flushing.current) await new Promise((r) => setTimeout(r, 100));
      if (!dirty.current.size && !selQueue.current.length) return true;
      if (!(await flushRef.current(true))) return false;
    }
    return !dirty.current.size && !selQueue.current.length;
  }, []);

  // Back-up timer (the frame loop does the saving while sharing).
  useEffect(() => {
    const t = setInterval(() => { void flushRef.current(); }, FLUSH_MS);
    const c = setInterval(() => { void syncRef.current(); }, SYNC_MS);
    void syncRef.current();
    return () => { clearInterval(t); clearInterval(c); };
  }, []);

  /* ── Engine events ── */
  const onEvents = useCallback((events: TrackerEvent[]) => {
    let changed = false;
    for (const e of events) {
      if (e.type === 'swing' || e.type === 'update') {
        const old = pitchMap.current.get(e.swing.id);
        pitchMap.current.set(e.swing.id, {
          playerId: old ? old.playerId : currentRef.current,
          removed: old?.removed ?? false,
          starred: old?.starred ?? false,
          ...swingFields(e.swing),
        });
        dirty.current.add(e.swing.id);
        changed = true;
      } else if (e.type === 'reset') {
        setNotice(`HitTrax started a new session (counter back to ${e.p}). Pitches keep going to whoever is picked.`);
      }
    }
    if (changed) {
      setUnsaved(dirty.current.size + selQueue.current.length);
      bump();
    }
  }, [bump]);
  const onEventsRef = useRef(onEvents);
  onEventsRef.current = onEvents;

  const engine = useCallback(() => {
    if (!engineRef.current) {
      engineRef.current = new CaptureEngine({
        onEvents: (e) => onEventsRef.current(e),
        onStatus: (s) => setStatus(s),
        onTick: () => { void flushRef.current(); void syncRef.current(); },
        initialSwings: [...pitchMap.current.values()].map(toSwing),
        block: capture.block,
      });
    }
    return engineRef.current;
  }, [capture.block]);

  useEffect(() => () => { engineRef.current?.stop(); }, []);

  const share = async () => {
    setShareError(null);
    try {
      await engine().share();
    } catch (e) {
      const err = e as Error;
      setShareError(err.name === 'NotAllowedError' ? 'Sharing was cancelled. Press Share and pick the HitTrax window.' : err.message || 'Couldn’t share the screen.');
    }
  };

  /* Dev only: read a screen recording instead of the live screen
     (/hittrax?id=…&test=/path/to/recording.mp4). */
  const testUrl = useMemo(() => {
    if (process.env.NODE_ENV === 'production' || typeof window === 'undefined') return null;
    return new URLSearchParams(window.location.search).get('test');
  }, []);
  const testVideo = useRef<HTMLVideoElement | null>(null);
  const runTest = async () => {
    if (!testUrl) return;
    const v = document.createElement('video');
    v.src = testUrl;
    v.muted = true;
    v.playsInline = true;
    testVideo.current = v;
    await v.play();
    const stream = (v as HTMLVideoElement & { captureStream(): MediaStream }).captureStream();
    // eslint-disable-next-line no-console
    console.info('[hittrax test] recording started playing at', Date.now(), new Date().toString());
    engine().start(stream);
  };

  /* ── Picking the athlete ── */
  const pick = useCallback((pid: string | null, force = false) => {
    if (pid === currentRef.current && !force) return;
    currentRef.current = pid;
    setCurrent(pid);
    setFromCage(false);
    if (pid) setSessionIds((ids) => (ids.includes(pid) ? ids : [...ids, pid]));
    /* Always after the pick before it, even if the tablet's was stamped a
       hair ahead of this PC's clock. */
    const last = picks.current[picks.current.length - 1];
    const now = Date.now();
    const sel = { playerId: pid, at: last && last.at >= now && last.at - now < 10_000 ? last.at + 1 : now };
    picks.current = mergePicks(picks.current, [sel]).picks;
    selQueue.current.push(sel);
    setUnsaved(dirty.current.size + selQueue.current.length);
    void flushRef.current(true);
  }, []);
  const pickRef = useRef(pick);
  pickRef.current = pick;

  const togglePause = () => {
    if (!paused) {
      beforePause.current = currentRef.current;
      engineRef.current?.setPaused(true);
      pausedRef.current = true;
      pick(null);
      setPaused(true);
    } else {
      engineRef.current?.setPaused(false);
      pausedRef.current = false;
      pick(beforePause.current);
      setPaused(false);
    }
    // Tell the tablet now rather than at the next check-in.
    nextSyncAt.current = 0;
    void syncRef.current();
  };

  /* "Session athletes" saved: the buttons here and in the cage. */
  const saveSession = async (add: string[], remove: string[]) => {
    lineupChanges.current += 1;
    const r = await api.setHitTraxLineup(id, { add, remove });
    lineupChanges.current += 1;
    setSessionIds(r.lineup);
    setEditSession(false);
  };

  /* ── Leaving with unsaved work ── */
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if ((engineRef.current && status?.sharing) || dirty.current.size || selQueue.current.length) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [status?.sharing]);

  /* ── The list ── */
  const all = useMemo(
    () => [...pitchMap.current.values()].sort((a, b) => b.at - a.at || b.localId - a.localId),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [version],
  );
  const groups = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of all) {
      if (p.removed) continue;
      const k = p.playerId ?? 'nobody';
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [all]);
  const shown = useMemo(
    () => (filter === 'all' ? all : all.filter((p) => (p.playerId ?? 'nobody') === filter)),
    [all, filter],
  );
  const counted = all.filter((p) => !p.removed);

  const moveChoices = useMemo(() => {
    const ids = new Set<string>([...sessionIds, ...groups.map(([k]) => k).filter((k) => k !== 'nobody')]);
    if (current) ids.add(current);
    return [...ids].filter((x) => names[x]).sort((a, b) => names[a].localeCompare(names[b]));
  }, [sessionIds, groups, current, names]);

  const toggle = (localId: number) => {
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(localId)) n.delete(localId); else n.add(localId);
      return n;
    });
  };
  const allShownSelected = shown.length > 0 && shown.every((p) => selected.has(p.localId));
  const toggleAll = () => setSelected(allShownSelected ? new Set() : new Set(shown.map((p) => p.localId)));

  /* Star (bookmark) a swing: it always goes in the athlete's video on Save.
     Saved with the pitch — sent now, and again with the next save if one
     was already on its way, so the newest star wins. */
  const toggleStar = (localId: number) => {
    const p = pitchMap.current.get(localId);
    if (!p) return;
    pitchMap.current.set(localId, { ...p, starred: !p.starred });
    dirty.current.add(localId);
    setUnsaved(dirty.current.size + selQueue.current.length);
    bump();
    void flushRef.current(true);
  };

  const assign = async (body: { playerId?: string | null; removed?: boolean }) => {
    const ids = [...selected];
    if (!ids.length) return;
    setBusy(true);
    setActionError(null);
    try {
      await api.assignHitTraxPitches(id, { localIds: ids, ...body });
      for (const x of ids) {
        const p = pitchMap.current.get(x);
        if (!p) continue;
        pitchMap.current.set(x, { ...p, ...body });
        if ('playerId' in body) movedByHand.current.add(x);
        // Re-send so a save already on its way can't put the old athlete back.
        if ('playerId' in body) dirty.current.add(x);
      }
      setSelected(new Set());
      setMoveTo('');
      bump();
    } catch (e) {
      setActionError((e as Error).message || 'Couldn’t change those pitches.');
    } finally {
      setBusy(false);
    }
  };

  /* ── Finish ── */
  const finish = async () => {
    setFinishing(true);
    setActionError(null);
    try {
      if (!(await flushAll())) throw new Error('Some pitches haven’t reached the server yet. Check the connection and press Finish again.');
      engineRef.current?.stop();
      testVideo.current?.pause();
      pip.close();
      const next = await api.finishHitTraxCapture(id);
      onChange(next);
    } catch (e) {
      setActionError((e as Error).message || 'Couldn’t finish the capture.');
      setConfirmFinish(false);
    } finally {
      setFinishing(false);
    }
  };

  /* ── Status line ── */
  const sharing = !!status?.sharing;
  const reading = sharing && status?.gameScreen === true && !paused;
  const lightCls = reading ? styles.lightOn : sharing ? styles.lightWarn : '';
  const statusText = !sharing
    ? 'Not reading'
    : paused
      ? 'Paused'
      : status?.gameScreen === false
        ? 'Waiting for the game screen'
        : status?.gameScreen == null ? 'Starting…' : 'Reading HitTrax';
  const problem = status?.problem || shareError;

  const openPip = async () => {
    try {
      await pip.open('Who’s hitting');
    } catch (e) {
      setActionError((e as Error).message || 'Couldn’t open the floating window.');
    }
  };

  const pipStatus = (
    <div className={styles.pipStatus}>
      <span className={`${styles.light} ${lightCls}`} />
      <span>{statusText}</span>
      {status?.counter != null && <span>· P {status.counter}</span>}
      {unsaved > 0 && <span>· {unsaved} to save</span>}
    </div>
  );

  return (
    <div className={theme.stack}>
      {/* Status + controls */}
      <div className={`${theme.bubble} ${styles.pad}`}>
        <div className={styles.status}>
          <span className={`${styles.light} ${lightCls}`} aria-hidden="true" />
          <div>
            <div className={styles.statusText}>{statusText}</div>
            <div className={styles.statusSub}>
              Started {fmtWhen(capture.startedAt)}
              {sharing && status && status.frameW > 0 && ` · ${status.frameW}×${status.frameH} · ${status.fps.toFixed(1)} reads/s · ${status.readMs.toFixed(0)} ms`}
              {' · '}
              {saveError ? 'not saved yet — retrying' : unsaved > 0 ? `${unsaved} to save` : lastSaved ? `saved ${fmtTime(lastSaved)}` : 'all saved'}
            </div>
          </div>
          {status?.counter != null && <span className={styles.counter}>P {status.counter}</span>}
          <span className={styles.spacer} />
          {!sharing ? (
            <button type="button" className="btn btn-primary" onClick={share} disabled={!CaptureEngine.supported()}>
              Share HitTrax window
            </button>
          ) : (
            <button type="button" className="btn btn-outline" onClick={share}>Share again</button>
          )}
          {testUrl && !sharing && (
            <button type="button" className="btn btn-outline" onClick={() => void runTest().catch((e) => setShareError((e as Error).message))}>
              Test recording
            </button>
          )}
          {pip.supported && !pip.win && (
            <button type="button" className="btn btn-outline" onClick={openPip}>Floating picker</button>
          )}
          <button type="button" className="btn btn-outline" onClick={() => setShowTablets(true)}>
            Cage tablet{tablets > 0 && <span className={styles.onDot} title="On" aria-label="on" />}
          </button>
          <button type="button" className="btn btn-outline" onClick={togglePause}>{paused ? 'Resume' : 'Pause'}</button>
          <button type="button" className="btn btn-primary" onClick={() => setConfirmFinish(true)}>Finish</button>
        </div>
        {!CaptureEngine.supported() && <div className={styles.problem}>This browser can’t share a window. Use Chrome on the HitTrax PC.</div>}
        {problem && <div className={styles.problem}>{problem}</div>}
        {notice && <div className={styles.okBox}>{notice}</div>}
        {saveError && <div className={styles.errorBox}>Not saved yet: {saveError}. It keeps trying — don’t close this page.</div>}
        {!sharing && !problem && (
          <div className={`${styles.small} ${styles.muted}`} style={{ marginTop: 10 }}>
            Open HitTrax full screen, then press <strong>Share HitTrax window</strong> and pick the HitTrax window (not this browser).
            {pip.supported && ' Use the floating picker to change hitters without leaving HitTrax.'}
          </div>
        )}
      </div>

      <div className={styles.layout}>
        {/* Picker */}
        <div className={`${theme.bubble} ${styles.pad}`}>
          {pip.win ? (
            <div className={styles.picker}>
              <div className={styles.nowHitting}>
                <span className={styles.nowLabel}>Now hitting</span>
                <span className={`${styles.nowName} ${current ? '' : styles.nowNobody}`}>{current ? names[current] || 'Athlete' : 'Nobody'}</span>
              </div>
              <div className={`${styles.small} ${styles.muted}`}>The picker is in the floating window.</div>
              <button type="button" className="btn btn-outline btn-sm" onClick={pip.close} style={{ alignSelf: 'flex-start' }}>
                Bring it back here
              </button>
            </div>
          ) : (
            <AthletePicker
              players={players} currentId={current} athleteIds={sessionIds} onPick={pick} disabled={paused}
              fromCage={fromCage && !!current} onEditSession={() => setEditSession(true)}
            />
          )}
          {paused && <div className={styles.problem}>Paused — nothing is being read. Press Resume to carry on with the same hitter.</div>}
        </div>

        {/* Live pitches */}
        <div className={`${theme.bubble} ${styles.pad}`}>
          <h2 className={styles.sectionTitle}>
            Pitches · {counted.length}
          </h2>
          {groups.length > 0 && (
            <div className={styles.chips}>
              <button type="button" className={`${styles.chip} ${filter === 'all' ? styles.chipOn : ''}`} onClick={() => setFilter('all')}>
                Everyone <span className={styles.chipCount}>{counted.length}</span>
              </button>
              {groups.map(([k, n]) => (
                <button key={k} type="button" className={`${styles.chip} ${filter === k ? styles.chipOn : ''}`} onClick={() => setFilter(k)}>
                  {k === 'nobody' ? 'Nobody' : names[k] || 'Athlete'} <span className={styles.chipCount}>{n}</span>
                </button>
              ))}
            </div>
          )}

          {selected.size > 0 && (
            <div className={styles.bulk}>
              <strong>{selected.size} selected</strong>
              <select className={`${theme.field} ${styles.bulkSelect}`} value={moveTo} onChange={(e) => setMoveTo(e.target.value)} disabled={busy}>
                <option value="">Move to…</option>
                {moveChoices.map((x) => <option key={x} value={x}>{names[x]}</option>)}
                <option value="__nobody">Nobody</option>
              </select>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                disabled={!moveTo || busy}
                onClick={() => void assign({ playerId: moveTo === '__nobody' ? null : moveTo })}
              >
                Move
              </button>
              <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => void assign({ removed: true })}>Remove</button>
              <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => void assign({ removed: false })}>Restore</button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSelected(new Set())}>Clear</button>
            </div>
          )}
          {actionError && <div className={styles.errorBox} style={{ marginTop: 0, marginBottom: 10 }}>{actionError}</div>}

          {shown.length === 0 ? (
            <p className={styles.muted} style={{ margin: 0, padding: '24px 0', textAlign: 'center' }}>
              {all.length === 0 ? 'Pitches show up here as HitTrax counts them.' : 'No pitches for this athlete.'}
            </p>
          ) : (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th className={styles.check}>
                      <input type="checkbox" checked={allShownSelected} onChange={toggleAll} aria-label="Select all" />
                    </th>
                    <th className={styles.starCol} title="Starred swings always go in the athlete's video">★</th>
                    <th>P</th>
                    <th>Athlete</th>
                    <th>Time</th>
                    <th className={styles.num}>EV</th>
                    <th className={styles.num}>LA</th>
                    <th className={styles.num}>Dist</th>
                    <th>Result</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((p) => {
                    const r = resultLabel(p);
                    const cls = [
                      p.at > mountedAt.current ? styles.rowNew : '',
                      p.removed ? styles.rowRemoved : '',
                    ].join(' ');
                    return (
                      <tr key={p.localId} className={cls} onClick={() => toggle(p.localId)} style={{ cursor: 'pointer' }}>
                        <td className={styles.check}>
                          <input
                            type="checkbox"
                            checked={selected.has(p.localId)}
                            onChange={() => toggle(p.localId)}
                            onClick={(e) => e.stopPropagation()}
                            aria-label={`Select pitch ${p.p ?? 'tee'}`}
                          />
                        </td>
                        <td className={styles.starCol}>
                          <button
                            type="button"
                            className={`${styles.starBtn} ${p.starred ? styles.starOn : ''}`}
                            onClick={(e) => { e.stopPropagation(); toggleStar(p.localId); }}
                            aria-pressed={!!p.starred}
                            disabled={p.removed}
                            aria-label={p.starred ? `Unstar pitch ${p.p ?? 'tee'}` : `Star pitch ${p.p ?? 'tee'}: always put it in the video`}
                            title={p.starred ? 'Starred: goes in the video. Click to unstar.' : 'Star: always put this swing in the video'}
                          >
                            <StarIcon on={!!p.starred} />
                          </button>
                        </td>
                        <td>{p.p ?? '—'}{p.late && <span className={styles.muted} title="The counter jumped: this pitch's time is approximate"> *</span>}</td>
                        <td className={p.playerId ? '' : styles.nobodyCell}>{p.playerId ? names[p.playerId] || 'Athlete' : 'Nobody'}</td>
                        <td>{fmtTime(p.at)}</td>
                        <td className={styles.num}>{fmt1(p.ev)}</td>
                        <td className={styles.num}>{fmt0(p.la)}</td>
                        <td className={styles.num}>{fmt0(p.dist)}</td>
                        <td><span className={`${styles.tag} ${r.cls}`}>{r.text}</span></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <div className={`${styles.small} ${styles.muted}`} style={{ marginTop: 10 }}>
            Live numbers are a preview. The session CSV supplies the real data when you finish.
            Star a swing (★) to always put it in that athlete&apos;s video, on top of their top 5.
          </div>
        </div>
      </div>

      {pip.win && createPortal(
        <div className={styles.pipBody}>
          {pipStatus}
          <AthletePicker players={players} currentId={current} athleteIds={sessionIds} onPick={pick} compact disabled={paused} fromCage={fromCage && !!current} />
          {paused && <div className={styles.problem}>Paused</div>}
        </div>,
        pip.win.document.body,
      )}

      {showTablets && <CageTablets onClose={() => setShowTablets(false)} />}
      {editSession && (
        <SessionAthletes
          players={players} sessionIds={sessionIds} currentId={current}
          onSave={saveSession} onClose={() => setEditSession(false)}
        />
      )}

      {confirmFinish && (
        <ConfirmDialog
          title="Finish reading?"
          text={
            <>
              {counted.length} pitch{counted.length === 1 ? '' : 'es'} noted. Next, export the session CSV from HitTrax and add it here to
              check the match and save. You can keep reading later if you need to.
            </>
          }
          confirm="Finish"
          busy={finishing}
          onConfirm={() => void finish()}
          onCancel={() => setConfirmFinish(false)}
        />
      )}
    </div>
  );
}
