'use client';

/* ─────────────────────────────────────────────────────────────────────────────
   BACKGROUND VIDEO UPLOAD QUEUE

   Report saving used to block on the video upload: the Save button went dark
   and the whole modal sat there until every clip reached Bunny. This inverts
   it — the report saves and closes immediately, and the clips attach to it
   afterwards while the coach carries on working.

   WHY THE QUEUE LIVES IN MEMORY AND IS NEVER PERSISTED
   ---------------------------------------------------
   A browser upload dies with the tab, and so does the File object behind it.
   Writing "pending" rows into the report would therefore create permanent
   zombies: after any refresh they could never finish and Retry would have
   nothing to retry from. So pending clips exist ONLY here, and the report on
   the server is always the truth about what actually landed. Refreshing
   mid-upload loses the upload — which is honest, because the upload really is
   gone — rather than leaving a spinner that lies forever.

   WHY UPLOADS RUN ONE AT A TIME
   -----------------------------
   Attaching is a read-modify-write of the report's content JSON (append to
   `videos[]`, append to `videoIds`). Two clips finishing together would both
   read the same content and the second write would clobber the first. Serial
   processing makes that race impossible. The upload itself is no longer on
   anybody's critical path, so the lost parallelism costs nothing.
   ─────────────────────────────────────────────────────────────────────────── */

import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
} from 'react';
import * as api from '@/lib/api';
import { confirmVideoQuality } from '@/lib/video-resolution';

export type UploadJobStatus = 'queued' | 'uploading' | 'attaching' | 'done' | 'error';

export interface UploadJob {
  id: string;
  /** Kept in memory so Retry has something to retry with. */
  file: File;
  playerId: string;
  /** Final video title, including any " - Angle N" suffix. */
  title: string;
  /** Video category — the report type it was uploaded under. */
  category: string;
  /** The report this clip attaches to once it lands. */
  reportId: string;
  section: 'swing' | 'decision';
  /** A HitTrax video: its capture + the CSV rows (#) it joins, in order --
   *  Data -> Player Data lists the video beside each of those swings. */
  hittrax?: { captureId: string; rows: number[]; starts?: number[] };
  status: UploadJobStatus;
  /** 0-100. Only meaningful while `uploading`. */
  progress: number;
  error?: string;
}

/** What a caller hands in — the queue assigns id/status/progress itself. */
export type NewUploadJob = Omit<UploadJob, 'id' | 'status' | 'progress' | 'error'>;

interface UploadQueueValue {
  jobs: UploadJob[];
  /** Jobs still in flight — what the "still uploading?" guards check. */
  activeCount: number;
  /** Resolves false when nothing was added (empty, or the coach cancelled
   *  the below-720p warning). Callers may ignore it. */
  enqueue: (jobs: NewUploadJob[]) => Promise<boolean>;
  retry: (jobId: string) => void;
  dismiss: (jobId: string) => void;
  /** Jobs belonging to one report, for the placeholder cards. */
  jobsForReport: (reportId: string | null | undefined) => UploadJob[];
}

const UploadQueueContext = createContext<UploadQueueValue | null>(null);

/** Fired after a clip successfully attaches, so open profile views can refetch. */
export const VIDEO_ATTACHED_EVENT = 'pdapp:video-attached';

