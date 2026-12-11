'use client';

/**
 * VideoBundleModal — full-screen grid viewer for a multi-angle bundle.
 *
 * Modes:
 *   • Synced (default) — every angle plays in lockstep via a single
 *     master control bar (Play/Pause + frame-step + speed presets +
 *     speed slider). Drift-corrected every 250 ms.
 *   • Unsynced — each pane gets its own VideoControlBar; coaches can
 *     play, scrub, frame-step, and dial in slow-mo independently.
 *
 * Additional controls (work in either mode):
 *   • Record — captures the composite grid + mic audio and uploads
 *     it as a Coach Review clip under the player. Mirrors the
 *     VideoPlayerModal flow.
 *   • Compare — adds a second pane that duplicates the first angle
 *     so the coach can A/B the same angle at different timestamps.
 */

import { rem } from '@/lib/rem';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { splitVideoTitle, normalizeVideoTitle, formatCategoryLabel } from '@/lib/video-titles';
import { VideoControlBar } from '../PlaybackSpeedControl';
import { VideoStopwatch } from '../VideoStopwatch';
import { VideoDrawingOverlay } from '../VideoDrawingOverlay';
import { getVideoCategoryColors } from '@/lib/training-colors';
import styles from './VideoBundleModal.module.css';
import { useAuth } from '@/lib/auth-context';
import * as api from '@/lib/api';
import type { Player, Video, MlbPlayer } from '@/lib/api';
import { tzOpt } from '@/lib/academy';

/* ── Viewer constants + icons ── */

/** Frame step: 1/30 s (≈ one frame of most baseball video; 60 fps clips
 *  step two frames per press). Same as VideoControlBar. */
const FRAME_SEC = 1 / 30;
const SPEED_PRESETS = [1, 0.5, 0.25] as const;
const SPEED_MIN = 0.1;
const SPEED_MAX = 2;
const DRAW_COLORS = ['#ef4444', '#facc15', '#7eb6ff'] as const;

type FsDoc = Document & {
  webkitFullscreenElement?: Element | null;
  webkitFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => Promise<void> | void;
};
type FsEl = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
type IosVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void };

function escapeRe(x: string) {
  return x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const svgProps = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
  focusable: false,
};

const Icon = {
  play: <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M7 4.8v14.4a1 1 0 0 0 1.52.85l11.2-7.2a1 1 0 0 0 0-1.7L8.52 3.95A1 1 0 0 0 7 4.8z" /></svg>,
  pause: <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><rect x="6" y="4.5" width="4.2" height="15" rx="1.3" /><rect x="13.8" y="4.5" width="4.2" height="15" rx="1.3" /></svg>,
  stepBack: <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><rect x="4.5" y="5" width="2.6" height="14" rx="1" /><path d="M19.5 6v12a.9.9 0 0 1-1.4.75L9.6 12.75a.9.9 0 0 1 0-1.5l8.5-6A.9.9 0 0 1 19.5 6z" /></svg>,
  stepFwd: <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><rect x="16.9" y="5" width="2.6" height="14" rx="1" /><path d="M4.5 6v12a.9.9 0 0 0 1.4.75l8.5-6a.9.9 0 0 0 0-1.5l-8.5-6A.9.9 0 0 0 4.5 6z" /></svg>,
  download: <svg {...svgProps}><path d="M12 4v11" /><path d="m7 10.5 5 5 5-5" /><path d="M5 20h14" /></svg>,
  expand: <svg {...svgProps}><path d="M4 9V4h5" /><path d="M20 9V4h-5" /><path d="M4 15v5h5" /><path d="M20 15v5h-5" /></svg>,
  collapse: <svg {...svgProps}><path d="M9 4v5H4" /><path d="M15 4v5h5" /><path d="M9 20v-5H4" /><path d="M15 20v-5h5" /></svg>,
  close: <svg {...svgProps}><path d="M6 6l12 12" /><path d="M18 6 6 18" /></svg>,
  eye: <svg {...svgProps}><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>,
  eyeOff: <svg {...svgProps}><path d="M9.9 5.2A10.6 10.6 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-2.6 3.5" /><path d="M6.6 6.6A16.6 16.6 0 0 0 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /><path d="M3 3l18 18" /></svg>,
  sliders: <svg {...svgProps}><path d="M4 7h10" /><path d="M18 7h2" /><circle cx="16" cy="7" r="2" /><path d="M4 17h3" /><path d="M11 17h9" /><circle cx="9" cy="17" r="2" /></svg>,
  mic: <svg {...svgProps}><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0" /><path d="M12 18v3" /></svg>,
  compare: <svg {...svgProps} width="15" height="15"><rect x="3" y="5" width="8" height="14" rx="1.5" /><rect x="13" y="5" width="8" height="14" rx="1.5" /></svg>,
};

