'use client';

/* ─────────────────────────────────────────────────────────────────────
   /trackman-videos — bulk TrackMan pitch videos (Videos → TrackMan).
   Admin + Coach (not Viewer).

   Made for the iPad: pick the videos TrackMan saved (Camera Roll or
   Files). The app reads the athlete's name off each one -- the pill at
   the bottom middle -- plus the pitch type and speed for its title, and
   lists them. Green = read, yellow = nearly read (confirm it), red = pick
   the athlete. Upload puts each video on that athlete's MOST RECENT
   Pitching report (a "TrackMan Session" report is made only for an
   athlete who has none), through the normal background video upload.

   Nothing leaves the iPad until Upload: the names are read on the iPad.
   ───────────────────────────────────────────────────────────────────── */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { Worker } from 'tesseract.js';
import { useAuth } from '@/lib/auth-context';
import * as api from '@/lib/api';
import { useUploadQueue } from '@/lib/upload-queue';
import { readVideoFile, startTextReader } from '@/lib/trackman-video-browser';
import eduStyles from '../education/page.module.css';
import dashStyles from '../page.module.css';
import theme from '../dashTheme.module.css';
import { EduHeader } from '../education/EduHeader';
import styles from './trackman-videos.module.css';

function IconTrackman() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {/* Radar sweep over a ball in flight. */}
      <path d="M3 20a9 9 0 0 1 9-9" />
      <path d="M3 20a14 14 0 0 1 14-14" />
      <path d="M3 20h18" />
      <path d="M3 20l8-8" />
      <circle cx="17.5" cy="9.5" r="1.6" fill="currentColor" stroke="none" />
    </svg>
  );
}

type ReadState = 'waiting' | 'reading' | 'read' | 'failed';

interface Row {
  key: string;
  file: File;
  read: ReadState;
  error?: string;
  thumb?: string | null;
  title: string;
  /** What the reader made of the name. */
  verdict?: 'matched' | 'check' | 'unknown';
  nameRead?: string | null;
  suggestedId?: string | null;
  /** The athlete it goes to ('' = not picked). */
  playerId: string;
  /** A near miss must be confirmed (or changed) by the coach. */
  confirmed: boolean;
  /** Handed to the upload queue. */
  sent: boolean;
  done: boolean;
  /** Placed, but the athlete's Pitching tab is hidden. */
  warning?: string;
}

const fileKey = (f: File) => `${f.name}|${f.size}|${f.lastModified}`;
const isVideo = (f: File) => f.type.startsWith('video/') || /\.(mov|mp4|m4v)$/i.test(f.name);
const isReady = (r: Row) => !r.sent && (r.read === 'read' || r.read === 'failed') && !!r.playerId && r.confirmed;

export default function TrackmanVideosPage() {
  const { user, isCoach, isViewer, isLoading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (isLoading) return;
    if (!user) { router.replace('/login'); return; }
    if (!isCoach || isViewer) router.replace('/videos');
  }, [user, isCoach, isViewer, isLoading, router]);

  if (isLoading || !user || !isCoach || isViewer) return null;

  return (
    <div className={`${eduStyles.page} ${dashStyles.coachDash}`}>
      <EduHeader
        tone="light"
        chipInline
        icon={<IconTrackman />}
        eyebrow="Pitch Video"
        title="TrackMan"
        accent="Videos"
        actions={
          <Link href="/videos" className={`btn btn-outline ${theme.field}`} style={{ whiteSpace: 'nowrap' }}>
            ← Videos
          </Link>
        }
      />
      <BulkUpload />
    </div>
  );
}