export function UploadQueueProvider({ children }: { children: React.ReactNode }) {
  const [jobs, setJobs] = useState<UploadJob[]>([]);
  /* The worker reads jobs through a ref so the loop isn't re-created on every
     progress tick — a setState-per-percent would otherwise restart it. */
  const jobsRef = useRef<UploadJob[]>([]);
  const runningRef = useRef(false);
  jobsRef.current = jobs;

  const patch = useCallback((id: string, next: Partial<UploadJob>) => {
    setJobs(prev => prev.map(j => (j.id === id ? { ...j, ...next } : j)));
  }, []);

  /**
   * Append one finished upload to its report.
   *
   * Re-reads the report immediately before writing: the coach may have edited
   * it between save and upload completion, and this must not stamp a stale
   * copy back over their changes.
   */
  const attach = useCallback(async (job: UploadJob, video: api.Video) => {
    /* Server-side append. This used to read the report here and write the
       whole content back, which could stamp a stale copy over anything
       saved in between -- notes typed while clips were still uploading.
       The server skips a clip that is already attached, so a retry of an
       attach that actually succeeded stays harmless. */
    await api.attachReportVideo(job.reportId, {
      id: video.id,
      name: job.file.name,
      size: job.file.size,
      url: video.originalUrl || undefined,
      section: job.section,
      ...(job.hittrax ? { hittrax: job.hittrax } : {}),
    });
  }, []);

  /* ── The worker ──

     DO NOT turn this back into an effect that depends on `jobs` and cancels
     its in-flight work on cleanup. That is what the first version did, and
     it cancelled itself: the job's own `patch(status: "uploading")` changes
     `jobs`, which re-runs the effect, which runs the previous cleanup and
     flips `cancelled` on the closure still awaiting the upload. The bytes
     landed, the Video row was created, and then the handler returned early —
     so the clip never attached to its report, the card sat at 0% forever,
     and the "still uploading" guard never released.

     Instead the pump is a plain loop that reads the CURRENT jobs from a ref
     and runs until the queue drains. Nothing about it is tied to a render. */
  const pump = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    try {
      for (;;) {
        const next = jobsRef.current.find(j => j.status === 'queued');
        if (!next) break;

        try {
          patch(next.id, { status: 'uploading', progress: 0, error: undefined });
          const video = await api.uploadVideo(
            next.file, next.playerId, next.title, next.category, undefined,
            (pct: number) => patch(next.id, { progress: Math.round(pct) }),
          );

          patch(next.id, { status: 'attaching', progress: 100 });
          await attach(next, video);

          patch(next.id, { status: 'done', progress: 100 });
          /* Tell any open profile view to refetch so the real card replaces
             the placeholder without a manual refresh. */
          window.dispatchEvent(new CustomEvent(VIDEO_ATTACHED_EVENT, {
            detail: { reportId: next.reportId, playerId: next.playerId, videoId: video.id },
          }));
          /* Leave the finished card up briefly so the coach sees it land,
             then drop it — the real video card has replaced it by then. */
          const doneId = next.id;
          setTimeout(() => setJobs(prev => prev.filter(j => j.id !== doneId)), 2500);
        } catch (err: any) {
          /* Failing one clip must not stall the queue — mark it and move on
             to the next. The card offers Retry. */
          patch(next.id, { status: 'error', error: err?.message || 'Upload failed' });
        }
      }
    } finally {
      runningRef.current = false;
    }
  }, [patch, attach]);

  /* Kick the pump whenever something is waiting. Keyed on the COUNT of queued
     jobs, not on `jobs` itself, so a progress tick cannot restart it. */
  const queuedCount = jobs.filter(j => j.status === 'queued').length;
  useEffect(() => {
    if (queuedCount > 0) void pump();
  }, [queuedCount, pump]);
  const enqueue = useCallback(async (incoming: NewUploadJob[]): Promise<boolean> => {
    if (incoming.length === 0) return false;
    /* Warn before a clip below 720p goes up (lib/video-resolution.ts).
       Cancel = nothing from this pick is uploaded. */
    if (!(await confirmVideoQuality(incoming.map(j => j.file)))) return false;
    setJobs(prev => [
      ...prev,
      ...incoming.map((j, i) => ({
        ...j,
        id: `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 8)}`,
        status: 'queued' as const,
        progress: 0,
      })),
    ]);
    return true;
  }, []);

  const retry = useCallback((jobId: string) => {
    patch(jobId, { status: 'queued', progress: 0, error: undefined });
  }, [patch]);

  const dismiss = useCallback((jobId: string) => {
    setJobs(prev => prev.filter(j => j.id !== jobId));
  }, []);

  const jobsForReport = useCallback(
    (reportId: string | null | undefined) =>
      (reportId ? jobsRef.current.filter(j => j.reportId === reportId) : []),
    [],
  );

  /* Anything not finished counts as active — an errored job is NOT active
     (it will never finish on its own, so it must not block a close). */
  const activeCount = jobs.filter(
    j => j.status === 'queued' || j.status === 'uploading' || j.status === 'attaching',
  ).length;

  /* Tab close. The browser hard-blocks custom wording here — Chrome shows its
     own "Leave site?" text no matter what string we return — so this only
     guarantees a prompt appears, not what it says. The wording we DO control
     lives on the in-app close dialog. */
  useEffect(() => {
    if (activeCount === 0) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
      return '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [activeCount]);

  const value = useMemo<UploadQueueValue>(
    () => ({ jobs, activeCount, enqueue, retry, dismiss, jobsForReport }),
    [jobs, activeCount, enqueue, retry, dismiss, jobsForReport],
  );

  return (
    <UploadQueueContext.Provider value={value}>
      {children}
    </UploadQueueContext.Provider>
  );
}

/**
 * Queue handle.
 *
 * Returns a no-op queue when no provider is mounted rather than throwing, so a
 * component can use it without every test/story having to wrap itself.
 */
export function useUploadQueue(): UploadQueueValue {
  const ctx = useContext(UploadQueueContext);
  return ctx ?? {
    jobs: [],
    activeCount: 0,
    enqueue: async () => false,
    retry: () => {},
    dismiss: () => {},
    jobsForReport: () => [],
  };
}

/**
 * Re-run a callback whenever a clip finishes attaching.
 *
 * Profile views use this to refetch so the real video card replaces the
 * placeholder on its own.
 */
export function useVideoAttachedListener(onAttached: () => void) {
  const cbRef = useRef(onAttached);
  cbRef.current = onAttached;
  useEffect(() => {
    const handler = () => cbRef.current();
    window.addEventListener(VIDEO_ATTACHED_EVENT, handler);
    return () => window.removeEventListener(VIDEO_ATTACHED_EVENT, handler);
  }, []);
}

/* ═══════════════════════════════════════════════════════════════════════════
   PENDING VIDEO CARDS

   Dropped into a report's video section so a clip that is still uploading
   occupies the same slot its finished card will. Uploading shows a progress
   ring; a failure turns the same tile into Failed + Retry rather than the clip
   silently vanishing, which is what the old blocking save did.
   ═══════════════════════════════════════════════════════════════════════════ */
/* One keyframe, injected once — the indeterminate ring needs it, and a CSS
   module would be a whole extra file for three lines. */
const SPIN_KEYFRAMES = `@keyframes pdapp-spin { to { transform: rotate(360deg); } }`;

export function PendingVideoCards({ reportId, tag }: {
  reportId: string | null | undefined;
  /** Category chip text, matching the finished cards around it. */
  tag?: string;
}) {
  const { jobs, retry, dismiss } = useUploadQueue();
  const mine = reportId ? jobs.filter(j => j.reportId === reportId) : [];
  if (mine.length === 0) return null;

  return (
    <>
      <style>{SPIN_KEYFRAMES}</style>
      {mine.map(job => {
        const failed = job.status === 'error';
        const done = job.status === 'done';
        /* Before the first progress event there is no honest number to
           show, and a confident "0%" is indistinguishable from a stalled
           upload — exactly the confusion this card exists to prevent. */
        const indeterminate = !failed && !done && job.progress === 0;
        const label = failed ? 'Upload failed'
          : done ? 'Uploaded'
          : job.status === 'attaching' ? 'Finishing…'
          : job.status === 'uploading' ? (indeterminate ? 'Uploading…' : `${job.progress}%`)
          : 'Queued';
        return (
          <div
            key={job.id}
            style={{
              position: 'relative',
              aspectRatio: '16 / 10',
              borderRadius: 10,
              border: `1px solid ${failed ? 'rgba(179,48,60,0.55)' : 'var(--border)'}`,
              background: 'rgba(127,127,127,0.06)',
              display: 'flex', flexDirection: 'column',
              alignItems: 'center', justifyContent: 'center',
              gap: 7, padding: 10, textAlign: 'center', overflow: 'hidden',
            }}
          >
            {tag && (
              <span style={{
                position: 'absolute', top: 7, left: 8,
                fontSize: 8, fontWeight: 700, letterSpacing: '0.1em',
                color: 'var(--text-muted)',
              }}>{tag}</span>
            )}

            {!failed && !done && (
              /* Progress ring — conic-gradient rather than SVG so the whole
                 indicator is one element that can't drift out of sync. */
              <div style={{
                width: 34, height: 34, borderRadius: '50%',
                background: indeterminate
                  ? `conic-gradient(var(--text) 0deg 90deg, rgba(127,127,127,0.22) 90deg 360deg)`
                  : `conic-gradient(var(--text) ${job.progress * 3.6}deg, rgba(127,127,127,0.22) 0deg)`,
                animation: indeterminate ? 'pdapp-spin 1s linear infinite' : undefined,
                display: 'grid', placeItems: 'center',
              }}>
                <div style={{
                  width: 25, height: 25, borderRadius: '50%',
                  background: 'var(--bg, #0e1116)',
                }} />
              </div>
            )}
            {done && <span style={{ fontSize: 22, lineHeight: 1 }}>✓</span>}
            {failed && <span style={{ fontSize: 20, lineHeight: 1 }}>⚠</span>}

            <span style={{
              fontSize: 10, fontWeight: 700, color: failed ? '#b3303c' : 'var(--text-secondary)',
            }}>{label}</span>

            <span style={{
              fontSize: 9, color: 'var(--text-muted)', maxWidth: '100%',
              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
            }}>{job.file.name}</span>

            {failed && (
              <span style={{ display: 'inline-flex', gap: 5, marginTop: 2 }}>
                <button
                  type="button"
                  onClick={() => retry(job.id)}
                  style={{
                    fontSize: 10, fontWeight: 700, padding: '3px 9px', borderRadius: 6,
                    cursor: 'pointer', border: '1px solid var(--text)',
                    background: 'var(--text)', color: 'var(--bg, #0e1116)',
                  }}
                >Retry</button>
                <button
                  type="button"
                  onClick={() => dismiss(job.id)}
                  style={{
                    fontSize: 10, fontWeight: 700, padding: '3px 9px', borderRadius: 6,
                    cursor: 'pointer', border: '1px solid var(--border)',
                    background: 'transparent', color: 'var(--text-muted)',
                  }}
                >Discard</button>
              </span>
            )}
          </div>
        );
      })}
    </>
  );
}