const DRAW_TOOLS = [
  { key: 'circle', label: 'Circle', svg: <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><circle cx="6" cy="6" r="4.2" /></svg> },
  { key: 'line', label: 'Line', svg: <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><line x1="2" y1="10" x2="10" y2="2" /></svg> },
  { key: 'arrow', label: 'Arrow', svg: <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><line x1="2" y1="10" x2="9" y2="3" /><polyline points="5,2 9,2 9,6" /></svg> },
  { key: 'freehand', label: 'Freehand', svg: <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M2 9 Q4 5 6 6 T10 3" /></svg> },
] as const;

interface BundleVideo {
  id: string;
  title: string;
  category: string;
  createdAt: string;
  originalUrl?: string | null;
}

/** Lightweight shape of a player report — accepted by the modal's
 *  Attach-to-Report dropdown in the Save preview. Matches the
 *  `ReportSummary` shape callers already have on hand without
 *  pulling in the full helpers typings. */
export interface AttachableReport {
  id: string;
  reportType: string;
  title?: string | null;
  createdAt: string;
  content?: string | null;
}

interface VideoBundleModalProps {
  videos: BundleVideo[];
  label: string;
  onClose: () => void;
  /** Player ID — required for the Record button to upload the
   *  resulting Coach Review clip. Falsy → Record button hides. */
  playerId?: string;
  /** Category stamp for the uploaded narration clip. Defaults to the
   *  first video's category. */
  recordingCategory?: string;
  /** Fires after a Coach Review clip is successfully uploaded so the
   *  parent tab can refetch its video list and surface the new clip
   *  in the gallery immediately. Without this the recorded clip
   *  stays invisible until the user reloads. */
  onUploaded?: () => void;
  /** Reports the coach can optionally attach the new Coach Review
   *  clip to. When attached, the clip's video ID gets persisted into
   *  the report's content blob under `coachReviewVideoIds` so the
   *  matching tab can surface it in a per-report Coach Reviews
   *  panel. Empty / omitted → the attach UI hides and the clip
   *  saves only into the global gallery. */
  reports?: AttachableReport[];
  /** Start playing as soon as the viewer opens (the click that opened it
   *  counts as the user gesture, so sound is allowed). */
  autoPlay?: boolean;
}

type RecordState = 'idle' | 'starting' | 'recording' | 'uploading' | 'saved' | 'error';

export function VideoBundleModal({
  videos, label, onClose, playerId, recordingCategory, onUploaded, reports, autoPlay = false,
}: VideoBundleModalProps) {
  /* Coaches get the annotation (drawing) tools; players get playback only.
     Gating the modal's Draw toolbar is sufficient because the per-pane
     VideoDrawingOverlay is fully controlled by `drawingTool` (externalTool +
     hideToolbar), and it's inert (pointerEvents:none) whenever no tool is
     selected — which is always the case for players once the picker is gone. */
  const { isCoach } = useAuth();

  /* Download the primary (first) angle. Blob-fetch forces a Save (works
     cross-origin when Bunny sends CORS); falls back to a direct anchor.
     This is the download entry point inside the open player — the only one
     on mobile, where the per-thumbnail button is hidden. Both roles. */
  const handleDownloadPrimary = useCallback(async () => {
    const primary = videos[0];
    const url = primary?.originalUrl;
    if (!url) return;
    const safe = (primary.title || 'video').replace(/[^\w.-]+/g, '_') || 'video';
    /* blob: URLs (a just-recorded, not-yet-saved clip) carry no extension —
       take it from the recording's type instead. */
    let ext = url.startsWith('blob:') ? 'webm' : (url.split('?')[0].split('.').pop() || 'mp4').slice(0, 5);
    let filename = `${safe}.${ext}`;
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error('fetch failed');
      const blob = await res.blob();
      if (url.startsWith('blob:')) {
        ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
        filename = `${safe}.${ext}`;
      }
      const obj = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = obj; a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(obj), 1000);
    } catch {
      const a = document.createElement('a');
      a.href = url; a.download = filename; a.target = '_blank'; a.rel = 'noopener';
      document.body.appendChild(a); a.click(); a.remove();
    }
  }, [videos]);
  /* The viewer is a dark "cinema" surface in every theme — see
     VideoBundleModal.module.css, which also scopes the dark colour
     variables so everything inside (Compare picker, per-angle bars,
     the stopwatch) reads dark too. */
  const previewBackdrop = 'rgba(0, 0, 0, 0.86)';
  const previewCardBg = 'rgba(15, 18, 22, 0.95)';
  const previewCardTextColor = 'var(--text-bright)';

  const [synced, setSynced] = useState(true);
  const [compareOn, setCompareOn] = useState(false);
  const [recordState, setRecordState] = useState<RecordState>('idle');
  const [recordError, setRecordError] = useState<string | null>(null);

  /* Master scrubber state — tracked off the first video's currentTime.
     Updates live via the `timeupdate` listener wired below. */
  const [masterTime, setMasterTime] = useState(0);
  const [masterDuration, setMasterDuration] = useState(0);

  /* Hidden-pane set — indexes the coach has eye-toggled out of view.
     Hidden panes appear in the "Hidden" chip strip with click-to-restore. */
  const [hiddenIdx, setHiddenIdx] = useState<Set<number>>(new Set());
  const [compareHidden, setCompareHidden] = useState(false);

  /* Compare picker state — when `compareSrc` is null, the compare
     pane renders the picker UI. Once a video is chosen, the pane
     plays it (Change button reverts to the picker). */
  type CompareSrc = { url: string; label: string };
  const [compareSrc, setCompareSrc] = useState<CompareSrc | null>(null);
  const [picker, setPicker] = useState<{
    position: string;
    athleteId: string;
    library: '' | 'mlb' | 'drills';
  }>({ position: '', athleteId: '', library: '' });
  const [athletes, setAthletes] = useState<Player[]>([]);
  const [athleteVideos, setAthleteVideos] = useState<Video[]>([]);
  const [athletesLoading, setAthletesLoading] = useState(false);
  const [athleteVideosLoading, setAthleteVideosLoading] = useState(false);
  /* MLB study-clip library — hydrated lazily the first time the coach
     opens the "Major League Video" source in the Compare picker. Each
     MlbPlayer carries its `videos` array inline, so one fetch fills
     the whole browse grid. */
  const [mlbPlayers, setMlbPlayers] = useState<MlbPlayer[]>([]);
  const [mlbLoading, setMlbLoading] = useState(false);
  const [mlbLoaded, setMlbLoaded] = useState(false);

  /* Refs for every <video> in the grid — index by videos array index.
     The first ref doubles as the "master" in synced mode; the rest
     follow its state changes via the propagation effects below. */
  const videoRefs = useRef<(HTMLVideoElement | null)[]>([]);
  /* Compare-pane ref (duplicate of the first angle when Compare is on). */
  const compareVideoRef = useRef<HTMLVideoElement | null>(null);

  /* Drawing-canvas refs per pane — `VideoDrawingOverlay.onCanvasReady`
     pushes its <canvas> here so the recording composite (and any
     downstream snapshotting) can layer the coach's annotations on
     top of the matching video frame. Index matches `videoRefs`. */
  const drawingCanvasRefs = useRef<(HTMLCanvasElement | null)[]>([]);
  const compareDrawingCanvasRef = useRef<HTMLCanvasElement | null>(null);

  /* Per-pane Clear-strokes handles. The global "Clear All" button
     at the bottom toolbar walks this array and fires each one to
     purge every visible annotation in one click. */
  const drawingClearFnsRef = useRef<(() => void)[]>([]);
  const compareDrawingClearFnRef = useRef<(() => void) | null>(null);

  /* Drawing tool + color are lifted to the modal level so the
     bottom-toolbar picker controls ALL panes' overlays at once.
     Replaces the previous per-pane top-left tool palettes. */
  type DrawingTool = 'circle' | 'line' | 'arrow' | 'freehand' | null;
  type DrawingColor = '#ef4444' | '#facc15' | '#7eb6ff';
  const [drawingTool, setDrawingTool] = useState<DrawingTool>(null);
  const [drawingColor, setDrawingColor] = useState<DrawingColor>('#facc15');

  /* While the user is actively dragging the master scrubber thumb,
     `timeupdate` fires from the video element are ignored so the
     thumb doesn't fight the cursor. Set true on pointerdown / input
     and cleared on pointerup / blur. */
  const scrubbingRef = useRef(false);

  /* Recording infrastructure — same shape as VideoPlayerModal. */
  const compositeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const rafRef = useRef<number | null>(null);
  const audioStreamRef = useRef<MediaStream | null>(null);
  const recordingStartRef = useRef<number>(0);

  /* Pending clip — set after Stop. Triggers the 3-option preview
     overlay (Save to Profile / Restart / Discard). When null, the
     preview is hidden. `previewUrl` is an object-URL the preview
     <video> plays back so the coach can review the take. */
  const [pendingClip, setPendingClip] = useState<{
    blob: Blob;
    previewUrl: string;
    durationSec: number;
    mime: string;
  } | null>(null);
  /* Ref to the pending-clip preview <video> so the Save panel's
     stopwatch can time the just-recorded take. */
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);

  /* Selected report ID to attach the Coach Review to on Save.
     '' = attach to no report (clip lives only in the global
     gallery — the existing behavior). The dropdown only renders
     when the modal was passed a non-empty `reports` array. */
  const [attachReportId, setAttachReportId] = useState<string>('');

  /* Filter the report list to ONLY those matching the recording
     category. Coach-spec: a Hitting video's report-attach picker
     should only offer Hitting reports, a Pitching video should
     only offer Pitching reports, and so on — even when the parent
     hands over every report on the athlete. The first video's
     `category` (or the explicit `recordingCategory` override) is
     the reference; report.reportType uses the same conventions
     ('HITTING', 'PITCHING', 'CATCHING', 'INFIELD', 'OUTFIELD',
     'STRENGTH'). If the category is empty (rare — most galleries
     pass it explicitly), no filtering applies. If filtered to
     zero matches, the dropdown auto-hides (per the
     `reportsFiltered && reportsFiltered.length > 0` guard
     below), and the coach saves to the gallery only. */
  const targetReportType = (recordingCategory || videos[0]?.category || '').toUpperCase();
  const reportsFiltered = (!reports || !targetReportType)
    ? reports
    : reports.filter((r) => (r.reportType || '').toUpperCase() === targetReportType);

  /* Sync mode entering/exiting — pause everything on transition so
     the master controls don't fight the natives. */
  useEffect(() => {
    const els = [
      ...videoRefs.current.filter((el): el is HTMLVideoElement => !!el),
      ...(compareVideoRef.current ? [compareVideoRef.current] : []),
    ];
    if (synced) {
      /* Entering synced mode — pause all, zero them out so the master
         play starts every angle at frame 0. Mute all but the first to
         avoid cacophony. */
      for (let i = 0; i < els.length; i++) {
        els[i].pause();
        try { els[i].currentTime = 0; } catch { /* ignore */ }
        els[i].muted = i !== 0;
      }
    } else {
      /* Exiting synced — pause; let each pane run its own controls. */
      for (const el of els) {
        el.pause();
        el.muted = false;
      }
    }
  }, [synced, compareOn]);

  /* Propagate master-video events to every follower in synced mode.
     Listening on the master <video> means the existing VideoControlBar
     drives ALL videos via this fan-out without modification to the
     control-bar component. */
  useEffect(() => {
    if (!synced) return;
    const master = videoRefs.current[0];
    if (!master) return;

    const followers = (): HTMLVideoElement[] => {
      const arr: HTMLVideoElement[] = [];
      for (let i = 1; i < videoRefs.current.length; i++) {
        const el = videoRefs.current[i];
        if (el) arr.push(el);
      }
      if (compareVideoRef.current) arr.push(compareVideoRef.current);
      return arr;
    };

    const onPlay = () => {
      for (const f of followers()) {
        if (f.paused) f.play().catch(() => undefined);
      }
    };
    const onPause = () => {
      for (const f of followers()) f.pause();
    };
    const onSeeked = () => {
      for (const f of followers()) {
        try { f.currentTime = master.currentTime; } catch { /* ignore */ }
      }
    };
    const onRateChange = () => {
      for (const f of followers()) {
        f.playbackRate = master.playbackRate;
      }
    };

    master.addEventListener('play', onPlay);
    master.addEventListener('pause', onPause);
    master.addEventListener('seeked', onSeeked);
    master.addEventListener('ratechange', onRateChange);

    /* Drift correction — runs continuously while synced even if not
       playing, so manual scrubs on the master pull every follower
       along even between explicit seeked events. */
    const drift = window.setInterval(() => {
      const followersNow = followers();
      for (const f of followersNow) {
        const d = f.currentTime - master.currentTime;
        if (Math.abs(d) > 0.08) {
          try { f.currentTime = master.currentTime; } catch { /* ignore */ }
        }
        if (f.playbackRate !== master.playbackRate) {
          f.playbackRate = master.playbackRate;
        }
      }
    }, 250);

    return () => {
      master.removeEventListener('play', onPlay);
      master.removeEventListener('pause', onPause);
      master.removeEventListener('seeked', onSeeked);
      master.removeEventListener('ratechange', onRateChange);
      window.clearInterval(drift);
    };
  }, [synced, compareOn, videos.length]);

  /* When a new compare video is picked in synced mode, snap it to
     the master's currentTime + playbackRate on `loadedmetadata` so
     it starts aligned with the bundle instead of jumping in at 0
     while the master is mid-play. Unsync mode skips this so each
     pane plays independently. */
  useEffect(() => {
    if (!compareSrc || !synced) return;
    const compare = compareVideoRef.current;
    const master = videoRefs.current[0];
    if (!compare || !master) return;
    const onMeta = () => {
      try { compare.currentTime = master.currentTime; } catch { /* ignore */ }
      compare.playbackRate = master.playbackRate;
      compare.muted = true; // synced — only the first angle is audible
    };
    compare.addEventListener('loadedmetadata', onMeta);
    return () => compare.removeEventListener('loadedmetadata', onMeta);
  }, [compareSrc, synced]);

  /* Master scrubber — track currentTime + duration off the first
     video.
     Subscribes to a wider net of events (loadedmetadata, durationchange,
     loadeddata, canplay, progress) because some sources (WebM files
     written by MediaRecorder, HLS streams, partially-buffered uploads)
     report `duration` as Infinity or a stale-small value at first and
     only resolve to the real length after additional data has loaded.
     The previous version only listened to loadedmetadata + durationchange,
     which let the scrubber's `max` get stuck at a small value while
     the video's actual playable range grew — that's what produced
     the "first 75 % of the bar is the first 3 seconds" symptom.
     A 500 ms polling interval is a safety net for browsers that
     don't fire durationchange when the real duration arrives. */
  useEffect(() => {
    const master = videoRefs.current[0];
    if (!master) return;

    const onTime = () => {
      /* Skip live updates while the user is dragging the scrubber —
         otherwise timeupdate (firing 4×/sec) overwrites the user's
         in-progress drag value with the video's current position,
         making the thumb fight the cursor. */
      if (scrubbingRef.current) return;
      setMasterTime(master.currentTime);
    };
    const readDuration = () => {
      const d = master.duration;
      if (Number.isFinite(d) && d > 0) {
        /* Always accept the latest finite duration — sources that
           probe the file gradually (HLS, WebM streamed) sometimes
           report a tiny "metadata-block" duration first and then
           update once more frames are decoded. Taking the latest
           value over `Math.max(prev, d)` lets the scrubber follow
           legitimate downward changes too (e.g. when a file is
           reloaded with a different source). */
        setMasterDuration(d);
      }
    };

    master.addEventListener('timeupdate', onTime);
    master.addEventListener('durationchange', readDuration);
    master.addEventListener('loadedmetadata', readDuration);
    master.addEventListener('loadeddata', readDuration);
    master.addEventListener('canplay', readDuration);
    master.addEventListener('progress', readDuration);
    readDuration();

    /* Safety-net poll — re-read duration every 500 ms while the
       modal is open. Cheap, and rescues us when none of the above
       events fire with the real value (rare but observed on some
       Chromium builds for files with broken metadata). */
    const pollId = window.setInterval(readDuration, 500);

    return () => {
      master.removeEventListener('timeupdate', onTime);
      master.removeEventListener('durationchange', readDuration);
      master.removeEventListener('loadedmetadata', readDuration);
      master.removeEventListener('loadeddata', readDuration);
      master.removeEventListener('canplay', readDuration);
      master.removeEventListener('progress', readDuration);
      window.clearInterval(pollId);
    };
    /* `compareOn` removed from deps — the master is always
       videoRefs.current[0] regardless, and re-running this effect
       on compareOn toggle would briefly drop listeners during the
       reattach window. */
  }, [videos.length]);

  /* Athletes list — lazily fetched the first time the Compare picker
     opens. `position` filter is applied client-side because the API
     returns the full string ("OF,P", "INF,3B") and the picker wants
     a simple "match any" filter against the umbrella codes. */
  useEffect(() => {
    if (!compareOn || athletes.length > 0 || athletesLoading) return;
    setAthletesLoading(true);
    api.getPlayers()
      .then((list) => setAthletes(Array.isArray(list) ? list : []))
      .catch(() => setAthletes([]))
      .finally(() => setAthletesLoading(false));
  }, [compareOn, athletes.length, athletesLoading]);

  /* Athlete's videos — fetched on athlete select. Cleared when the
     athlete dropdown changes back to "All / None". */
  useEffect(() => {
    if (!picker.athleteId) { setAthleteVideos([]); return; }
    setAthleteVideosLoading(true);
    api.getPlayerVideos(picker.athleteId)
      .then((list) => setAthleteVideos(Array.isArray(list) ? list : []))
      .catch(() => setAthleteVideos([]))
      .finally(() => setAthleteVideosLoading(false));
  }, [picker.athleteId]);

  /* MLB clips — fetched once when the coach first opens the Major
     League Video library in the Compare picker. Cached for the rest
     of the session via `mlbLoaded`. */
  useEffect(() => {
    if (!compareOn || picker.library !== 'mlb' || mlbLoaded || mlbLoading) return;
    setMlbLoading(true);
    api.getMlbPlayers()
      .then((list) => { setMlbPlayers(Array.isArray(list) ? list : []); setMlbLoaded(true); })
      .catch(() => setMlbPlayers([]))
      .finally(() => setMlbLoading(false));
  }, [compareOn, picker.library, mlbLoaded, mlbLoading]);

  /* Athletes filtered client-side by the Position dropdown. */
  const filteredAthletes = useMemo(() => {
    if (!picker.position) return athletes;
    const wanted = picker.position.toUpperCase();
    return athletes.filter((a) => {
      const pos = (a.positions || '').toUpperCase();
      return pos.split(',').map((s) => s.trim()).includes(wanted);
    });
  }, [athletes, picker.position]);

  /* ── Recording (composite of every visible pane + mic audio) ───── */

  const drawCompositeFrame = useCallback(() => {
    const c = compositeCanvasRef.current;
    if (!c) {
      rafRef.current = requestAnimationFrame(drawCompositeFrame);
      return;
    }
    const ctx = c.getContext('2d');
    if (!ctx) return;

    /* WYSIWYG composite — mirror exactly what's visible on screen.
       Skip eye-hidden panes, skip Compare if hidden, use the SAME
       column layout the on-screen grid uses, draw camera-label
       chips onto each pane so the recording reads with the same
       chrome the coach saw while reviewing. */
    type Pane = {
      el: HTMLVideoElement;
      label: string;
      accent?: string;
      drawing?: HTMLCanvasElement | null;
    };
    const panes: Pane[] = [];
    for (let i = 0; i < videoRefs.current.length; i++) {
      if (hiddenIdx.has(i)) continue;
      const el = videoRefs.current[i];
      if (!el || el.readyState < 2) continue;
      const camera = splitVideoTitle(videos[i]?.title || '').cameraLabel || `Angle ${i + 1}`;
      panes.push({
        el,
        label: camera,
        drawing: drawingCanvasRefs.current[i] ?? null,
      });
    }
    if (compareOn && !compareHidden && compareVideoRef.current && compareVideoRef.current.readyState >= 2) {
      panes.push({
        el: compareVideoRef.current,
        label: compareSrc?.label || 'Compare',
        accent: 'rgba(126,182,255,0.55)',
        drawing: compareDrawingCanvasRef.current,
      });
    }

    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, c.width, c.height);

    if (panes.length > 0) {
      /* Identical column rule to the on-screen grid. */
      const gridCols =
        panes.length <= 1 ? 1
        : panes.length === 2 ? 2
        : panes.length <= 4 ? 2
        : 3;
      const rows = Math.ceil(panes.length / gridCols);
      const gap = 12;
      const cellW = (c.width - gap * (gridCols - 1)) / gridCols;
      const cellH = (c.height - gap * (rows - 1)) / rows;

      panes.forEach((p, i) => {
        const col = i % gridCols;
        const row = Math.floor(i / gridCols);
        const x = col * (cellW + gap);
        const y = row * (cellH + gap);

        /* Letterbox the video to preserve its aspect ratio inside
           the cell — matches `object-fit: contain` on the actual
           on-screen video element. */
        const v = p.el;
        const vw = v.videoWidth || 16;
        const vh = v.videoHeight || 9;
        const cellAspect = cellW / cellH;
        const vidAspect = vw / vh;
        let drawW = cellW;
        let drawH = cellH;
        if (vidAspect > cellAspect) {
          drawH = cellW / vidAspect;
        } else {
          drawW = cellH * vidAspect;
        }
        const dx = x + (cellW - drawW) / 2;
        const dy = y + (cellH - drawH) / 2;

        try {
          ctx.drawImage(v, dx, dy, drawW, drawH);
        } catch { /* ignore decode-not-ready */ }

        /* Drawing layer — coach annotations sit ABOVE the video
           frame in the composite, mirroring how they render on
           screen. Drawn in the same letterbox so a circle on a
           ball lines up pixel-for-pixel between live view and
           recording. */
        const dc = p.drawing;
        if (dc && dc.width > 0 && dc.height > 0) {
          try {
            ctx.drawImage(dc, dx, dy, drawW, drawH);
          } catch { /* ignore */ }
        }

        /* Subtle cell border. Accent color for the Compare pane. */
        ctx.strokeStyle = p.accent || 'rgba(255,255,255,0.10)';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x + 0.5, y + 0.5, cellW - 1, cellH - 1);

        /* Camera label badge — top-left of the cell. Matches the
           on-screen badge styling so the recording reads with the
           same UI chrome. */
        const padding = 8;
        const labelText = p.label;
        const labelFont = '700 14px system-ui, -apple-system, Helvetica, Arial, sans-serif';
        ctx.font = labelFont;
        const metrics = ctx.measureText(labelText);
        const labelW = Math.min(metrics.width + 16, cellW - 16);
        const labelH = 24;
        const lx = x + padding;
        const ly = y + padding;
        ctx.fillStyle = 'rgba(0,0,0,0.78)';
        ctx.beginPath();
        const rr = 6;
        // Rounded rect — no roundRect in older canvases, build manually.
        ctx.moveTo(lx + rr, ly);
        ctx.lineTo(lx + labelW - rr, ly);
        ctx.quadraticCurveTo(lx + labelW, ly, lx + labelW, ly + rr);
        ctx.lineTo(lx + labelW, ly + labelH - rr);
        ctx.quadraticCurveTo(lx + labelW, ly + labelH, lx + labelW - rr, ly + labelH);
        ctx.lineTo(lx + rr, ly + labelH);
        ctx.quadraticCurveTo(lx, ly + labelH, lx, ly + labelH - rr);
        ctx.lineTo(lx, ly + rr);
        ctx.quadraticCurveTo(lx, ly, lx + rr, ly);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = p.accent || 'rgba(255,255,255,0.18)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = '#fff';
        ctx.textBaseline = 'middle';
        ctx.fillText(labelText, lx + 8, ly + labelH / 2 + 1, labelW - 16);
      });
    }

    rafRef.current = requestAnimationFrame(drawCompositeFrame);
  }, [compareOn, compareHidden, compareSrc, hiddenIdx, videos]);

  const startRecording = useCallback(async () => {
    if (!playerId) return;
    setRecordError(null);
    setRecordState('starting');
    try {
      if (!compositeCanvasRef.current) {
        compositeCanvasRef.current = document.createElement('canvas');
      }
      const c = compositeCanvasRef.current;
      /* 16:9 composite. The grid is laid out by drawCompositeFrame. */
      c.width = 1280;
      c.height = 720;

      /* Mic narration — request mic at standard speech-recording
         specs. Echo cancellation + noise suppression on so the
         coach's voice over the playing video sources reads cleanly.
         If the user blocks the permission OR no audio device is
         attached, abort with a clear error rather than silently
         producing a video-only recording. */
      const audioStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      audioStreamRef.current = audioStream;
      const audioTracks = audioStream.getAudioTracks();
      if (audioTracks.length === 0 || !audioTracks[0].enabled) {
        throw new Error('No microphone detected — connect a mic and try again.');
      }

      drawCompositeFrame();

      const canvasStream = c.captureStream(30);
      const combined = new MediaStream([
        ...canvasStream.getVideoTracks(),
        /* Mic audio merged with the canvas video stream so the final
           recording carries the coach's voice over the silent video
           composite (the source videos' own audio is intentionally
           NOT captured — coach narration is the whole point). */
        ...audioTracks,
      ]);

      const mimeCandidates = [
        'video/webm;codecs=vp9,opus',
        'video/webm;codecs=vp8,opus',
        'video/webm',
      ];
      const mime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';

      chunksRef.current = [];
      const recorder = mime
        ? new MediaRecorder(combined, { mimeType: mime })
        : new MediaRecorder(combined);
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorder.onstop = () => {
        if (rafRef.current) cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
        audioStreamRef.current?.getTracks().forEach((t) => t.stop());
        audioStreamRef.current = null;
        canvasStream.getTracks().forEach((t) => t.stop());

        const blob = new Blob(chunksRef.current, { type: mime || 'video/webm' });
        chunksRef.current = [];
        if (!blob.size) {
          setRecordState('idle');
          return;
        }

        /* Stash the clip and pop the 3-option preview overlay. The
           upload is deferred until the coach picks Save to Profile.
           Restart drops it and rolls straight back into recording;
           Discard drops it and returns to idle. */
        const durationSec = Math.max(1, Math.round((Date.now() - recordingStartRef.current) / 1000));
        const previewUrl = URL.createObjectURL(blob);
        setPendingClip({ blob, previewUrl, durationSec, mime: mime || 'video/webm' });
        setRecordState('idle');
      };

      recorder.start(1000);
      recorderRef.current = recorder;
      recordingStartRef.current = Date.now();
      setRecordState('recording');
    } catch (err: any) {
      setRecordError(err?.message || 'Failed to start recording');
      setRecordState('error');
    }
  }, [playerId, recordingCategory, videos, label, drawCompositeFrame]);

  const stopRecording = useCallback(() => {
    const r = recorderRef.current;
    if (r && r.state !== 'inactive') r.stop();
  }, []);

  /* Pending-clip actions — fired from the 3-option preview overlay
     that pops after Stop. */
  const saveClip = useCallback(async () => {
    if (!pendingClip || !playerId) return;
    setRecordError(null);
    setRecordState('uploading');
    try {
      const ext = (pendingClip.mime || '').includes('mp4') ? 'mp4' : 'webm';
      const filename = `coach-narration-bundle-${Date.now()}.${ext}`;
      const file = new File([pendingClip.blob], filename, { type: pendingClip.mime });
      const cat = recordingCategory || videos[0]?.category || 'HITTING';
      const title = `Coach Review — ${label} — ${new Date().toLocaleDateString(undefined, tzOpt())}`;
      const uploaded = await api.uploadVideo(file, playerId, title, cat);

      /* If the coach picked a report from the Attach dropdown,
         persist the association into that report's content blob.
         `coachReviewVideoIds` is the canonical key the matching
         tab's per-report Coach Reviews panel reads from. Existing
         non-video keys on the report are preserved by merging onto
         the parsed content object. */
      if (attachReportId && reports) {
        const target = reports.find((r) => r.id === attachReportId);
        if (target) {
          let parsed: Record<string, any> = {};
          if (target.content) {
            try { parsed = JSON.parse(target.content) || {}; } catch { /* keep {} */ }
          }
          const prevIds: string[] = Array.isArray(parsed.coachReviewVideoIds)
            ? parsed.coachReviewVideoIds
            : [];
          const nextIds = prevIds.includes(uploaded.id)
            ? prevIds
            : [...prevIds, uploaded.id];
          parsed.coachReviewVideoIds = nextIds;
          try {
            await api.updateReport(attachReportId, {
              content: JSON.stringify(parsed),
            });
          } catch (err: any) {
            /* Non-fatal — the video did upload, the attach just
               failed. Surface a soft warning rather than aborting
               the whole flow. */
            console.error('Failed to attach Coach Review to report:', err);
            setRecordError('Saved to gallery, but attaching to the report failed.');
          }
        }
      }

      /* Free the preview blob URL — the upload's done and the
         pending preview is closing. */
      URL.revokeObjectURL(pendingClip.previewUrl);
      setPendingClip(null);
      setAttachReportId('');
      setRecordState('saved');
      /* Tell the parent tab to refetch so the new Coach Review
         surfaces in the gallery immediately (instead of waiting
         for a manual reload). */
      onUploaded?.();
      window.setTimeout(() => setRecordState('idle'), 2500);
    } catch (err: any) {
      console.error('Bundle recording upload failed:', err);
      setRecordError(err?.message || 'Upload failed');
      setRecordState('error');
    }
  }, [pendingClip, playerId, recordingCategory, videos, label, onUploaded, attachReportId, reports]);

  const discardClip = useCallback(() => {
    if (!pendingClip) return;
    URL.revokeObjectURL(pendingClip.previewUrl);
    setPendingClip(null);
    setRecordError(null);
    setRecordState('idle');
  }, [pendingClip]);

  const restartClip = useCallback(async () => {
    if (!pendingClip) return;
    URL.revokeObjectURL(pendingClip.previewUrl);
    setPendingClip(null);
    setRecordError(null);
    /* Small async beat before kicking off the next recording so the
       prior preview's media elements have a chance to tear down. */
    setRecordState('idle');
    await new Promise((r) => setTimeout(r, 60));
    await startRecording();
  }, [pendingClip, startRecording]);

  /* Cleanup on unmount — stop any active recording / audio stream
     and free the pending preview URL. The preview blob URL must be
     revoked or it leaks memory across opens. */
  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      audioStreamRef.current?.getTracks().forEach((t) => t.stop());
      const r = recorderRef.current;
      if (r && r.state !== 'inactive') {
        try { r.stop(); } catch { /* ignore */ }
      }
      if (pendingClip?.previewUrl) {
        URL.revokeObjectURL(pendingClip.previewUrl);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ── Cinema chrome: play state, speed, full screen, keys ── */

  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [speedOpen, setSpeedOpen] = useState(false);
  const speedRef = useRef<HTMLDivElement | null>(null);
  /* Each pane's video shape (width ÷ height) so its black frame hugs the
     video instead of leaving bars around it. Keyed by pane index or
     'compare'. */
  const [ratios, setRatios] = useState<Record<string, number>>({});
  const noteRatio = (key: string, el: HTMLVideoElement) => {
    const r = el.videoWidth && el.videoHeight ? el.videoWidth / el.videoHeight : 0;
    if (r) setRatios((prev) => (prev[key] === r ? prev : { ...prev, [key]: r }));
  };

  /* Mirror the master video's play / speed state into the dock. */
  useEffect(() => {
    const m = videoRefs.current[0];
    if (!m) return;
    const sync = () => {
      setPlaying(!m.paused && !m.ended);
      setRate(m.playbackRate || 1);
    };
    const evs = ['play', 'pause', 'ended', 'ratechange'] as const;
    evs.forEach((ev) => m.addEventListener(ev, sync));
    sync();
    return () => evs.forEach((ev) => m.removeEventListener(ev, sync));
  }, [videos.length, synced, hiddenIdx]);

  /* Close the speed menu on a click anywhere else. */
  useEffect(() => {
    if (!speedOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!speedRef.current?.contains(e.target as Node)) setSpeedOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [speedOpen]);

  const togglePlay = useCallback(() => {
    const m = videoRefs.current[0];
    if (!m) return;
    if (m.paused || m.ended) m.play().catch(() => undefined);
    else m.pause();
  }, []);

  /* autoPlay: start the main angle once it has mounted. In synced mode the
     master's `play` event fans out to the other angles. */
  useEffect(() => {
    if (!autoPlay) return;
    let tries = 0;
    let timer = 0;
    const go = () => {
      const m = videoRefs.current[0];
      if (m) { m.play().catch(() => undefined); return; }
      if (++tries < 20) timer = window.setTimeout(go, 50);
    };
    go();
    return () => window.clearTimeout(timer);
  }, [autoPlay]);

  const stepFrame = useCallback((dir: 1 | -1) => {
    const m = videoRefs.current[0];
    if (!m) return;
    if (!m.paused) m.pause();
    const t = m.currentTime + dir * FRAME_SEC;
    try { m.currentTime = Math.max(0, Math.min(m.duration || t, t)); } catch { /* not seekable yet */ }
  }, []);

  /* Followers pick the new rate up through the master's `ratechange`. */
  const setSpeed = useCallback((s: number, autoplay = false) => {
    const m = videoRefs.current[0];
    if (!m) return;
    m.playbackRate = s;
    setRate(s);
    if (autoplay && m.paused) m.play().catch(() => undefined);
  }, []);

  /* Grid columns — counts only VISIBLE panes (eye-hidden ones don't
     contribute to the column math so the layout doesn't get stuck
     in 3-col when half the panes are hidden). */
  const visibleMainCount = videos.length - hiddenIdx.size;
  const visibleCompare = compareOn && !compareHidden ? 1 : 0;
  const baseCount = visibleMainCount + visibleCompare;
  const cols =
    baseCount <= 1 ? 1
    : baseCount === 2 ? 2
    : baseCount <= 4 ? 2
    : 3;

  /* Full screen: the whole viewer (videos, drawings, controls) goes full
     screen where the browser allows it. iPhone has no element full screen,
     so a single video opens in the phone's own full-screen player, and
     anything else fills the window instead. */
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [nativeFull, setNativeFull] = useState(false);
  const [pseudoFull, setPseudoFull] = useState(false);
  const isFull = nativeFull || pseudoFull;

  useEffect(() => {
    const d = document as FsDoc;
    const onChange = () => {
      const on = !!(d.fullscreenElement || d.webkitFullscreenElement);
      setNativeFull(on);
      if (on) setPseudoFull(false);
    };
    document.addEventListener('fullscreenchange', onChange);
    document.addEventListener('webkitfullscreenchange', onChange);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      document.removeEventListener('webkitfullscreenchange', onChange);
    };
  }, []);

  const exitNativeFull = useCallback(async () => {
    const d = document as FsDoc;
    try {
      if (d.exitFullscreen) await d.exitFullscreen();
      else await d.webkitExitFullscreen?.();
    } catch { /* already out */ }
  }, []);

  const toggleFullscreen = useCallback(async () => {
    const d = document as FsDoc;
    if (d.fullscreenElement || d.webkitFullscreenElement) { await exitNativeFull(); return; }
    if (pseudoFull) { setPseudoFull(false); return; }
    const el = rootRef.current as FsEl | null;
    if (el && (d.fullscreenEnabled || d.webkitFullscreenEnabled)) {
      try {
        const req = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen?.();
        // Some embedded browsers say yes but never go full screen — don't wait forever.
        await Promise.race([req, new Promise((r) => setTimeout(r, 800))]);
      } catch { /* fall back below */ }
      if (d.fullscreenElement || d.webkitFullscreenElement) return;
    }
    const v = videoRefs.current[0] as IosVideo | null;
    if (v?.webkitEnterFullscreen && baseCount === 1) {
      try { v.webkitEnterFullscreen(); return; } catch { /* fall back below */ }
    }
    setPseudoFull(true);
  }, [pseudoFull, baseCount, exitNativeFull]);

  /* Esc leaves full screen first, then closes. Space plays / pauses,
     ← / → step a frame, F toggles full screen. A recorded take waiting
     to be saved can't be lost to a stray Esc. */
  const handleKey = useCallback((e: KeyboardEvent) => {
    if (pendingClip) return;
    const d = document as FsDoc;
    if (e.key === 'Escape') {
      if (d.fullscreenElement || d.webkitFullscreenElement) { void exitNativeFull(); return; }
      if (pseudoFull) { setPseudoFull(false); return; }
      if (speedOpen) { setSpeedOpen(false); return; }
      onClose();
      return;
    }
    const t = e.target as HTMLElement | null;
    const tag = t?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || t?.isContentEditable) return;
    if (e.key === ' ' && synced) {
      if (tag === 'BUTTON') return; // the focused button handles Space itself
      e.preventDefault();
      togglePlay();
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && synced) {
      e.preventDefault();
      stepFrame(e.key === 'ArrowLeft' ? -1 : 1);
    } else if (e.key === 'f' || e.key === 'F') {
      void toggleFullscreen();
    }
  }, [pendingClip, pseudoFull, speedOpen, onClose, synced, togglePlay, stepFrame, toggleFullscreen, exitNativeFull]);

  useEffect(() => {
    document.addEventListener('keydown', handleKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', handleKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [handleKey]);

  /* Time formatter — used by the scrubber readouts. */
  const fmtTime = (t: number) => {
    if (!Number.isFinite(t)) return '0:00';
    const m = Math.floor(t / 60);
    const s = Math.floor(t % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  /* Inline white-stroke SVG eye glyph — the restore chips in the
     Hidden strip use it. */
  const EyeIconSvg = Icon.eye;

  /* Header text: "● HITTING · DEC 11, 2026" above the title, with the
     category dropped from the front of the title (it's in the eyebrow). */
  const catKey = (recordingCategory || videos[0]?.category || '').toUpperCase();
  const catLabel = formatCategoryLabel(catKey);
  const catColor = getVideoCategoryColors(catKey).border;
  const shownTitle = (catLabel
    ? label.replace(new RegExp(`^${escapeRe(catLabel)}\\s*[-–—]\\s*`, 'i'), '')
    : label) || label;
  const dateLabel = videos[0]?.createdAt
    ? new Date(videos[0].createdAt).toLocaleDateString(undefined, { ...tzOpt(), month: 'short', day: 'numeric', year: 'numeric' })
    : '';
  const eyebrow = [catLabel, dateLabel, videos.length > 1 ? `${videos.length} angles` : ''].filter(Boolean).join(' · ');

  const multi = videos.length > 1 || compareOn;
  const tap = synced && !drawingTool;
  const pct = masterDuration > 0 ? Math.min(100, Math.max(0, (masterTime / masterDuration) * 100)) : 0;
  const customSpeed = !SPEED_PRESETS.some((s) => Math.abs(s - rate) < 0.001);
  const clearAllDrawings = () => {
    for (const fn of drawingClearFnsRef.current) if (fn) fn();
    if (compareDrawingClearFnRef.current) compareDrawingClearFnRef.current();
  };

  return (
    <div
      ref={rootRef}
      className={`${styles.root} ${isFull ? styles.full : ''}`}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      role="dialog"
      aria-modal="true"
      aria-label={shownTitle || 'Video'}
    >
      <div className={styles.panel}>
        {/* ── Header ── */}
        <div className={styles.header}>
          <div className={styles.titleBlock}>
            {eyebrow && (
              <div className={styles.eyebrow}>
                {catLabel && <span className={styles.catDot} style={{ background: catColor, color: catColor }} />}
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{eyebrow}</span>
              </div>
            )}
            <div className={styles.title} title={label}>{shownTitle}</div>
          </div>
          <div className={styles.actions}>
            {/* Sync only means something with more than one video. */}
            {multi && (
              <button
                type="button"
                className={`${styles.syncPill} ${synced ? styles.syncOn : ''}`}
                onClick={() => setSynced((v) => !v)}
                title={synced ? 'Currently synced — click to unsync' : 'Currently unsynced — click to re-sync'}
                aria-pressed={synced}
              >
                <span className={styles.syncDot} />
                {synced ? 'Synced' : 'Unsynced'}
              </button>
            )}
            {/* Download — the in-player download (the only one on phones,
                where the per-thumbnail button is hidden). Both roles. */}
            {videos[0]?.originalUrl && (
              <button type="button" className={styles.iconBtn} onClick={handleDownloadPrimary} aria-label="Download video" title="Download video">
                {Icon.download}
              </button>
            )}
            <button
              type="button"
              className={styles.iconBtn}
              onClick={() => void toggleFullscreen()}
              aria-label={isFull ? 'Exit full screen' : 'Full screen'}
              title={isFull ? 'Exit full screen (F)' : 'Full screen (F)'}
            >
              {isFull ? Icon.collapse : Icon.expand}
            </button>
            <button type="button" className={styles.iconBtn} onClick={onClose} aria-label="Close" title="Close (Esc)">
              {Icon.close}
            </button>
          </div>
        </div>

        {recordError && <div className={styles.errorBar}>{recordError}</div>}

        {/* Angles the coach has hidden — each chip brings one back. */}
        {(hiddenIdx.size > 0 || (compareOn && compareHidden)) && (
          <div className={styles.hiddenStrip}>
            <span className={styles.hiddenLabel}>Hidden</span>
            {Array.from(hiddenIdx).sort((a, b) => a - b).map((i) => {
              const camera = splitVideoTitle(videos[i]?.title || '').cameraLabel || `Angle ${i + 1}`;
              return (
                <button
                  key={i}
                  type="button"
                  className={styles.hiddenChip}
                  onClick={() => {
                    setHiddenIdx((prev) => {
                      const next = new Set(prev);
                      next.delete(i);
                      return next;
                    });
                  }}
                  title="Restore this angle"
                >
                  {EyeIconSvg} {camera}
                </button>
              );
            })}
            {compareOn && compareHidden && (
              <button type="button" className={styles.hiddenChip} onClick={() => setCompareHidden(false)} title="Restore Compare pane">
                {EyeIconSvg} Compare
              </button>
            )}
          </div>
        )}

        {/* ── Stage: every visible angle ── */}
        <div className={styles.stage} data-count={baseCount} style={{ '--cols': cols } as React.CSSProperties}>
          {videos.map((v, i) => {
            /* IMPORTANT: keep the <video> mounted even when hidden so
               refs / sync continue to work and the master controls
               still drive playback. */
            if (hiddenIdx.has(i)) {
              return (
                <video
                  key={v.id}
                  ref={(el) => { videoRefs.current[i] = el; }}
                  src={v.originalUrl || ''}
                  playsInline
                  muted
                  style={{ display: 'none' }}
                />
              );
            }
            /* Angle label only when it tells you something: a named camera,
               or more than one video on screen. */
            const camera = splitVideoTitle(v.title || '').cameraLabel;
            const badge = camera || (baseCount > 1 ? `Angle ${i + 1}` : null);
            return (
              <div key={v.id} className={styles.cell}>
                <div className={styles.paneArea}>
                  <div className={styles.pane} style={{ '--ar': ratios[String(i)] || 16 / 9 } as React.CSSProperties}>
                    {v.originalUrl ? (
                      <>
                        <video
                          ref={(el) => { videoRefs.current[i] = el; }}
                          src={v.originalUrl}
                          controls={!synced}
                          playsInline
                          className={`${styles.video} ${tap ? styles.videoTap : ''}`}
                          onClick={tap ? togglePlay : undefined}
                          onLoadedMetadata={(e) => noteRatio(String(i), e.currentTarget)}
                        />
                        {/* Drawing overlay — canvas over the video, driven by
                            the dock's tool + colour. Click-through when no
                            tool is picked. `onCanvasReady` hands the canvas to
                            the recording composite. */}
                        <VideoDrawingOverlay
                          videoRef={{ current: videoRefs.current[i] }}
                          onCanvasReady={(canvas) => {
                            drawingCanvasRefs.current[i] = canvas;
                          }}
                          externalTool={drawingTool}
                          externalColor={drawingColor}
                          hideToolbar
                          onClearReady={(fn) => {
                            drawingClearFnsRef.current[i] = fn;
                          }}
                        />
                        {tap && !playing && <span className={styles.bigPlay} aria-hidden="true">{Icon.play}</span>}
                      </>
                    ) : (
                      <div className={styles.noVideo}>No video URL</div>
                    )}
                    {badge && <div className={styles.badge}>{badge}</div>}
                    {baseCount > 1 && (
                      <div className={styles.paneBtns}>
                        <button
                          type="button"
                          className={styles.paneBtn}
                          onClick={() => {
                            setHiddenIdx((prev) => {
                              const next = new Set(prev);
                              next.add(i);
                              return next;
                            });
                          }}
                          aria-label="Hide this angle"
                          title="Hide this angle"
                        >
                          {Icon.eyeOff}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
                {!synced && videoRefs.current[i] && (
                  <VideoControlBar
                    videoRef={{ current: videoRefs.current[i] }}
                    style={{ alignSelf: 'flex-start' }}
                  />
                )}
              </div>
            );
          })}

          {/* Compare pane — picker until a video is chosen, then that video. */}
          {compareOn && !compareHidden && (
            <div className={styles.cell}>
              {compareSrc ? (
                <>
                  <div className={styles.paneArea}>
                    <div className={`${styles.pane} ${styles.paneCompare}`} style={{ '--ar': ratios.compare || 16 / 9 } as React.CSSProperties}>
                      <video
                        ref={compareVideoRef}
                        src={compareSrc.url}
                        controls={!synced}
                        playsInline
                        className={`${styles.video} ${tap ? styles.videoTap : ''}`}
                        onClick={tap ? togglePlay : undefined}
                        onLoadedMetadata={(e) => noteRatio('compare', e.currentTarget)}
                      />
                      <VideoDrawingOverlay
                        videoRef={compareVideoRef}
                        onCanvasReady={(canvas) => {
                          compareDrawingCanvasRef.current = canvas;
                        }}
                        externalTool={drawingTool}
                        externalColor={drawingColor}
                        hideToolbar
                        onClearReady={(fn) => {
                          compareDrawingClearFnRef.current = fn;
                        }}
                      />
                      <div className={`${styles.badge} ${styles.badgeCompare}`}>{compareSrc.label}</div>
                      <div className={styles.paneBtns}>
                        <button type="button" className={styles.paneBtn} onClick={() => setCompareSrc(null)} title="Choose a different video">
                          Change
                        </button>
                        <button type="button" className={styles.paneBtn} onClick={() => setCompareHidden(true)} aria-label="Hide Compare pane" title="Hide Compare pane">
                          {Icon.eyeOff}
                        </button>
                      </div>
                    </div>
                  </div>
                  {!synced && compareVideoRef.current && (
                    <VideoControlBar
                      videoRef={compareVideoRef}
                      style={{ alignSelf: 'flex-start' }}
                    />
                  )}
                </>
              ) : (
                <ComparePicker
                  picker={picker}
                  setPicker={setPicker}
                  athletes={filteredAthletes}
                  athletesLoading={athletesLoading}
                  athleteVideos={athleteVideos}
                  athleteVideosLoading={athleteVideosLoading}
                  mlbPlayers={mlbPlayers}
                  mlbLoading={mlbLoading}
                  onPick={(src) => setCompareSrc(src)}
                  onHide={() => setCompareHidden(true)}
                />
              )}
            </div>
          )}
        </div>

        {/* ── Dock: scrubber, transport, speed, stopwatch, coach tools ──
            Synced mode drives every angle from here. Unsynced mode gives
            each angle its own bar under the video; the dock keeps the
            coach tools. */}
        <div className={styles.dock}>
          {synced && (
            <div className={styles.scrubRow}>
              <span className={styles.time}>{fmtTime(masterTime)}</span>
              <input
                type="range"
                className={styles.range}
                min={0}
                /* Stays usable while the duration is still loading (some
                   sources only report it after first play): falls back to
                   60 s and the seek clamps to what the browser has. */
                max={masterDuration > 0 ? masterDuration : 60}
                step={0.01}
                value={masterDuration > 0
                  ? Math.min(Math.max(masterTime, 0), masterDuration)
                  : Math.min(Math.max(masterTime, 0), 60)}
                style={{ '--p': `${pct}%` } as React.CSSProperties}
                onPointerDown={() => { scrubbingRef.current = true; }}
                onPointerUp={() => { scrubbingRef.current = false; }}
                onBlur={() => { scrubbingRef.current = false; }}
                onInput={(e) => {
                  const t = Number((e.target as HTMLInputElement).value);
                  setMasterTime(t);
                  const master = videoRefs.current[0];
                  if (master) {
                    try { master.currentTime = t; } catch { /* ignore */ }
                  }
                }}
                onChange={(e) => {
                  scrubbingRef.current = false;
                  const t = Number((e.target as HTMLInputElement).value);
                  setMasterTime(t);
                  const master = videoRefs.current[0];
                  if (master) {
                    try { master.currentTime = t; } catch { /* ignore */ }
                  }
                }}
                aria-label="Playback position"
              />
              <span className={`${styles.time} ${styles.timeEnd}`}>{fmtTime(masterDuration)}</span>
            </div>
          )}

          <div className={styles.controls}>
            {synced ? (
              <>
                <div className={`${styles.group} ${styles.transport}`}>
                  <button type="button" className={styles.stepBtn} onClick={() => stepFrame(-1)} aria-label="Step back one frame" title="Step back one frame (←)">
                    {Icon.stepBack}
                  </button>
                  <button type="button" className={styles.playBtn} onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'} title={playing ? 'Pause (Space)' : 'Play (Space)'}>
                    {playing ? Icon.pause : <span className={styles.playIcon} style={{ display: 'inline-flex' }}>{Icon.play}</span>}
                  </button>
                  <button type="button" className={styles.stepBtn} onClick={() => stepFrame(1)} aria-label="Step forward one frame" title="Step forward one frame (→)">
                    {Icon.stepFwd}
                  </button>
                </div>

                <div className={`${styles.speedWrap} ${styles.speedGroup}`} ref={speedRef}>
                  <div className={styles.seg} role="group" aria-label="Playback speed">
                    {SPEED_PRESETS.map((s) => (
                      <button
                        key={s}
                        type="button"
                        className={`${styles.segBtn} ${!customSpeed && Math.abs(rate - s) < 0.001 ? styles.segOn : ''}`}
                        onClick={() => setSpeed(s, s < 1)}
                        aria-pressed={!customSpeed && Math.abs(rate - s) < 0.001}
                      >
                        {s}×
                      </button>
                    ))}
                    <button
                      type="button"
                      className={`${styles.segBtn} ${customSpeed ? styles.segOn : ''}`}
                      onClick={() => setSpeedOpen((o) => !o)}
                      aria-label="Fine-tune speed"
                      aria-expanded={speedOpen}
                      title="Fine-tune speed"
                    >
                      {customSpeed ? `${rate.toFixed(2)}×` : Icon.sliders}
                    </button>
                  </div>
                  {speedOpen && (
                    <div className={styles.speedPop}>
                      <div className={styles.popHead}>
                        <span>Speed</span>
                        <strong>{rate.toFixed(2)}×</strong>
                      </div>
                      <input
                        type="range"
                        className={styles.range}
                        min={SPEED_MIN}
                        max={SPEED_MAX}
                        step={0.05}
                        value={rate}
                        style={{ width: '100%', '--p': `${((rate - SPEED_MIN) / (SPEED_MAX - SPEED_MIN)) * 100}%` } as React.CSSProperties}
                        onChange={(e) => setSpeed(Number(e.target.value))}
                        aria-label="Playback speed"
                      />
                      <div className={styles.popScale}><span>{SPEED_MIN}×</span><span>{SPEED_MAX}×</span></div>
                    </div>
                  )}
                </div>

                {videoRefs.current[0] && (
                  <div className={`${styles.group} ${styles.timerGroup}`}>
                    <VideoStopwatch
                      videoRef={{ current: videoRefs.current[0] }}
                      /* The synced stopwatch paints its timer over EVERY
                         visible angle (and the compare pane). */
                      overlayTargets={() => {
                        const list: (HTMLVideoElement | null)[] = [];
                        for (let i = 0; i < videoRefs.current.length; i++) {
                          if (hiddenIdx.has(i)) continue;
                          list.push(videoRefs.current[i]);
                        }
                        if (compareOn && !compareHidden && compareVideoRef.current) {
                          list.push(compareVideoRef.current);
                        }
                        return list;
                      }}
                      buttonStyle={{ width: rem(38), height: rem(38), borderRadius: 999 }}
                      resetStyle={{ width: rem(30), height: rem(30), borderRadius: 999 }}
                      readoutStyle={{ fontFamily: 'inherit', fontSize: rem(14), fontWeight: 650, minWidth: rem(52) }}
                    />
                  </div>
                )}
              </>
            ) : (
              <span className={styles.note}>Unsynced — each angle has its own controls.</span>
            )}

            {/* COACH-ONLY: drawing, Record (narration → Coach Review) and
                Compare. Players get playback only. */}
            {isCoach && (
              <div className={styles.tools}>
                <div className={styles.group} role="group" aria-label="Draw">
                  {DRAW_TOOLS.map((t) => {
                    const active = drawingTool === t.key;
                    return (
                      <button
                        key={t.key}
                        type="button"
                        className={`${styles.toolBtn} ${active ? styles.toolOn : ''}`}
                        aria-label={t.label}
                        aria-pressed={active}
                        title={t.label}
                        onClick={() => setDrawingTool(active ? null : (t.key as DrawingTool))}
                      >
                        {t.svg}
                      </button>
                    );
                  })}
                </div>
                <span className={styles.sep} />
                <div className={styles.group}>
                  {DRAW_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={`${styles.swatch} ${drawingColor === c ? styles.swatchOn : ''}`}
                      style={{ background: c }}
                      aria-label={`Color ${c}`}
                      title={`Color ${c}`}
                      onClick={() => setDrawingColor(c as DrawingColor)}
                    />
                  ))}
                  <button type="button" className={styles.textBtn} onClick={clearAllDrawings} title="Clear all annotations across every pane">
                    Clear
                  </button>
                </div>
                <span className={styles.sep} />
                {playerId && (
                  <button
                    type="button"
                    className={`${styles.pillBtn} ${
                      recordState === 'recording' ? styles.recLive
                      : recordState === 'saved' ? styles.recSaved
                      : recordState === 'error' ? styles.recError
                      : ''}`}
                    onClick={recordState === 'recording' ? stopRecording : startRecording}
                    disabled={recordState === 'starting' || recordState === 'uploading'}
                    title="Record narration (composite of all visible angles + mic)"
                  >
                    <span className={styles.recDot} />
                    {recordState === 'starting' ? 'Starting…'
                      : recordState === 'recording' ? 'Stop'
                      : recordState === 'uploading' ? 'Saving…'
                      : recordState === 'saved' ? 'Saved'
                      : recordState === 'error' ? 'Retry'
                      : 'Record'}
                  </button>
                )}
                {/* Mic-live chip while recording — the coach's mic is being
                    captured with the video composite. */}
                {recordState === 'recording' && (
                  <span className={styles.micChip} title="Microphone is being captured">
                    {Icon.mic} Mic live
                  </span>
                )}
                <button
                  type="button"
                  className={`${styles.pillBtn} ${compareOn ? styles.compareOn : ''}`}
                  onClick={() => {
                    setCompareOn((v) => {
                      const next = !v;
                      if (next) setCompareHidden(false);
                      else setCompareSrc(null);
                      return next;
                    });
                  }}
                  title="Pick a video to compare alongside this one"
                  aria-pressed={compareOn}
                >
                  {Icon.compare} Compare
                </button>
              </div>
            )}
          </div>
        </div>
      </div>{/* /panel */}

      {/* Pending clip preview overlay — sits on top of the modal
          when `pendingClip` is set (i.e. recording just stopped).
          Shows a playable preview of the take + 3 actions:
            • Save to Profile — uploads, refreshes parent, closes preview
            • Restart         — discards this take and starts a new one
            • Discard         — drops the take and returns to idle
          Click on the dim backdrop is a no-op to prevent accidental
          loss of a recorded take. */}
      {pendingClip && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: previewBackdrop,
            zIndex: 1200,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
          }}
        >
          <div style={{
            width: '100%',
            maxWidth: 880,
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
            background: previewCardBg,
            border: '1px solid var(--border-light)',
            borderRadius: 14,
            padding: 18,
            color: previewCardTextColor,
          }}>
            <div style={{
              display: 'flex',
              alignItems: 'baseline',
              justifyContent: 'space-between',
            }}>
              <div>
                <div style={{
                  fontSize: rem(11),
                  fontWeight: 700,
                  letterSpacing: '0.12em',
                  textTransform: 'uppercase',
                  opacity: 0.75,
                }}>
                  Coach Review · {pendingClip.durationSec}s
                </div>
                <div style={{ fontSize: rem(16), fontWeight: 700, marginTop: 2 }}>
                  Review your recording
                </div>
              </div>
              <div style={{
                fontSize: rem(11),
                opacity: 0.6,
                letterSpacing: '0.04em',
              }}>
                Choose Save / Restart / Discard
              </div>
            </div>

            <video
              ref={previewVideoRef}
              src={pendingClip.previewUrl}
              controls
              autoPlay
              playsInline
              style={{
                width: '100%',
                maxHeight: '50vh',
                background: '#000',
                borderRadius: 10,
                border: '1px solid var(--border)',
              }}
            />

            {/* Stopwatch for timing the just-recorded take before saving. */}
            <VideoStopwatch videoRef={previewVideoRef} style={{ alignSelf: 'flex-start' }} />

            {/* Attach to report dropdown — only renders when the
                modal was given a `reports` list. Leaving the
                dropdown at the default ("Don't attach") saves the
                clip only into the global gallery; picking a report
                additionally writes the video ID into that report's
                content.coachReviewVideoIds list so the per-report
                Coach Reviews panel can surface it. */}
            {reportsFiltered && reportsFiltered.length > 0 && (
              <label style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                fontSize: rem(11),
                fontWeight: 700,
                letterSpacing: '0.08em',
                textTransform: 'uppercase',
                color: 'rgba(255,255,255,0.65)',
              }}>
                Attach to report (optional)
                <select
                  value={attachReportId}
                  onChange={(e) => setAttachReportId(e.target.value)}
                  disabled={recordState === 'uploading'}
                  style={{
                    background: 'var(--border)',
                    border: '1px solid var(--border-strong)',
                    color: 'var(--text-bright)',
                    padding: '8px 10px',
                    borderRadius: 6,
                    fontSize: rem(13),
                    fontFamily: 'inherit',
                    outline: 'none',
                  }}
                >
                  <option value="">Don&apos;t attach — save to gallery only</option>
                  {reportsFiltered.map((r) => {
                    const dt = new Date(r.createdAt).toLocaleDateString(undefined, tzOpt());
                    const lbl = r.title?.trim() || `${r.reportType} — ${dt}`;
                    return (
                      <option key={r.id} value={r.id}>{lbl}</option>
                    );
                  })}
                </select>
              </label>
            )}

            {recordError && (
              <div style={{
                padding: '6px 12px',
                borderRadius: 6,
                fontSize: rem(12),
                color: '#fecaca',
                background: 'rgba(239,68,68,0.10)',
                border: '1px solid rgba(239,68,68,0.30)',
              }}>
                {recordError}
              </div>
            )}

            <div style={{
              display: 'flex',
              gap: 8,
              justifyContent: 'flex-end',
              flexWrap: 'wrap',
            }}>
              <button
                type="button"
                onClick={discardClip}
                disabled={recordState === 'uploading'}
                style={pendingBtnStyle('neutral', false, recordState === 'uploading')}
              >
                Discard
              </button>
              <button
                type="button"
                onClick={restartClip}
                disabled={recordState === 'uploading'}
                style={pendingBtnStyle('neutral', false, recordState === 'uploading')}
              >
                ⟳ Restart
              </button>
              <button
                type="button"
                onClick={saveClip}
                disabled={recordState === 'uploading' || !playerId}
                style={pendingBtnStyle('primary', false, recordState === 'uploading')}
              >
                {recordState === 'uploading' ? 'Saving…' : '✓ Save to Profile'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ─── Pending preview button helper ────────────────────────────────── */
function pendingBtnStyle(
  variant: 'primary' | 'neutral',
  isLight: boolean,
  disabled: boolean,
): React.CSSProperties {
  const primary = variant === 'primary';
  return {
    padding: '10px 18px',
    borderRadius: 8,
    border: '1px solid ' + (primary
      ? 'rgba(74,222,128,0.55)'
      : (isLight ? 'rgba(0,0,0,0.14)' : 'rgba(255,255,255,0.18)')),
    background: primary
      ? 'rgba(74,222,128,0.18)'
      : (isLight ? 'rgba(0,0,0,0.04)' : 'rgba(255,255,255,0.05)'),
    /* Text was light pastels (#bbf7d0 green / #fff) that vanished on the
       near-white light-theme preview card. In light mode flip to
       dark-readable shades: deep green for Save, near-black for
       Discard / Restart. Dark theme keeps the original pastels. */
    color: primary
      ? (isLight ? '#15803d' : '#bbf7d0')
      : (isLight ? '#0a0d12' : '#fff'),
    fontSize: rem(13),
    fontWeight: 700,
    letterSpacing: '0.03em',
    cursor: disabled ? 'wait' : 'pointer',
    opacity: disabled ? 0.6 : 1,
    fontFamily: 'inherit',
  };
}

/* ─── ComparePicker — dropdown panel that fills the Compare grid pane
   until the coach has chosen a video to compare against. Four
   sources:
     • Position — client-side filter over the Athletes list
     • Athlete — fetches that athlete's videos on select
     • Major League Video — stubbed (no backend endpoint yet)
     • Drills — stubbed (no backend endpoint yet)
   When the coach clicks a result video, `onPick` populates the
   compare pane with that video. */
function ComparePicker({
  picker,
  setPicker,
  athletes,
  athletesLoading,
  athleteVideos,
  athleteVideosLoading,
  mlbPlayers,
  mlbLoading,
  onPick,
  onHide,
}: {
  picker: { position: string; athleteId: string; library: '' | 'mlb' | 'drills' };
  setPicker: React.Dispatch<React.SetStateAction<{
    position: string; athleteId: string; library: '' | 'mlb' | 'drills';
  }>>;
  athletes: Player[];
  athletesLoading: boolean;
  athleteVideos: Video[];
  athleteVideosLoading: boolean;
  mlbPlayers: MlbPlayer[];
  mlbLoading: boolean;
  onPick: (src: { url: string; label: string }) => void;
  onHide: () => void;
}) {
  const POSITIONS = ['C', 'INF', 'OF', 'P', 'UTIL'];

  return (
    <div
      style={{
        background: 'rgba(126,182,255,0.05)',
        border: '1px dashed rgba(126,182,255,0.55)',
        borderRadius: 10,
        padding: 14,
        minHeight: 200,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        color: 'var(--text-bright)',
        position: 'relative',
      }}
    >
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      }}>
        <div style={{
          fontSize: rem(11), fontWeight: 700, letterSpacing: '0.10em',
          textTransform: 'uppercase', color: '#cfe0ff',
        }}>
          Pick a video to compare
        </div>
        <button
          type="button"
          onClick={onHide}
          aria-label="Hide Compare pane"
          title="Hide Compare pane"
          style={{
            background: 'rgba(0,0,0,0.72)',
            border: '1px solid rgba(255,255,255,0.45)',
            color: '#ffffff',
            width: 24, height: 24,
            borderRadius: 6,
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {/* Inline white-stroke SVG eye — duplicate of `EyeIconSvg`
              inside VideoBundleModal, but this `ComparePicker` is a
              separate component declared lower in the same file and
              that constant isn't in scope here. Kept identical so
              both eye buttons render the same glyph. */}
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
            aria-hidden="true" focusable="false">
            <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        </button>
      </div>

      <PickerField label="Position">
        <select
          value={picker.position}
          onChange={(e) => setPicker((p) => ({ ...p, position: e.target.value }))}
          style={pickerSelectStyle}
        >
          <option value="">All positions</option>
          {POSITIONS.map((p) => (
            <option key={p} value={p}>{p}</option>
          ))}
        </select>
      </PickerField>

      <PickerField label="Athlete">
        <select
          value={picker.athleteId}
          onChange={(e) => setPicker((p) => ({
            ...p,
            athleteId: e.target.value,
            // Picking an athlete clears the library so the results
            // pane shows that athlete's videos (sources are exclusive).
            ...(e.target.value ? { library: '' as const } : {}),
          }))}
          style={pickerSelectStyle}
        >
          <option value="">
            {athletesLoading ? 'Loading athletes…' : 'Select athlete…'}
          </option>
          {athletes.map((a) => (
            <option key={a.id} value={a.id}>
              {a.firstName} {a.lastName} {a.positions ? `(${a.positions})` : ''}
            </option>
          ))}
        </select>
      </PickerField>

      <PickerField label="Library">
        <select
          value={picker.library}
          onChange={(e) => {
            const lib = e.target.value as '' | 'mlb' | 'drills';
            // Picking a library clears the athlete/position selection
            // so the results pane shows the library browse instead.
            setPicker((p) => ({ ...p, library: lib, ...(lib ? { athleteId: '', position: '' } : {}) }));
          }}
          style={pickerSelectStyle}
        >
          <option value="">— None —</option>
          <option value="mlb">Major League Video</option>
          <option value="drills">Drills</option>
        </select>
      </PickerField>

      {/* Results: athlete video list, or stub for MLB / Drills. */}
      <div style={{
        flex: 1,
        minHeight: 0,
        overflow: 'auto',
        marginTop: 4,
        paddingTop: 6,
        borderTop: '1px solid var(--border)',
      }}>
        {picker.athleteId ? (
          athleteVideosLoading ? (
            <div style={pickerEmptyStyle}>Loading videos…</div>
          ) : athleteVideos.length === 0 ? (
            <div style={pickerEmptyStyle}>No videos for this athlete.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {athleteVideos.map((v) => {
                const url = v.hlsUrl || v.originalUrl;
                if (!url) return null;
                const title = normalizeVideoTitle(v.title || '');
                return (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => onPick({ url, label: title })}
                    style={pickerVideoRowStyle}
                  >
                    <span style={{ fontSize: rem(11), color: 'var(--text-bright)', fontWeight: 600 }}>
                      {title}
                    </span>
                    <span style={{
                      fontSize: rem(9), color: 'rgba(255,255,255,0.55)',
                      letterSpacing: '0.06em', textTransform: 'uppercase',
                    }}>
                      {v.category}
                    </span>
                  </button>
                );
              })}
            </div>
          )
        ) : picker.library === 'mlb' ? (
          mlbLoading ? (
            <div style={pickerEmptyStyle}>Loading Major League library…</div>
          ) : (() => {
            // Flatten to players that actually have playable clips.
            const groups = mlbPlayers
              .map((p) => ({ player: p, vids: (p.videos || []).filter((v) => v.url) }))
              .filter((g) => g.vids.length > 0);
            if (groups.length === 0) {
              return (
                <div style={pickerEmptyStyle}>
                  No Major League clips yet. Add them under
                  Education → Major League Video.
                </div>
              );
            }
            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {groups.map(({ player, vids }) => (
                  <div key={player.id} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={mlbPlayerHeaderStyle}>
                      {player.name}
                      {player.positions ? (
                        <span style={{ opacity: 0.55, fontWeight: 600 }}> · {player.positions}</span>
                      ) : null}
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                      {vids.map((v) => (
                        <button
                          key={v.id}
                          type="button"
                          onClick={() => onPick({ url: v.url as string, label: `${player.name} — ${v.title}` })}
                          style={mlbVideoCardStyle}
                          title={`${v.title} · ${v.category}`}
                        >
                          <video
                            // Media fragment nudges the browser to paint the
                            // first frame as a still preview instead of black
                            // (skipped for data: URLs, which ignore fragments).
                            src={v.url ? (v.url.startsWith('data:') ? v.url : `${v.url}#t=0.1`) : undefined}
                            preload="metadata"
                            muted
                            playsInline
                            style={{
                              width: '100%', aspectRatio: '16 / 9', objectFit: 'cover',
                              borderRadius: 5, background: '#000', display: 'block',
                              pointerEvents: 'none',
                            }}
                          />
                          <span style={{
                            fontSize: rem(10.5), fontWeight: 600, color: 'var(--text-bright)',
                            lineHeight: 1.25, marginTop: 4, overflow: 'hidden',
                            textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%',
                          }}>
                            {v.title}
                          </span>
                          <span style={{
                            fontSize: rem(8.5), color: 'rgba(255,255,255,0.5)',
                            letterSpacing: '0.06em', textTransform: 'uppercase',
                          }}>
                            {v.category}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            );
          })()
        ) : picker.library === 'drills' ? (
          <div style={pickerEmptyStyle}>
            Drills library — endpoint not yet wired. Ask an admin to
            provision the Drills library to enable this.
          </div>
        ) : (
          <div style={pickerEmptyStyle}>
            Choose a Position, an Athlete, or a Library above.
          </div>
        )}
      </div>
    </div>
  );
}

function PickerField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label style={{
      display: 'flex', flexDirection: 'column', gap: 4,
      fontSize: rem(10), fontWeight: 700, letterSpacing: '0.08em',
      textTransform: 'uppercase', color: 'rgba(255,255,255,0.65)',
    }}>
      {label}
      {children}
    </label>
  );
}

const pickerSelectStyle: React.CSSProperties = {
  background: 'var(--border)',
  border: '1px solid var(--border-strong)',
  color: 'var(--text-bright)',
  padding: '6px 8px',
  borderRadius: 6,
  fontSize: rem(12),
  fontFamily: 'inherit',
  outline: 'none',
};

const pickerVideoRowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  padding: '6px 8px',
  borderRadius: 6,
  background: 'rgba(255,255,255,0.04)',
  border: '1px solid var(--border)',
  color: 'var(--text-bright)',
  cursor: 'pointer',
  fontFamily: 'inherit',
  textAlign: 'left',
};

/* MLB browse — player name divider + clip cards (preview + select).
   Mirrors the Education → Major League Video grid inside the compact
   Compare picker. */
const mlbPlayerHeaderStyle: React.CSSProperties = {
  fontSize: rem(10),
  fontWeight: 800,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  color: '#cfe0ff',
  borderBottom: '1px solid var(--border)',
  paddingBottom: 3,
};

const mlbVideoCardStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'stretch',
  gap: 1,
  padding: 5,
  borderRadius: 7,
  background: 'rgba(255,255,255,0.04)',
  border: '1px solid var(--border)',
  color: 'var(--text-bright)',
  cursor: 'pointer',
  fontFamily: 'inherit',
  textAlign: 'left',
  overflow: 'hidden',
};

const pickerEmptyStyle: React.CSSProperties = {
  color: 'rgba(255,255,255,0.55)',
  fontSize: rem(11),
  padding: '8px 4px',
  textAlign: 'center',
};