function BulkUpload() {
  const { jobs, enqueue, retry } = useUploadQueue();
  const [roster, setRoster] = useState<api.TrackmanVideoRoster | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [reader, setReader] = useState<'idle' | 'starting' | 'ready' | 'failed'>('idle');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const cameraRef = useRef<HTMLInputElement>(null);
  const filesRef = useRef<HTMLInputElement>(null);
  const workerRef = useRef<Worker | null>(null);
  const rowsRef = useRef<Row[]>(rows);
  rowsRef.current = rows;

  const loadRoster = useCallback(() => {
    setError('');
    api.getTrackmanVideoRoster().then(setRoster).catch((e) => setError(e?.message || 'Could not load the athletes'));
  }, []);
  useEffect(() => { loadRoster(); }, [loadRoster]);

  /* The reader is shut down when the page closes (it holds ~100 MB). */
  useEffect(() => () => { void workerRef.current?.terminate(); workerRef.current = null; }, []);

  const athletes = useMemo(
    () => [...(roster?.athletes ?? [])].sort((a, b) => `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`)),
    [roster],
  );
  const nameOf = useCallback((id: string | null | undefined) => {
    const a = athletes.find((x) => x.id === id);
    return a ? `${a.firstName} ${a.lastName}`.trim() : '';
  }, [athletes]);

  const patch = useCallback((key: string, next: Partial<Row>) => {
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...next } : r)));
  }, []);

  const add = (list: FileList | null, input: HTMLInputElement | null) => {
    const files = Array.from(list ?? []).filter(isVideo);
    if (input) input.value = '';
    if (!files.length) return;
    setRows((prev) => {
      const have = new Set(prev.map((r) => r.key));
      const fresh = files
        .filter((f) => !have.has(fileKey(f)))
        .map<Row>((f) => ({
          key: fileKey(f), file: f, read: 'waiting', title: 'TrackMan Pitch', playerId: '', confirmed: false, sent: false, done: false,
        }));
      return [...prev, ...fresh];
    });
  };

  /* ── Reading: one video at a time, in the order picked ── */
  const pumping = useRef(false);
  const pump = useCallback(async () => {
    if (pumping.current || !roster) return;
    pumping.current = true;
    const taken = new Set<string>();
    try {
      for (;;) {
        const next = rowsRef.current.find((r) => r.read === 'waiting' && !taken.has(r.key));
        if (!next) break;
        taken.add(next.key);
        patch(next.key, { read: 'reading' });
        if (!workerRef.current) {
          setReader('starting');
          try {
            workerRef.current = await startTextReader();
            setReader('ready');
          } catch {
            setReader('failed');
            /* No reader on this device: every video waits for a hand pick. */
            setRows((prev) => prev.map((r) => (r.read === 'waiting' || r.read === 'reading'
              ? { ...r, read: 'failed', error: "The name reader couldn't start on this device", confirmed: true }
              : r)));
            break;
          }
        }
        try {
          const res = await readVideoFile(next.file, roster.names, workerRef.current);
          const a = res.athlete;
          patch(next.key, {
            read: 'read', thumb: res.thumb, title: res.title, verdict: a.status, nameRead: a.read,
            suggestedId: a.playerId, playerId: a.playerId ?? '', confirmed: a.status !== 'check',
          });
        } catch (e: any) {
          patch(next.key, { read: 'failed', error: e?.message || "Couldn't read this video", confirmed: true });
        }
      }
    } finally {
      pumping.current = false;
    }
  }, [roster, patch]);
  const waiting = rows.filter((r) => r.read === 'waiting').length;
  useEffect(() => { if (waiting && roster) void pump(); }, [waiting, roster, pump]);

  /* ── Upload progress comes from the app's upload queue ── */
  const jobFor = useCallback((r: Row) => jobs.find((j) => j.file === r.file), [jobs]);
  useEffect(() => {
    // A finished job leaves the queue after a moment: remember it finished.
    const finished = rowsRef.current.filter((r) => r.sent && !r.done && jobs.some((j) => j.file === r.file && j.status === 'done'));
    if (finished.length) setRows((prev) => prev.map((r) => (finished.some((f) => f.key === r.key) ? { ...r, done: true } : r)));
  }, [jobs]);

  const ready = rows.filter(isReady);
  const needs = rows.filter((r) => !r.sent && (r.read === 'read' || r.read === 'failed') && (!r.playerId || !r.confirmed));
  const reading = rows.filter((r) => r.read === 'waiting' || r.read === 'reading').length;

  const upload = async () => {
    if (!ready.length) return;
    setSending(true);
    setError('');
    try {
      const reports = new Map<string, { reportId: string; warning?: string }>();
      for (const id of new Set(ready.map((r) => r.playerId))) reports.set(id, await api.trackmanVideoReport(id));
      const ok = await enqueue(ready.map((r) => ({
        file: r.file, playerId: r.playerId, title: r.title, category: 'PITCHING',
        reportId: reports.get(r.playerId)!.reportId, section: 'swing' as const,
      })));
      if (!ok) return;
      const keys = new Set(ready.map((r) => r.key));
      setRows((prev) => prev.map((r) => (keys.has(r.key) ? { ...r, sent: true, warning: reports.get(r.playerId)?.warning } : r)));
    } catch (e: any) {
      setError(e?.message || 'Could not start the upload');
    } finally {
      setSending(false);
    }
  };

  const clearDone = () => setRows((prev) => prev.filter((r) => !r.done));

  return (
    <>
      <div className={`${theme.bubble} ${styles.pad}`}>
        <div className={styles.introRow}>
          <div className={styles.intro}>
            <h2 className={styles.title}>Add TrackMan videos</h2>
            <p className={styles.muted}>
              Pick the pitch videos TrackMan saved. The app reads the athlete&rsquo;s name off each video (bottom
              middle) and puts it on that athlete&rsquo;s most recent Pitching report. Check the list, then Upload.
            </p>
          </div>
          <div className={styles.pickers}>
            <input ref={cameraRef} type="file" accept="video/*" multiple hidden onChange={(e) => add(e.target.files, e.target)} />
            <input ref={filesRef} type="file" accept=".mov,.mp4,.m4v,video/quicktime,video/mp4" multiple hidden onChange={(e) => add(e.target.files, e.target)} />
            <button type="button" className="btn btn-primary" disabled={!roster} onClick={() => cameraRef.current?.click()}>
              Camera Roll
            </button>
            <button type="button" className="btn btn-outline" disabled={!roster} onClick={() => filesRef.current?.click()}>
              Files
            </button>
          </div>
        </div>
        {error && (
          <div className={styles.errorBox}>
            {error}
            {!roster && <button type="button" className="btn btn-outline" onClick={loadRoster}>Try again</button>}
          </div>
        )}
        {reader === 'starting' && <p className={styles.note}>Getting the name reader ready…</p>}
        {reader === 'failed' && (
          <p className={styles.warn}>The name reader couldn&rsquo;t start on this device &mdash; pick each video&rsquo;s athlete below.</p>
        )}
      </div>

      {rows.length > 0 && (
        <div className={`${theme.bubble} ${styles.pad}`}>
          <div className={styles.bar}>
            <span className={styles.counts}>
              {rows.length} video{rows.length === 1 ? '' : 's'}
              {reading > 0 && <> · reading {reading}</>}
              {needs.length > 0 && <> · <span className={styles.amber}>{needs.length} need{needs.length === 1 ? 's' : ''} an athlete</span></>}
            </span>
            <span className={styles.spacer} />
            {rows.some((r) => r.done) && (
              <button type="button" className="btn btn-outline" onClick={clearDone}>Clear uploaded</button>
            )}
            <button type="button" className="btn btn-primary" disabled={!ready.length || sending} onClick={upload}>
              {sending ? 'Starting…' : `Upload ${ready.length || ''} video${ready.length === 1 ? '' : 's'}`.replace('  ', ' ')}
            </button>
          </div>

          <ul className={styles.list}>
            {rows.map((r) => (
              <VideoRow
                key={r.key}
                row={r}
                athletes={athletes}
                nameOf={nameOf}
                job={jobFor(r)}
                onPick={(playerId) => patch(r.key, { playerId, confirmed: !!playerId })}
                onConfirm={() => patch(r.key, { confirmed: true })}
                onRemove={() => setRows((prev) => prev.filter((x) => x.key !== r.key))}
                onRetry={(jobId) => retry(jobId)}
              />
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

function VideoRow({ row: r, athletes, nameOf, job, onPick, onConfirm, onRemove, onRetry }: {
  row: Row;
  athletes: api.TrackmanVideoRoster['athletes'];
  nameOf: (id: string | null | undefined) => string;
  job: ReturnType<typeof useUploadQueue>['jobs'][number] | undefined;
  onPick: (playerId: string) => void;
  onConfirm: () => void;
  onRemove: () => void;
  onRetry: (jobId: string) => void;
}) {
  const busy = r.read === 'waiting' || r.read === 'reading';
  let chip: { label: string; cls: string };
  if (r.done) chip = { label: 'Uploaded', cls: styles.chipGreen };
  else if (r.sent) chip = job?.status === 'error' ? { label: 'Failed', cls: styles.chipRed } : { label: 'Uploading', cls: styles.chipBlue };
  else if (busy) chip = { label: r.read === 'reading' ? 'Reading…' : 'Waiting', cls: styles.chipGrey };
  else if (r.read === 'failed') chip = { label: r.playerId ? 'Picked' : 'Pick athlete', cls: r.playerId ? styles.chipGreen : styles.chipRed };
  else if (r.verdict === 'matched' && r.playerId === r.suggestedId) chip = { label: 'Name read', cls: styles.chipGreen };
  else if (r.verdict === 'check' && !r.confirmed) chip = { label: 'Check', cls: styles.chipAmber };
  else if (r.playerId) chip = { label: 'Picked', cls: styles.chipGreen };
  else chip = { label: 'Pick athlete', cls: styles.chipRed };

  let detail: React.ReactNode = null;
  if (r.sent) {
    if (r.done) detail = <>On {nameOf(r.playerId)}&rsquo;s Pitching report</>;
    else if (job?.status === 'error') detail = <span className={styles.red}>{job.error || 'Upload failed'}</span>;
    else if (job?.status === 'attaching') detail = <>Adding to the report…</>;
    else if (job?.status === 'uploading') detail = <>Uploading {job.progress}%</>;
    else detail = <>Waiting to upload…</>;
  } else if (r.read === 'failed') {
    detail = <span className={styles.red}>{r.error}</span>;
  } else if (r.read === 'read' && r.verdict === 'check' && !r.confirmed) {
    detail = <>The name looks like <strong>{nameOf(r.suggestedId)}</strong> but wasn&rsquo;t read clearly</>;
  } else if (r.read === 'read' && r.verdict === 'unknown' && !r.playerId) {
    detail = r.nameRead ? <>Read &ldquo;{r.nameRead}&rdquo; &mdash; no athlete with that name</> : <>No name could be read</>;
  }

  return (
    <li className={styles.item}>
      <div className={styles.thumb}>
        {r.thumb ? <img src={r.thumb} alt="" /> : <span className={styles.thumbBlank} aria-hidden="true">{busy ? '…' : '▶'}</span>}
      </div>
      <div className={styles.main}>
        <div className={styles.line}>
          <span className={styles.vtitle}>{r.title}</span>
          <span className={`${styles.chip} ${chip.cls}`}>{chip.label}</span>
        </div>
        <div className={styles.file}>{r.file.name}</div>
        {detail && <div className={styles.detail}>{detail}</div>}
        {r.warning && <div className={styles.warnSmall}>⚠ {r.warning}</div>}
      </div>
      <div className={styles.actions}>
        {!r.sent && !busy && (
          <>
            <select
              className={`${theme.field} ${styles.select}`}
              aria-label={`Athlete for ${r.file.name}`}
              value={r.playerId}
              onChange={(e) => onPick(e.target.value)}
            >
              <option value="">Pick athlete…</option>
              {athletes.map((a) => <option key={a.id} value={a.id}>{a.lastName}, {a.firstName}</option>)}
            </select>
            {r.verdict === 'check' && !r.confirmed && r.playerId && (
              <button type="button" className="btn btn-primary" onClick={onConfirm}>It&rsquo;s {nameOf(r.playerId).split(' ')[0] || 'them'}</button>
            )}
          </>
        )}
        {r.sent && job?.status === 'error' && (
          <button type="button" className="btn btn-outline" onClick={() => onRetry(job.id)}>Retry</button>
        )}
        {(!r.sent || r.done) && (
          <button type="button" className={styles.remove} aria-label={`Remove ${r.file.name}`} onClick={onRemove} disabled={busy && r.read === 'reading'}>
            ×
          </button>
        )}
      </div>
    </li>
  );
}
