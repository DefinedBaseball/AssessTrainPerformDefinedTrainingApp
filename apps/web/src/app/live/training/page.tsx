'use client';

/* ─────────────────────────────────────────────────────────────────────
   /live/training — Phase 2 implementation. Three-step flow:

     STEP 1 — SETUP
       Pick the position being trained (Hitting / Pitching / Infield /
       Outfield / Catching), then select 1..N athletes from the
       filtered roster. "Start Session" hits POST /live-sessions and
       transitions to STEP 2.

     STEP 2 — RECORDING
       Two-pane layout. LEFT: roster list with the currently-selected
       player highlighted. CENTER: camera preview + a Start Video /
       Stop Video toggle. Switching to a different player mid-recording
       auto-stops the current clip, saves the resulting Blob into an
       in-memory map keyed by playerId, then arms the new player's
       clip. The camera stream stays open until the session ends or
       the coach explicitly turns the camera off, so consecutive
       recordings don't re-request permission.

     STEP 3 — SAVE
       List every clip recorded in the session with a thumbnail
       (auto-extracted from the first frame). Per row: "Save to
       profile" (uploads the Blob to /videos/upload tagged with
       category=<position>, then patches the TrainingClip's videoId)
       or "Discard". End-Session button completes once all decisions
       are made or the coach explicitly skips.

   Temp store (Phase 2): clips live in-memory inside this component.
   Refreshing the page during a session loses any clips not yet
   saved — a fully durable IndexedDB store is a Phase 5 follow-up.
   ───────────────────────────────────────────────────────────────── */

import { openCameraStream, describeStream } from '@/lib/camera-capture';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useAuth } from '@/lib/auth-context';
import * as api from '@/lib/api';
import type { Player, LiveSession } from '@/lib/api';
import { getCameraLabel, syncCameraSettings } from '@/lib/camera-labels';
import pageStyles from '../page.module.css';
import styles from './page.module.css';
/* Coach Dashboard theme: canvas, banner and bubble surfaces. */
import eduStyles from '../../education/page.module.css';
import dashStyles from '../../page.module.css';
import theme from '../../dashTheme.module.css';
import { EduHeader, IconTraining } from '../../education/EduHeader';
import { VideoBundleModal } from '@/components/assessment/VideoBundleModal';
import { useSidebarAutoHide } from '@/lib/sidebar-autohide';
import { tzOpt } from '@/lib/academy';

/* ── Position config ──
   Defines what "Hitting" / "Pitching" / etc. mean in terms of:
     • the Player.positions string codes that qualify a player for
       the roster (mirrors apps/web/src/app/training/page.tsx so the
       roster overlap is identical to the Training calendar).
     • the Video.category that gets stamped on saved clips so they
       file into the right tab on the player's profile. */
const POSITION_OPTIONS = [
  {
    key: 'HITTING',
    label: 'Hitting',
    videoCategory: 'HITTING',
    /** Any field player (non-pitcher-only). */
    matches: (positions: string[]) =>
      positions.some(p => ['C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF', 'OF', 'INF', 'UTIL'].includes(p)),
  },
  {
    key: 'PITCHING',
    label: 'Pitching',
    videoCategory: 'PITCHING',
    matches: (positions: string[]) => positions.includes('P'),
  },
  {
    key: 'INFIELD',
    label: 'Infield',
    /* `videoCategory: 'INFIELD'` (was 'FIELDING') so saved clips file
       directly into the Defense tab's Infield video section — the
       per-position filter there matches on `v.category === 'INFIELD'`.
       The previous shared 'FIELDING' value meant infield/outfield
       clips never reached either section. */
    videoCategory: 'INFIELD',
    matches: (positions: string[]) =>
      positions.some(p => ['1B', '2B', '3B', 'SS', 'INF'].includes(p)),
  },
  {
    key: 'OUTFIELD',
    label: 'Outfield',
    /* `videoCategory: 'OUTFIELD'` (was 'FIELDING') so saved clips
       file directly into the Defense tab's Outfield video section. */
    videoCategory: 'OUTFIELD',
    matches: (positions: string[]) =>
      positions.some(p => ['LF', 'CF', 'RF', 'OF'].includes(p)),
  },
  {
    key: 'CATCHING',
    label: 'Catching',
    videoCategory: 'CATCHING',
    matches: (positions: string[]) => positions.includes('C'),
  },
] as const;

type PositionKey = (typeof POSITION_OPTIONS)[number]['key'];

/** Sentinel values for the per-bundle "attach to report" picker on the
 *  Save step. `__none__` = save the clip(s) to the player's profile but
 *  don't attach to any report (the historical behavior). `__create__` =
 *  spin up a fresh empty report of the position's type and attach every
 *  clip in this bundle to it. Anything else is treated as an existing
 *  report id. */
const REPORT_NONE = '__none__';
const REPORT_CREATE = '__create__';

/* ── Implement / drill-type tags ──
   Per-position list of "what the athlete is doing" tags surfaced as a
   button bar in the recording step. The selected tag is snapshotted
   onto each clip when recording starts, then concatenated onto the
   saved video's title so coaches can tell at a glance which clip was
   a Dry rep vs a Tee vs a Live BP, etc. */
const IMPLEMENTS_BY_POSITION: Record<PositionKey, readonly string[]> = {
  HITTING:  ['Dry', 'Tee', 'Flips', 'BP', 'Machine', 'Live'],
  PITCHING: ['Warmup', 'Bullpen', 'Live', 'Cool Down'],
  CATCHING: ['Drills', 'Machine', 'Live', 'Throwing'],
  INFIELD:  ['Drills', "GB's", 'Throwing'],
  OUTFIELD: ['Drills', 'Fly Balls', 'Throwing'],
};

function parsePositions(p: Player | null | undefined): string[] {
  if (!p?.positions) return [];
  return p.positions.split(',').map(s => s.trim()).filter(Boolean);
}

/* ── Local clip type ──
   One entry per recording attempt. While the coach is still in the
   session the clip lives in memory only (`blob` + `previewUrl`); on
   END SESSION the coach picks Save (uploads + creates a Video +
   TrainingClip row) or Discard. */
interface LocalClip {
  /** Stable client-side id used as React key + temp-store key. */
  clientId: string;
  playerId: string;
  /** Recorded video blob — typed as webm or mp4 depending on browser. */
  blob: Blob;
  /** object-URL for inline preview (revoked on unmount). */
  previewUrl: string;
  /** Recording duration in seconds (rounded). */
  durationSec: number;
  /** Implement tag in use when this clip was recorded (e.g. "Tee",
   *  "BP", "Bullpen"). Snapshotted at `startRecorder` so a coach can
   *  change the active implement mid-clip without retro-tagging the
   *  already-rolling recording. Empty string when the position has
   *  no implements configured (defensive — every current position
   *  ships with a list, but new positions added later might not). */
  implement: string;
  /** The camera (MediaDeviceInfo.deviceId) this clip was recorded
   *  from. Multi-angle sessions fire N recorders simultaneously, one
   *  per selected camera — each press of "Start Video" generates N
   *  `LocalClip` entries sharing the same player + implement but
   *  differing in `cameraDeviceId` / `cameraLabel`. */
  cameraDeviceId: string;
  /** Friendly OBS-style camera name (e.g. "Side Angle", "Cage Front")
   *  — pulled from Settings → Cameras at snapshot time, falling back
   *  to the browser's reported device label. Appended to the saved
   *  video's title so the gallery reads at a glance. */
  cameraLabel: string;
  /** Identifier shared by every clip recorded in the same Start
   *  Video press. Multi-angle sessions produce N clips per press
   *  (one per active camera) — they share the same `bundleId` so
   *  the Save step can group them as a single "bundle" card with
   *  each angle nested inside. Set to the press's `startedAt`
   *  timestamp (unique per press per player). */
  bundleId: string;
  /** Decision state controlled by the end-session screen. */
  decision: 'pending' | 'saved' | 'discarded';
  /** Filled in once the upload succeeds — points at the new Video. */
  savedVideoId?: string;
  /** Set when an upload is in-flight. */
  uploading?: boolean;
  /** Upload progress 0-100 while `uploading`. */
  uploadPct?: number;
  /** Set on upload failure. */
  uploadError?: string;
  /** The report the saved video was added to (null = profile only). */
  attachedReportId?: string | null;
  /** The video saved, but adding it to the report failed. */
  attachFailed?: boolean;
}

type Step = 'setup' | 'recording' | 'save';

/** A player's report, as the attach picker needs it. */
type ReportLite = { id: string; title: string | null; createdAt: string };

export default function LiveTrainingPage() {
  const { user, isCoach, isLoading } = useAuth();
  const router = useRouter();

  // ── Auth gate (coach-only) ──
  useEffect(() => {
    /* Wait for the session restore — `user` is null (not undefined) while
       auth-context loads, so checking `user === undefined` never paused and
       a hard refresh of this page bounced every coach to /login → /. */
    if (isLoading) return;
    if (!user) { router.replace('/login'); return; }
    if (!isCoach) router.replace('/');
  }, [isLoading, user, isCoach, router]);

  // ── Flow state ──
  const [step, setStep] = useState<Step>('setup');
  const [position, setPosition] = useState<PositionKey | null>(null);
  const [allPlayers, setAllPlayers] = useState<Player[]>([]);
  const [loadingPlayers, setLoadingPlayers] = useState(true);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [session, setSession] = useState<LiveSession | null>(null);
  const [activePlayerId, setActivePlayerId] = useState<string | null>(null);
  const [clips, setClips] = useState<LocalClip[]>([]);
  /* Recorded-this-session list (below the recording screen): which
     bundle is open in the video viewer. */
  const [previewBundleKey, setPreviewBundleKey] = useState<string | null>(null);
  const clipListRef = useRef<HTMLElement | null>(null);
  /* Once the session starts the left rail tucks away (hover the left
     edge to bring it back) so the recording screen gets the full width. */
  useSidebarAutoHide(step !== 'setup');

  /* ── Per-bundle "Attach to report" picker (Save step) ──
     A bundle = every clip recorded on a single Start Video press
     (one per active camera angle). All clips in a bundle share the
     same player + moment in time, so the report attachment is a
     bundle-level choice rather than a per-clip choice. Keyed by
     `bundleKey = clip.bundleId ?? clip.clientId`; the value is one
     of `REPORT_NONE`, `REPORT_CREATE`, or an existing report id.

     `bundleCreatedReports` caches the report id created by the
     FIRST clip of a bundle when the picker is set to `REPORT_CREATE`,
     so subsequent clips in the same bundle attach to that report
     instead of spinning up a fresh one per camera angle. */
  const [bundleReportSel, setBundleReportSel] = useState<Record<string, string>>({});
  const [bundleCreatedReports, setBundleCreatedReports] = useState<Record<string, string>>({});

  /* Cached reports per player, newest first, fetched as soon as the
     session starts. Only reports of the position's type (Hitting clips →
     Hitting reports, etc.), keyed `${videoCategory}:${playerId}` so a
     different position never reuses another type's list. A saved video
     goes on the athlete's MOST RECENT matching report unless the Save
     step picker says otherwise (the same rule as HitTrax / TrackMan). */
  const [reportsByPlayer, setReportsByPlayer] = useState<Record<string, ReportLite[]>>({});
  const reportsRef = useRef<Record<string, ReportLite[]>>({});
  const reportsLoadingRef = useRef<Map<string, Promise<ReportLite[] | null>>>(new Map());
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [, setRecordStartedAt] = useState<number | null>(null);
  /* Currently-selected implement / drill-type tag (e.g. "Tee", "BP",
     "Bullpen"). Editable any time during the recording step; the
     value is snapshotted at `startRecorder` so changes mid-clip
     don't retroactively re-tag the in-flight recording. */
  const [implement, setImplement] = useState<string>('');

  /* Multi-camera state — every detected video input device + which
     ones are active for this session. The selection is multi-pick
     so the coach can record from several angles simultaneously;
     pressing Start Video fires one MediaRecorder per selected
     camera, and each produces its own `LocalClip` row tagged with
     its camera label. Capped at MAX_CAMERAS so the grid layout
     never has to handle more than 4 tiles (1 big / 2 side / 3 row
     / 2×2 — see `.cameraGrid[data-count=...]` rules in the CSS). */
  const MAX_CAMERAS = 4;
  const [availableCameras, setAvailableCameras] = useState<MediaDeviceInfo[]>([]);
  const [selectedCameraIds, setSelectedCameraIds] = useState<string[]>([]);
  /* Track friendly-label changes from the Settings → Cameras panel
     so the recording UI updates live when the coach renames a
     camera mid-session. The state is just a render trigger — the
     actual values come from `getCameraLabel()`. */
  const [, setCameraLabelsVersion] = useState(0);
  useEffect(() => {
    const handler = () => setCameraLabelsVersion((v) => v + 1);
    window.addEventListener('camera-labels:changed', handler);
    /* Names + recording quality are academy-wide: pull the latest. */
    void syncCameraSettings();
    return () => window.removeEventListener('camera-labels:changed', handler);
  }, []);

  // ── Multi-camera refs (Map-keyed by deviceId) ──
  // Streams + recorders + chunks live per-camera so each angle has
  // an independent capture pipeline. Refs (not state) so React
  // re-renders don't tear streams down. The video element refs
  // are also Map-based — one `<video>` preview per selected camera
  // in the recording grid.
  const streamsRef = useRef<Map<string, MediaStream>>(new Map());
  /* Bumped when a camera opens, so its tile re-renders and shows the
     "1080p · 60 fps" badge right away (streamsRef alone doesn't re-render). */
  const [, setStreamsOpened] = useState(0);
  const recordersRef = useRef<Map<string, MediaRecorder>>(new Map());
  const chunksRef = useRef<Map<string, Blob[]>>(new Map());
  const videoElsRef = useRef<Map<string, HTMLVideoElement>>(new Map());

  /* ── 4-second playback delay during recording ─────────────────
     When recording, each camera tile overlays its live <video>
     with a <canvas> that draws frames from `DELAY_MS` ago — so the
     coach sees what happened 4 seconds earlier in real time
     ("delayed mirror"). The MediaRecorder still captures the
     LIVE stream (not the delayed canvas) so saved clips are
     unaffected — this is a display-only buffer for the coach to
     watch the action a beat after it happens. */
  const DELAY_MS = 4000;
  /** Per-camera circular buffer of recent frames. Each entry holds
   *  the capture timestamp + the ImageBitmap; the display loop
   *  picks the frame whose timestamp is closest to `now - DELAY_MS`. */
  const delayBuffersRef = useRef<Map<string, Array<{ ts: number; bitmap: ImageBitmap }>>>(new Map());
  /** Per-camera RAF id for the capture-and-display loop so we can
   *  cancel cleanly when recording stops. */
  const delayRafRef = useRef<Map<string, number>>(new Map());
  /** Canvas refs for the delayed-display overlay tiles. */
  const delayCanvasElsRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
  // Pending player-switch — when the coach clicks another player
  // mid-recording, we stop the recorder and wait for the final
  // dataavailable to fire before swapping `activePlayerId`. This
  // ref holds the queued switch target.
  const pendingSwitchRef = useRef<string | null>(null);
  // Tracks whether this component is still mounted so async
  // recorder callbacks (onstop) can bail out of setState if the
  // user navigated away mid-recording. Cleared on unmount via the
  // effect below.
  const isMountedRef = useRef(true);
  useEffect(() => { isMountedRef.current = true; return () => { isMountedRef.current = false; }; }, []);

  /* Touch / mobile detection (coarse pointer). On phones + tablets we SKIP
     the delayed-mirror frame buffer (see startDelayLoop): buffering ~4s of
     full-resolution ImageBitmaps is hundreds of MB to multiple GB, which
     crashes iOS Safari (hard ~200-400 MB per-tab memory ceiling) the instant
     recording starts. The recording itself reads the live stream, not the
     buffer, so the saved clip is unaffected — mobile just shows the live
     preview instead of the 4-second-delayed mirror. Desktops keep the mirror. */
  const [isCoarsePointer, setIsCoarsePointer] = useState(false);
  useEffect(() => {
    setIsCoarsePointer(
      typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(pointer: coarse)').matches,
    );
  }, []);

  /* Warn before tab-close/refresh while any clip is still undecided or
     mid-upload — recordings live only in memory (object URLs) and are
     lost with the page. In-app navigation can't be guarded by the App
     Router; this covers the destructive browser-level exits. */
  const hasUnsavedClips = clips.some((c) => c.decision === 'pending' || c.uploading);
  useEffect(() => {
    if (!hasUnsavedClips) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasUnsavedClips]);

  // ── Load roster once ──
  useEffect(() => {
    if (!isCoach) return;
    let cancelled = false;
    setLoadingPlayers(true);
    api.getPlayers().then(players => {
      if (cancelled) return;
      setAllPlayers(players);
      setLoadingPlayers(false);
    }).catch(() => {
      if (cancelled) return;
      setLoadingPlayers(false);
    });
    return () => { cancelled = true; };
  }, [isCoach]);

  // ── Roster filtered by picked position ──
  const positionDef = useMemo(
    () => POSITION_OPTIONS.find(p => p.key === position) ?? null,
    [position],
  );
  const eligiblePlayers = useMemo(() => {
    if (!positionDef) return [];
    return allPlayers
      .filter(p => positionDef.matches(parsePositions(p)))
      .sort((a, b) => `${a.firstName} ${a.lastName}`.localeCompare(`${b.firstName} ${b.lastName}`));
  }, [allPlayers, positionDef]);

  const selectedPlayers = useMemo(
    () => allPlayers.filter(p => selectedIds.has(p.id)),
    [allPlayers, selectedIds],
  );

  /* List of implement tags available for the current position. Empty
     when nothing is selected (Step 1) or the position has no
     implements configured. */
  const availableImplements = useMemo<readonly string[]>(
    () => (position ? IMPLEMENTS_BY_POSITION[position] : []) ?? [],
    [position],
  );

  /* Auto-select the first implement whenever the position changes so
     the coach can hit Start Video immediately without first picking
     an implement. Clears when the position is unset. */
  useEffect(() => {
    if (availableImplements.length > 0) {
      setImplement(availableImplements[0]);
    } else {
      setImplement('');
    }
  }, [availableImplements]);
  const activePlayer = useMemo(
    () => selectedPlayers.find(p => p.id === activePlayerId) ?? null,
    [selectedPlayers, activePlayerId],
  );

  /* ── Enumerate cameras when entering the recording step ──
     Browsers require an active getUserMedia grant before
     `enumerateDevices()` will return real `label` fields, so we
     trigger a one-shot permission request on entry. The result
     populates `availableCameras` and auto-selects the first device
     so single-camera coaches don't have to pick manually. */
  useEffect(() => {
    if (step !== 'recording') return;
    let cancelled = false;
    setCameraError(null);

    const enumerate = async () => {
      try {
        /* One-shot permission grant — open a throwaway stream
           against the default camera so subsequent enumerateDevices
           calls return real device labels. We immediately tear the
           stream down because the per-camera streams below will be
           opened fresh with explicit deviceId constraints. */
        const probe = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
        probe.getTracks().forEach((t) => t.stop());
        if (cancelled) return;
        const list = await navigator.mediaDevices.enumerateDevices();
        if (cancelled) return;
        /* Filter out virtual cameras (OBS Virtual Camera, NVIDIA
           Broadcast, Snap Camera, generic "Virtual Camera", etc.)
           since they typically wrap another physical camera and
           recording both at once gives you the same stream twice.
           Match on common label substrings — anything else passes
           through. */
        const VIRTUAL_CAM_PATTERNS = [
          /obs\s*virtual/i,
          /\bvirtual\s*camera\b/i,
          /nvidia\s*broadcast/i,
          /snap\s*camera/i,
          /xsplit\s*vcam/i,
        ];
        const isVirtual = (label: string | undefined) =>
          !!label && VIRTUAL_CAM_PATTERNS.some((re) => re.test(label));
        const videoInputs = list.filter((d) =>
          d.kind === 'videoinput'
          && d.deviceId
          && !isVirtual(d.label),
        );
        setAvailableCameras(videoInputs);
        /* Auto-select the first camera on initial entry so coaches
           with a single device don't have to pick. Coaches with
           multiple cameras can add more via the checkbox bar. */
        setSelectedCameraIds((prev) => {
          if (prev.length > 0) return prev;
          return videoInputs.length > 0 ? [videoInputs[0].deviceId] : [];
        });
      } catch (err: any) {
        if (cancelled) return;
        setCameraError(err?.message || 'Camera access denied');
      }
    };
    enumerate();

    return () => { cancelled = true; };
  }, [step]);

  /* ── Per-camera stream lifecycle ──
     Opens a stream for each `selectedCameraIds` entry, tears down
     any stream whose camera was unchecked. Streams persist across
     recording start/stop so the live preview stays warm and the
     next Start Video press doesn't re-trigger a permission grant. */
  useEffect(() => {
    if (step !== 'recording') return;
    let cancelled = false;

    /* Open streams for newly-selected cameras. */
    const openNeeded = async () => {
      for (const id of selectedCameraIds) {
        if (cancelled) return;
        if (streamsRef.current.has(id)) continue;
        try {
          /* Capped at 1080p (never 4K: most webcams only offer 4K as a
             ~5 fps stills mode, and on iOS it blows Safari's memory).
             Audio comes from the FIRST selected camera only, so the
             session has exactly one audio track. */
          /* openCameraStream: phones / iPads ask for 1080p and REQUIRE 60 fps
             (Safari ignores a soft 60 and records 30; their 120/240 fps
             modes only come at tiny sizes -- the old request recorded
             ~480x360 pitching clips); desktop cameras
             still try 120/240 fps; anything that opens below 720p is
             reopened asking for resolution first. */
          const wantAudio = streamsRef.current.size === 0;
          const stream = await openCameraStream(id, wantAudio);
          if (cancelled) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          streamsRef.current.set(id, stream);
          setStreamsOpened((n) => n + 1);
          /* Attach to a preview element if one exists — the element
             refs are populated by the `<video ref=...>` callbacks
             below as React mounts the grid tiles. If the element
             isn't mounted yet, the attach happens via that ref
             callback once it is. */
          const el = videoElsRef.current.get(id);
          if (el) el.srcObject = stream;
        } catch (err: any) {
          if (cancelled) return;
          setCameraError(err?.message || `Camera access denied for ${id}`);
        }
      }
    };

    /* Tear down streams for cameras no longer in the selected list. */
    const closeRemoved = () => {
      const keep = new Set(selectedCameraIds);
      for (const [id, stream] of streamsRef.current.entries()) {
        if (keep.has(id)) continue;
        try { stream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
        streamsRef.current.delete(id);
        const rec = recordersRef.current.get(id);
        if (rec && rec.state !== 'inactive') {
          try { rec.stop(); } catch { /* ignore */ }
        }
        recordersRef.current.delete(id);
        chunksRef.current.delete(id);
      }
    };

    closeRemoved();
    openNeeded();

    return () => {
      cancelled = true;
    };
  }, [step, selectedCameraIds]);

  /* Final teardown — stop every stream + recorder + delay loop
     when leaving the recording step or unmounting. */
  useEffect(() => {
    if (step !== 'recording') return;
    return () => {
      for (const [, rec] of recordersRef.current.entries()) {
        if (rec.state !== 'inactive') {
          try { rec.stop(); } catch { /* ignore */ }
        }
      }
      recordersRef.current.clear();
      chunksRef.current.clear();
      /* Cancel every running delay-display loop and close pending
         ImageBitmaps so we don't leak GPU memory. */
      for (const rafId of delayRafRef.current.values()) {
        cancelAnimationFrame(rafId);
      }
      delayRafRef.current.clear();
      for (const buffer of delayBuffersRef.current.values()) {
        for (const f of buffer) { try { f.bitmap.close(); } catch { /* ignore */ } }
      }
      delayBuffersRef.current.clear();
      delayCanvasElsRef.current.clear();
      for (const [, stream] of streamsRef.current.entries()) {
        try { stream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
      }
      streamsRef.current.clear();
      videoElsRef.current.clear();
    };
  }, [step]);

  // Revoke object URLs ONCE on unmount (deps `[]`), reading the
  // latest clips array through a ref. The previous version had
  // `[clips]` deps which meant React fired the cleanup from the
  // PREVIOUS effect every time a new clip was appended — that
  // cleanup looped over the OLD clips array and revoked URLs that
  // were still rendered inside the save step's `<video>` elements,
  // breaking the inline previews mid-session.
  const clipsRef = useRef<LocalClip[]>([]);
  useEffect(() => { clipsRef.current = clips; }, [clips]);
  useEffect(() => {
    return () => {
      for (const c of clipsRef.current) {
        try { URL.revokeObjectURL(c.previewUrl); } catch { /* ignore */ }
      }
    };
  }, []);

  // ── Step 1 → Step 2: create the session ──
  const handleStartSession = async () => {
    if (!positionDef || selectedIds.size === 0) return;
    try {
      const created = await api.createLiveSession({
        mode: 'TRAINING',
        position: positionDef.key,
      });
      setSession(created);
      setStep('recording');
      // Auto-select the first roster player so the coach can tap
      // Start Video immediately.
      const first = eligiblePlayers.find(p => selectedIds.has(p.id));
      setActivePlayerId(first?.id ?? null);
    } catch (err: any) {
      setCameraError(`Failed to start session: ${err?.message || err}`);
    }
  };

  /* ── Delay-loop helpers ──────────────────────────────────────
     Each active camera gets a paired capture + display loop that
     reads frames from the live `<video>` element, stores them in
     a rolling buffer, and paints the frame from DELAY_MS ago onto
     the overlay canvas. One `requestAnimationFrame` per camera —
     all browsers we care about handle 4 concurrent rAF loops
     without trouble. Capture uses `createImageBitmap` which is
     async; we guard against frame pile-up with an in-flight flag
     so a slow GPU doesn't queue thousands of pending promises. */
  function startDelayLoop(deviceId: string) {
    const videoEl = videoElsRef.current.get(deviceId);
    const canvasEl = delayCanvasElsRef.current.get(deviceId);
    if (!videoEl || !canvasEl) return;
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return;

    const buffer: Array<{ ts: number; bitmap: ImageBitmap }> = [];
    delayBuffersRef.current.set(deviceId, buffer);
    let captureInFlight = false;

    const tick = () => {
      const now = performance.now();

      /* Capture — pull the current video frame into an ImageBitmap.
         Frame-skip when a previous capture is still resolving so
         the buffer doesn't grow faster than we can drain it. */
      if (
        !captureInFlight
        && videoEl.readyState >= 2
        && videoEl.videoWidth > 0
        && videoEl.videoHeight > 0
      ) {
        captureInFlight = true;
        createImageBitmap(videoEl)
          .then((bitmap) => {
            buffer.push({ ts: now, bitmap });
            /* Trim frames older than DELAY_MS × 1.25 — gives the
               display loop a small safety margin while keeping
               buffer memory bounded. */
            while (buffer.length > 0 && now - buffer[0].ts > DELAY_MS * 1.25) {
              try { buffer.shift()!.bitmap.close(); } catch { /* ignore */ }
            }
            captureInFlight = false;
          })
          .catch(() => { captureInFlight = false; });
      }

      /* Display — find the most recent frame whose timestamp is at
         or before `now - DELAY_MS` and paint it onto the canvas. If
         the buffer is still warming up (first 4 seconds), the
         canvas stays blank with a "Buffering delay…" overlay
         shown via CSS until at least one frame qualifies. */
      const targetTs = now - DELAY_MS;
      let displayBitmap: ImageBitmap | null = null;
      for (const f of buffer) {
        if (f.ts <= targetTs) displayBitmap = f.bitmap;
        else break;
      }
      if (displayBitmap) {
        /* Sync canvas pixel size to the bitmap so we draw at the
           source resolution. CSS handles fitting it to the tile. */
        if (canvasEl.width !== displayBitmap.width) canvasEl.width = displayBitmap.width;
        if (canvasEl.height !== displayBitmap.height) canvasEl.height = displayBitmap.height;
        ctx.drawImage(displayBitmap, 0, 0);
        canvasEl.dataset.warm = '1';
      }

      delayRafRef.current.set(deviceId, requestAnimationFrame(tick));
    };
    delayRafRef.current.set(deviceId, requestAnimationFrame(tick));
  }

  function stopDelayLoop(deviceId: string) {
    const rafId = delayRafRef.current.get(deviceId);
    if (rafId != null) cancelAnimationFrame(rafId);
    delayRafRef.current.delete(deviceId);

    const buffer = delayBuffersRef.current.get(deviceId);
    if (buffer) {
      for (const f of buffer) {
        try { f.bitmap.close(); } catch { /* ignore */ }
      }
    }
    delayBuffersRef.current.delete(deviceId);

    /* Clear the canvas back to transparent so the live <video>
       underneath shows again. Also drop the warm flag so the
       "Buffering…" overlay reappears on the next recording. */
    const canvasEl = delayCanvasElsRef.current.get(deviceId);
    if (canvasEl) {
      const ctx = canvasEl.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
      delete canvasEl.dataset.warm;
    }
  }

  // ── Step 2: recording controls (multi-camera) ──
  const startRecorder = () => {
    if (!activePlayerId) return;
    /* Build the active-camera list — only cameras whose stream is
       actually open get a recorder. Skips selected-but-not-yet-
       opened cameras (e.g. permission pending) without dropping the
       whole Start press. */
    const activeIds = selectedCameraIds.filter((id) => streamsRef.current.has(id));
    if (activeIds.length === 0) return;

    // Pick the broadest-supported video MIME for MediaRecorder. webm
    // works on Chrome/Edge/Firefox; Safari falls back to mp4 with
    // no explicit MIME (the empty-string options below).
    const mimeCandidates = [
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
      'video/mp4',
    ];
    const mime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';

    /* Snapshot the shared per-press values ONCE so every recorder's
       onstop callback closes over the same player + implement
       context — even if the coach switches mid-clip, every angle
       saved for this press belongs to the same logical recording. */
    const startedAt = Date.now();
    const playerIdSnapshot = activePlayerId;
    const implementSnapshot = implement;
    /* One bundle id per Start Video press — every angle recorded
       during this press carries the same id so the Save step can
       group them as a bundle card. Use `playerId-startedAt` so the
       id is human-debuggable in the React tree if needed. */
    const bundleId = `${playerIdSnapshot}-${startedAt}`;
    /* Track how many recorders still need to drain so we know when
       the press's full set of clips has landed. Used to complete a
       queued player-switch only after every angle's onstop has
       finalized. */
    let pendingStops = activeIds.length;

    for (const deviceId of activeIds) {
      const stream = streamsRef.current.get(deviceId);
      if (!stream) { pendingStops--; continue; }
      /* Inspect the resolution + frame rate the camera actually
         negotiated (often lower than the 4K @ 240 we requested via
         `getUserMedia` — see the stream-open effect). Use them to
         scale the MediaRecorder bitrate against the source's
         pixels-per-second so the encoded clip preserves the
         per-frame quality of whatever the camera opened at.

         Bits-per-pixel target: 0.10 bpp is a balanced H.264 / VP9
         quality point — visually transparent for swing / pitch
         review at typical viewing distances. Multiply by total
         pixels-per-second (width × height × fps) to get the bitrate
         the encoder needs. Clamped between 3.5 Mbps (low-end webcams
         on 720p30) and 60 Mbps (4K @ 120 ceiling — beyond this the
         file size dwarfs the perceived gain on H.264 / VP9).

         Sample bitrates the formula lands on:
           720p  @ 30  →  ~3.5 Mbps (floored)
           1080p @ 30  →  ~6.2 Mbps
           1080p @ 60  →  ~12.4 Mbps
           1080p @ 120 →  ~24.9 Mbps
           1080p @ 240 →  ~49.8 Mbps
           4K    @ 30  →  ~24.9 Mbps
           4K    @ 60  →  ~49.8 Mbps
           4K    @ 120 →  60 Mbps (capped) */
      const videoTrack = stream.getVideoTracks()[0];
      const trackSettings = videoTrack?.getSettings();
      const negotiatedWidth  = trackSettings?.width      ?? 1920;
      const negotiatedHeight = trackSettings?.height     ?? 1080;
      const negotiatedFps    = trackSettings?.frameRate  ?? 30;
      const pixelsPerSecond = negotiatedWidth * negotiatedHeight * negotiatedFps;
      const videoBitsPerSecond = Math.max(
        3_500_000,
        Math.min(60_000_000, Math.round(pixelsPerSecond * 0.10)),
      );
      const recorderOpts: MediaRecorderOptions = {
        ...(mime ? { mimeType: mime } : {}),
        videoBitsPerSecond,
      };
      const recorder = new MediaRecorder(stream, recorderOpts);
      const chunks: Blob[] = [];
      chunksRef.current.set(deviceId, chunks);

      const cameraDevice = availableCameras.find((c) => c.deviceId === deviceId);
      const cameraLabelSnapshot = getCameraLabel(
        deviceId,
        cameraDevice?.label || 'Camera',
      );

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: mime || 'video/webm' });
        chunksRef.current.delete(deviceId);
        const finalize = () => {
          pendingStops--;
          if (pendingStops === 0 && pendingSwitchRef.current) {
            const next = pendingSwitchRef.current;
            pendingSwitchRef.current = null;
            setActivePlayerId(next);
          }
        };
        if (!playerIdSnapshot || blob.size === 0) { finalize(); return; }
        // Component unmounted while the recorder was stopping (user
        // navigated away). Skip the setState to avoid a "set state
        // on unmounted component" warning and drop the orphan clip.
        if (!isMountedRef.current) { finalize(); return; }
        const duration = Math.round((Date.now() - startedAt) / 1000);
        const previewUrl = URL.createObjectURL(blob);
        setClips((prev) => [
          ...prev,
          {
            clientId: `${playerIdSnapshot}-${deviceId}-${Date.now()}`,
            playerId: playerIdSnapshot,
            blob,
            previewUrl,
            durationSec: duration,
            implement: implementSnapshot,
            cameraDeviceId: deviceId,
            cameraLabel: cameraLabelSnapshot,
            bundleId,
            decision: 'pending',
          },
        ]);
        finalize();
      };
      recorder.start();
      recordersRef.current.set(deviceId, recorder);
      /* Kick off the 4-second display delay for this camera. The
         capture loop reads frames from the same `<video>` element
         the MediaRecorder is sourcing from, so the recording is
         unaffected — only the on-screen preview lags.
         Skipped on touch devices: the full-res ImageBitmap buffer is a
         multi-GB memory bomb that crashes iOS Safari on record start. */
      if (!isCoarsePointer) startDelayLoop(deviceId);
    }

    setRecordStartedAt(Date.now());
    setRecording(true);
  };

  const stopRecorder = () => {
    /* Stop every active recorder. The per-recorder `onstop`
       callbacks above each append their own `LocalClip` row and
       decrement the shared `pendingStops` counter so a queued
       player-switch happens only after every angle has drained. */
    for (const [, rec] of recordersRef.current.entries()) {
      if (rec.state !== 'inactive') {
        try { rec.stop(); } catch { /* ignore */ }
      }
    }
    /* Tear down every delay loop — drops the ImageBitmap buffers
       and reveals the live <video> underneath each tile again. */
    for (const deviceId of Array.from(delayRafRef.current.keys())) {
      stopDelayLoop(deviceId);
    }
    /* Clear the recorders map so the next Start press creates a
       fresh set (the streams stay open for fast subsequent
       starts). */
    recordersRef.current.clear();
    setRecording(false);
    setRecordStartedAt(null);
  };

  const handleSelectPlayer = (playerId: string) => {
    if (playerId === activePlayerId) return;
    if (recording) {
      // Queue the switch — the recorder's onstop handler will
      // complete the player swap after the final blob is flushed.
      pendingSwitchRef.current = playerId;
      stopRecorder();
      return;
    }
    setActivePlayerId(playerId);
  };

  const handleEndSession = () => {
    /* Still rolling: the stopped clip lands a moment later (recorder
       onstop), so always go to the Save step to decide on it. */
    if (recording) {
      stopRecorder();
      setStep('save');
      return;
    }
    /* Skip the Save step when there's nothing left to decide — nothing
       recorded, or every clip already saved / discarded from the
       recorded list during the session. Uploads still in flight keep
       the Save step (its Finish button waits for them). */
    const undecided = clips.some(c => c.decision === 'pending' || c.uploading);
    if (!undecided && session) {
      api.endLiveSession(session.id).catch(() => { /* ignore */ });
      // /videos is the canonical landing now (the standalone /live
      // picker was retired from the sidebar).
      router.push('/videos');
      return;
    }
    setStep('save');
  };

  /* Fetch (once) a player's reports of this position's type, newest
     first. Shared by the session-start prefetch below and by Save, so a
     Save pressed before the prefetch lands waits on the same request.
     A failed fetch caches nothing (the next call retries). */
  const loadReports = useCallback((playerId: string): Promise<ReportLite[] | null> => {
    if (!positionDef) return Promise.resolve(null);
    const category = positionDef.videoCategory;
    const key = `${category}:${playerId}`;
    const cached = reportsRef.current[key];
    if (cached) return Promise.resolve(cached);
    const inFlight = reportsLoadingRef.current.get(key);
    if (inFlight) return inFlight;
    const req = api.getPlayerReports(playerId, category)
      .then((rows: any[]) => {
        const list: ReportLite[] = rows
          .map((r) => ({ id: r.id, title: r.title ?? null, createdAt: r.createdAt }))
          .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
        reportsRef.current = { ...reportsRef.current, [key]: list };
        setReportsByPlayer(prev => ({ ...prev, [key]: list }));
        return list;
      })
      .catch(() => null)
      .finally(() => { reportsLoadingRef.current.delete(key); });
    reportsLoadingRef.current.set(key, req);
    return req;
  }, [positionDef]);

  /* Prefetch as soon as the session starts, so each recorded video can
     show which report it will go on before the coach presses Save. */
  useEffect(() => {
    if (step === 'setup' || !positionDef) return;
    const ids = new Set([...selectedPlayers.map(p => p.id), ...clips.map(c => c.playerId)]);
    ids.forEach((id) => { void loadReports(id); });
  }, [step, positionDef, selectedPlayers, clips, loadReports]);

  const reportsFor = (playerId: string): ReportLite[] | undefined =>
    positionDef ? reportsByPlayer[`${positionDef.videoCategory}:${playerId}`] : undefined;
  /** Where a bundle's videos go: the Save-step pick, else the athlete's
   *  most recent report of this type, else the profile only. */
  const bundleTarget = (bundleKey: string, playerId: string): string =>
    bundleReportSel[bundleKey] ?? reportsFor(playerId)?.[0]?.id ?? REPORT_NONE;
  /** "Assessment 1 — 12/3/2026" (untitled: "Hitting Report — 12/3/2026"). */
  const reportLabel = (r: ReportLite) =>
    `${r.title?.trim() || `${positionDef?.label ?? ''} Report`} — ${new Date(r.createdAt).toLocaleDateString(undefined, tzOpt())}`;

  // ── Step 3: save clips ──
  const handleSaveClip = async (clientId: string) => {
    const clip = clips.find(c => c.clientId === clientId);
    if (!clip || !session || !positionDef) return;
    const player = selectedPlayers.find(p => p.id === clip.playerId);
    if (!player) return;

    setClips(prev => prev.map(c => c.clientId === clientId ? { ...c, uploading: true, uploadPct: 0, uploadError: undefined } : c));
    try {
      // 1) Upload the recorded blob to /videos/upload as a File.
      //    MediaRecorder produces a Blob, so wrap it in a File for
      //    the multipart upload (videos.controller.ts requires a
      //    file with a name).
      const ext = clip.blob.type.includes('mp4') ? 'mp4' : 'webm';
      const file = new File(
        [clip.blob],
        `live-${player.lastName}-${player.firstName}-${clip.clientId}.${ext}`,
        { type: clip.blob.type || 'video/webm' },
      );
      /* Title format: "Training - Hitting - Tee - Side Angle" —
         bookended by simple hyphens so the saved clip reads cleanly
         across the in-app video library, PDF filenames, and any
         future export. The implement tag is appended with a
         trailing " - <tag>" when present; the camera label is
         appended after the implement so the angle is the last
         tag the eye lands on (most relevant when scanning a
         multi-angle gallery row). */
      const implementSuffix = clip.implement ? ` - ${clip.implement}` : '';
      const cameraSuffix = clip.cameraLabel ? ` - ${clip.cameraLabel}` : '';
      const video = await api.uploadVideo(
        file,
        player.id,
        `Training - ${positionDef.label}${implementSuffix}${cameraSuffix}`,
        positionDef.videoCategory,
        undefined,
        /* Progress shows on the Save button in the recorded list. */
        (pct) => setClips(prev => prev.map(c => (
          c.clientId === clientId && c.uploadPct !== pct ? { ...c, uploadPct: pct } : c
        ))),
      );
      // 2) Create the TrainingClip row linking session ↔ player ↔ video.
      await api.createTrainingClip(session.id, {
        playerId: player.id,
        videoId: video.id,
      });

      /* 3) Add the video to a report. Default = the athlete's most recent
          report of this position's type (fetched at session start; a
          Save pressed before that lands waits on the same request). The
          Save step's per-bundle picker can override it: another report,
          "No report", or "+ Create new" (the FIRST clip of the bundle
          creates it and caches the id in `bundleCreatedReports`, so the
          other angles join the same report). No matching report at all →
          profile only. Every angle of one Start Video press lands on the
          same report.

          `attachReportVideo` appends server-side under a row lock, so
          saves finishing at the same moment can't drop each other. A
          failed attach doesn't fail the save — the video is already on
          the profile; the row says so. */
      const bundleKey = clip.bundleId ?? clip.clientId;
      const picked = bundleReportSel[bundleKey];
      let reportIdToAttach: string | null = null;
      if (picked === undefined) {
        reportIdToAttach = (await loadReports(player.id))?.[0]?.id ?? null;
      } else if (picked === REPORT_CREATE) {
        const cached = bundleCreatedReports[bundleKey];
        if (cached) {
          reportIdToAttach = cached;
        } else if (user) {
          const created = await api.createReport({
            playerId:    player.id,
            createdById: user.id,
            reportType:  positionDef.videoCategory,
            title:       `Training — ${positionDef.label} — ${new Date().toLocaleDateString(undefined, tzOpt())}`,
            content:     '{}',
          });
          reportIdToAttach = created.id;
          setBundleCreatedReports(prev => ({ ...prev, [bundleKey]: created.id }));
          /* It's now the athlete's most recent report: later videos that
             follow the default go on it too. */
          const key = `${positionDef.videoCategory}:${player.id}`;
          const list = [
            { id: created.id, title: created.title ?? null, createdAt: created.createdAt ?? new Date().toISOString() },
            ...(reportsRef.current[key] ?? []),
          ];
          reportsRef.current = { ...reportsRef.current, [key]: list };
          setReportsByPlayer(prev => ({ ...prev, [key]: list }));
        }
      } else if (picked !== REPORT_NONE) {
        reportIdToAttach = picked;
      }
      let attachFailed = false;
      if (reportIdToAttach) {
        try {
          await api.attachReportVideo(reportIdToAttach, {
            id: video.id,
            name: video.title || file.name,
            size: file.size,
            url: video.originalUrl || undefined,
          });
        } catch {
          attachFailed = true;
        }
      }

      setClips(prev => prev.map(c => c.clientId === clientId ? {
        ...c, uploading: false, decision: 'saved', savedVideoId: video.id,
        attachedReportId: attachFailed ? null : reportIdToAttach, attachFailed,
      } : c));
    } catch (err: any) {
      setClips(prev => prev.map(c => c.clientId === clientId ? { ...c, uploading: false, uploadError: err?.message || 'Upload failed' } : c));
    }
  };

  const handleDiscardClip = (clientId: string) => {
    setClips(prev => prev.map(c => c.clientId === clientId ? { ...c, decision: 'discarded' } : c));
  };

  /* ── Recorded-this-session list (bundle = one Start Video press,
     one clip per camera angle) ── */
  const bundles = useMemo(() => {
    const map = new Map<string, LocalClip[]>();
    for (const c of clips) {
      const key = c.bundleId || c.clientId;
      const arr = map.get(key) ?? [];
      arr.push(c);
      map.set(key, arr);
    }
    return Array.from(map.entries()).map(([key, items]) => ({ key, clips: items }));
  }, [clips]);
  /* Save every undecided angle of a bundle, one at a time (each upload
     attaches to the same report when one is picked on the Save step). */
  const handleSaveBundle = async (key: string) => {
    const pending = clips.filter(c => (c.bundleId || c.clientId) === key && c.decision === 'pending' && !c.uploading);
    for (const c of pending) {
      await handleSaveClip(c.clientId);
    }
  };
  const handleDiscardBundle = (key: string) => {
    setClips(prev => prev.map(c => (
      (c.bundleId || c.clientId) === key && c.decision === 'pending' && !c.uploading
        ? { ...c, decision: 'discarded' } : c
    )));
  };
  const handleUndoDiscardBundle = (key: string) => {
    setClips(prev => prev.map(c => (
      (c.bundleId || c.clientId) === key && c.decision === 'discarded' ? { ...c, decision: 'pending' } : c
    )));
  };
  const recordedCount = bundles.filter(b => b.clips.some(c => c.decision !== 'discarded')).length;

  /* Finish-Session gate: a clip is "decided" ONLY when its decision
   *  is no longer pending AND it isn't mid-upload. The previous
   *  predicate `(decision !== 'pending' || c.uploading)` treated an
   *  in-flight upload as "decided", which let the Finish button
   *  enable while saves were still streaming bytes — clicking it
   *  would route away and abort the fetch. */
  const allDecisionsMade = clips.every(c => c.decision !== 'pending' && !c.uploading);
  const handleFinishSession = async () => {
    if (session) {
      try { await api.endLiveSession(session.id); } catch { /* ignore */ }
    }
    router.push('/videos');
  };

  // ── Render gates ──
  if (isLoading || !user || !isCoach) return null;

  /* Title banner — the Setup / Record / Save steps ride on its right. */
  const header = (
    <EduHeader
      tone="light"
      chipInline
      icon={<IconTraining />}
      eyebrow="Session Capture"
      title="Session Video"
      subtitle={
        step === 'setup' ? 'Pick a position and roster' :
        step === 'recording' ? `${positionDef?.label} session in progress` :
        'Save or discard recordings'
      }
      actions={(
        <div className={styles.headerSteps} aria-label="Session steps">
          {(['setup', 'recording', 'save'] as Step[]).map((s, i) => (
            <div
              key={s}
              className={`${styles.stepDot} ${step === s ? styles.stepDotActive : ''}`}
              aria-current={step === s ? 'step' : undefined}
            >
              <span>{i + 1}</span>
              <em>{s === 'setup' ? 'Setup' : s === 'recording' ? 'Record' : 'Save'}</em>
            </div>
          ))}
        </div>
      )}
    />
  );

  return (
    <div className={`${eduStyles.page} ${dashStyles.coachDash} ${pageStyles.page}`}>
      {step !== 'recording' && header}

      {/* ──────────── STEP 1 — SETUP ──────────── */}
      {step === 'setup' && (
        <>
          {/* `data-panel-kind` markers let the light-theme stylesheet
              tune EACH workflow panel independently — Position / Save
              wear the near-white "interior sub-bubble" fill
              (`--bubble-chrome-bg`), while the Athletes (player-select)
              panel wears the cool-slate "outer frame" fill
              (`--panel-bg-light`) so it visually pairs with the Player
              Name bubble on the athlete profile. Without the markers
              every `.panel` would render identical and the
              picker-vs-action hierarchy wouldn't read. */}
          <section className={`${styles.panel} ${theme.bubble}`} data-panel-kind="position">
            <div className={styles.panelHead}>
              <h2 className={styles.panelTitle}>Position &amp; Athletes</h2>
              {position && <span className={styles.countChip}>{selectedIds.size} selected</span>}
            </div>
            <div className={styles.setupFields}>
              <PositionDropdown
                value={position}
                onChange={(key) => {
                  if (key === position) return;
                  setPosition(key);
                  setSelectedIds(new Set());
                }}
              />
              <AthleteDropdown
                players={eligiblePlayers}
                selected={selectedIds}
                onChange={setSelectedIds}
                disabled={!position}
                loading={loadingPlayers}
              />
            </div>
            {position && !loadingPlayers && eligiblePlayers.length === 0 && (
              <div className={styles.dim}>No athletes match this position. Add one in Athletes first.</div>
            )}
          </section>

          <div className={styles.actionsRow}>
            <Link href="/videos" className={styles.secondaryBtn}>← Back</Link>
            <button
              type="button"
              className={styles.primaryBtn}
              disabled={!positionDef || selectedIds.size === 0}
              onClick={handleStartSession}
            >
              Start Session
            </button>
          </div>
        </>
      )}

      {/* ──────────── STEP 2 — RECORDING ──────────── */}
      {/* The stage (title banner + roster + camera + controls) fills the
          screen exactly, so recording needs no scrolling. The videos
          recorded this session sit just below it — scroll down to them. */}
      {step === 'recording' && (
        <>
        <div className={styles.sessionStage}>
        {header}
        <div className={styles.recordLayout}>
          {/* Roster column */}
          <aside className={`${styles.rosterColumn} ${theme.bubble}`}>
            <div className={styles.rosterColumnHead}>Roster</div>
            <div className={styles.rosterColumnList}>
              {selectedPlayers.map(p => {
                const isActive = p.id === activePlayerId;
                const playerClips = bundles.filter(b => b.clips[0].playerId === p.id
                  && b.clips.some(c => c.decision !== 'discarded')).length;
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={`${styles.rosterColumnRow} ${isActive ? styles.rosterColumnRowActive : ''}`}
                    onClick={() => handleSelectPlayer(p.id)}
                  >
                    <span className={styles.rosterColumnName}>{p.firstName} {p.lastName}</span>
                    {playerClips > 0 && (
                      <span className={styles.rosterColumnCount}>{playerClips} video{playerClips === 1 ? '' : 's'}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Camera + record column */}
          <section className={`${styles.cameraColumn} ${theme.bubble}`}>
            {/* One toolbar line above the video, left → right:
                  Athlete · Start/Stop Video · Practice · Cameras · End Session
                (wraps to two / three lines on narrow screens — container
                query in the CSS). The practice type can change mid-recording
                (it applies to the NEXT clip — the rolling one keeps its
                snapshot, see `implementSnapshot`); cameras lock while
                recording so every angle of a press is captured. Camera names
                come from Settings → Cameras, falling back to the browser's
                device label; this re-renders when they're renamed
                (`camera-labels:changed`). */}
            <div className={`${styles.stageToolbar} ${availableImplements.length === 0 ? styles.stageToolbarNoPractice : ''}`}>
              <div
                className={styles.stageAthlete}
                title={activePlayer ? `${activePlayer.firstName} ${activePlayer.lastName}` : undefined}
              >
                <span className={styles.stageDdLabel}>Athlete</span>
                {activePlayer
                  ? <strong className={styles.stageAthleteName}>{activePlayer.firstName} {activePlayer.lastName}</strong>
                  : <span className={`${styles.stageAthleteName} ${styles.ddPlaceholder}`}>Pick from the roster</span>}
              </div>
              {!recording ? (
                <button
                  type="button"
                  /* Disable unless we have an active player AND at least
                     one camera stream open. Without an open stream there's
                     nothing to record; this keeps the coach from pressing
                     Start while permission is still pending or the stream
                     is dead. */
                  disabled={
                    !activePlayer
                    || !!cameraError
                    || selectedCameraIds.length === 0
                    || !selectedCameraIds.some((id) => streamsRef.current.has(id))
                  }
                  onClick={startRecorder}
                  className={`${styles.primaryBtn} ${styles.stageBtn} ${styles.stageStartBtn}`}
                >
                  ● Start Video
                </button>
              ) : (
                <button
                  type="button"
                  onClick={stopRecorder}
                  className={`${styles.dangerBtn} ${styles.stageBtn} ${styles.stageStartBtn}`}
                >
                  ■ Stop Video
                </button>
              )}
              {availableImplements.length > 0 && (
                <PracticeDropdown
                  className={styles.stagePractice}
                  options={availableImplements}
                  value={implement}
                  onChange={setImplement}
                />
              )}
              <CameraDropdown
                className={styles.stageCameras}
                cameras={availableCameras.map((cam, i) => ({
                  id: cam.deviceId,
                  label: getCameraLabel(cam.deviceId, cam.label || `Camera ${i + 1}`),
                }))}
                selected={selectedCameraIds}
                onChange={setSelectedCameraIds}
                max={MAX_CAMERAS}
                locked={recording}
              />
              <button
                type="button"
                className={`${styles.secondaryBtn} ${styles.stageBtn} ${styles.stageEndBtn}`}
                onClick={handleEndSession}
              >
                End Session
              </button>
            </div>

            {/* Multi-angle preview grid — one tile per selected
                camera. Tiles auto-fit so 1 cam fills the column,
                2 cams split 50/50, 3 wrap to two rows, etc. Each
                video element registers itself in `videoElsRef` via
                the ref callback below so the stream lifecycle
                effect can attach `srcObject` once the stream lands. */}
            {cameraError ? (
              /* Inside a frame: the error box is absolutely positioned and
                 used to cover the feed + camera pills above it. */
              <div className={styles.cameraFrame}>
                <div className={styles.cameraError}>
                  <strong>Camera blocked:</strong>&nbsp;{cameraError}
                </div>
              </div>
            ) : selectedCameraIds.length === 0 ? (
              <div className={styles.cameraFrame}>
                <div className={styles.cameraError}>
                  Pick at least one camera from the Cameras menu above to start recording.
                </div>
              </div>
            ) : (
              <div
                className={styles.cameraGrid}
                /* `data-count` drives the per-count layout in CSS:
                     1 → one big tile (full width)
                     2 → two tiles side-by-side
                     3 → three tiles in a row
                     4 → 2 × 2 grid
                   Clamped to MAX_CAMERAS so the attribute never
                   exceeds the layouts the CSS knows how to draw. */
                data-count={Math.min(selectedCameraIds.length, MAX_CAMERAS)}
              >
                {selectedCameraIds.map((deviceId) => {
                  const cam = availableCameras.find((c) => c.deviceId === deviceId);
                  const label = getCameraLabel(
                    deviceId,
                    cam?.label || 'Camera',
                  );
                  /* Read the negotiated frame rate the camera
                     actually delivered — usually lower than the
                     120 fps we asked for. Surfaces on the tile so
                     coaches can confirm whether they're getting
                     slow-mo quality (≥100) or only standard
                     (≤60). Defaults to "—" when the track hasn't
                     reported settings yet. */
                  const stream = streamsRef.current.get(deviceId);
                  /* Resolution too ("1080p · 60 fps"): a clip recorded small
                     can never be made sharp later, so coaches can see it. */
                  const fpsLabel = describeStream(stream);
                  return (
                    <div
                      key={deviceId}
                      className={styles.cameraFrame}
                      /* `data-recording` flips the CSS that hides
                         the live <video> behind the delayed canvas
                         while recording, so the coach watches the
                         4-second-old footage instead of the live
                         feed. The MediaRecorder still reads the
                         live <video> for the actual save. */
                      /* On touch devices the delayed-mirror buffer is
                         skipped (memory), so keep showing the live feed
                         instead of switching to the never-painted canvas. */
                      data-recording={recording && !isCoarsePointer ? '1' : undefined}
                    >
                      <video
                        ref={(el) => {
                          if (el) {
                            videoElsRef.current.set(deviceId, el);
                            /* Attach the existing stream (if any)
                               so freshly-mounted tiles pick up the
                               live preview without waiting for the
                               selectedCameraIds effect to re-fire. */
                            const stream = streamsRef.current.get(deviceId);
                            if (stream && el.srcObject !== stream) {
                              el.srcObject = stream;
                            }
                          } else {
                            videoElsRef.current.delete(deviceId);
                          }
                        }}
                        autoPlay
                        playsInline
                        muted
                        className={styles.cameraVideo}
                      />
                      {/* Delayed-display canvas — sits on top of the
                          live <video> while recording. Painted by
                          `startDelayLoop` with frames from
                          `DELAY_MS` ago. Hidden when not
                          recording (CSS keyed off `data-recording`). */}
                      <canvas
                        ref={(el) => {
                          if (el) delayCanvasElsRef.current.set(deviceId, el);
                          else delayCanvasElsRef.current.delete(deviceId);
                        }}
                        className={styles.cameraDelayedCanvas}
                      />
                      {/* "Buffering 4s delay…" overlay — visible
                          during recording until the first delayed
                          frame lands on the canvas (signaled by
                          `data-warm="1"` on the canvas). A sibling
                          div, not a canvas pseudo-element, because
                          `::before` doesn't render on replaced
                          elements like <canvas>. */}
                      <div className={styles.cameraBufferingOverlay}>
                        Buffering 4s delay…
                      </div>
                      {/* Per-tile label so the coach knows which
                          angle each preview is. The negotiated
                          fps chip sits to its right so coaches
                          can spot at a glance whether they got
                          120 fps slow-mo or fell back to 60/30. */}
                      <span className={styles.cameraTileLabel}>
                        {label}
                        {fpsLabel && (
                          <span className={styles.cameraTileFps}>{fpsLabel}</span>
                        )}
                      </span>
                      {recording && (
                        <>
                          <span className={styles.recDot}>● REC</span>
                          {/* "DELAYED 4s" chip pinned next to REC so
                              the coach knows the preview is lagged
                              and the buffering window isn't a
                              latency bug. */}
                          <span className={styles.delayBadge}>DELAY 4s</span>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
        </div>

        {/* ── Recorded this session ── newest first. Tap a video to play
            it (every angle, synced); Save uploads it to the athlete's
            profile now, Discard drops it (Undo until the session ends). */}
        <section
          ref={clipListRef}
          className={`${styles.panel} ${theme.bubble} ${styles.sessionClips}`}
          data-panel-kind="save"
        >
          <div className={styles.panelHead}>
            <h2 className={styles.panelTitle}>Recorded This Session</h2>
            <span className={styles.countChip}>
              {recordedCount} video{recordedCount === 1 ? '' : 's'}
              {' · '}{bundles.filter(b => b.clips.every(c => c.decision === 'saved')).length} saved
            </span>
          </div>
          {bundles.length === 0 ? (
            <div className={styles.dim}>Nothing recorded yet. Each video you record shows up here to save or discard.</div>
          ) : (
            <div className={styles.sessionClipList}>
              {[...bundles].reverse().map(({ key, clips: bc }) => {
                const first = bc[0];
                const player = selectedPlayers.find(p => p.id === first.playerId);
                const tsMatch = key.match(/-(\d{10,})$/);
                const recordedAt = tsMatch
                  ? new Date(Number(tsMatch[1])).toLocaleTimeString([], { ...tzOpt(), hour: 'numeric', minute: '2-digit' })
                  : null;
                const uploading = bc.filter(c => c.uploading);
                const pending = bc.filter(c => c.decision === 'pending' && !c.uploading);
                const allSaved = bc.every(c => c.decision === 'saved');
                const allDiscarded = bc.every(c => c.decision === 'discarded');
                const errors = bc.filter(c => c.uploadError && c.decision === 'pending');
                const pct = uploading.length
                  ? Math.round(uploading.reduce((sum, c) => sum + (c.uploadPct ?? 0), 0) / uploading.length)
                  : 0;
                const duration = Math.max(...bc.map(c => c.durationSec));
                const angleNames = bc.map(c => c.cameraLabel || 'Camera').join(' · ');
                /* Which report this video goes on (or went on). */
                const reports = reportsFor(first.playerId);
                const findLabel = (id: string) => {
                  const r = reports?.find(x => x.id === id);
                  return r ? reportLabel(r) : `${positionDef?.label ?? ''} report`;
                };
                const savedClip = bc.find(c => c.decision === 'saved');
                const attachFailed = bc.some(c => c.attachFailed);
                let reportLine: string | null = null;
                if (allDiscarded || !positionDef) {
                  reportLine = null;
                } else if (savedClip && !uploading.length && !pending.length) {
                  reportLine = savedClip.attachedReportId
                    ? `On report: ${findLabel(savedClip.attachedReportId)}`
                    : attachFailed ? null : 'Saved to the profile only';
                } else {
                  const target = bundleTarget(key, first.playerId);
                  reportLine = target === REPORT_CREATE ? `Goes on: a new ${positionDef.label} report`
                    : target !== REPORT_NONE ? `Goes on: ${findLabel(target)}`
                    : bundleReportSel[key] === REPORT_NONE ? 'Goes on: the profile only'
                    : reports ? `No ${positionDef.label} report yet — saves to the profile only`
                    : 'Finding the latest report…';
                }
                return (
                  <div
                    key={key}
                    className={`${styles.sessionClipRow} ${allDiscarded ? styles.sessionClipRowDiscarded : ''}`}
                  >
                    <button
                      type="button"
                      className={styles.sessionClipThumb}
                      onClick={() => setPreviewBundleKey(key)}
                      aria-label={`Play ${player ? `${player.firstName} ${player.lastName}` : 'video'}${first.implement ? ` — ${first.implement}` : ''}`}
                    >
                      <video src={`${first.previewUrl}#t=0.1`} muted playsInline preload="auto" tabIndex={-1} />
                      <span className={styles.sessionClipPlay} aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.4-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" /></svg>
                      </span>
                      <span className={styles.sessionClipDur}>{duration}s</span>
                      {bc.length > 1 && <span className={styles.sessionClipAngles}>{bc.length} angles</span>}
                    </button>
                    <div className={styles.sessionClipInfo}>
                      <div className={styles.sessionClipName}>
                        {player ? `${player.firstName} ${player.lastName}` : 'Unknown athlete'}
                      </div>
                      <div className={styles.sessionClipMeta}>
                        {[first.implement, angleNames, recordedAt].filter(Boolean).join(' · ')}
                      </div>
                      {reportLine && <div className={styles.sessionClipReport} title={reportLine}>{reportLine}</div>}
                      {attachFailed && (
                        <div className={styles.clipError}>Saved to the profile, but it couldn&apos;t be added to the report.</div>
                      )}
                      {errors.length > 0 && (
                        <div className={styles.clipError}>Save failed: {errors[0].uploadError}. Try again.</div>
                      )}
                    </div>
                    <div className={styles.sessionClipActions}>
                      {uploading.length > 0 ? (
                        <button type="button" className={styles.primaryBtn} disabled>
                          Saving… {pct}%
                        </button>
                      ) : allSaved ? (
                        <span className={styles.clipSaved}>✓ Saved</span>
                      ) : allDiscarded ? (
                        <>
                          <span className={styles.clipDiscarded}>Discarded</span>
                          <button type="button" className={styles.secondaryBtn} onClick={() => handleUndoDiscardBundle(key)}>
                            Undo
                          </button>
                        </>
                      ) : pending.length > 0 ? (
                        <>
                          <button type="button" className={styles.primaryBtn} onClick={() => void handleSaveBundle(key)}>
                            {errors.length > 0 ? 'Retry Save' : 'Save'}
                          </button>
                          <button type="button" className={styles.secondaryBtn} onClick={() => handleDiscardBundle(key)}>
                            Discard
                          </button>
                        </>
                      ) : (
                        <span className={styles.clipSaved}>✓ Saved</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
        </>
      )}

      {/* ──────────── STEP 3 — SAVE ──────────── */}
      {step === 'save' && (
        <section className={`${styles.panel} ${theme.bubble}`} data-panel-kind="save">
          <div className={styles.panelHead}>
            <h2 className={styles.panelTitle}>Save Clips</h2>
            <span className={styles.countChip}>{clips.length} recording{clips.length === 1 ? '' : 's'}</span>
          </div>
          {clips.length === 0 ? (
            <div className={styles.dim}>No clips recorded.</div>
          ) : (
            <div className={styles.clipList}>
              {(() => {
                /* Group clips by bundle. A bundle = every clip recorded
                   in a single Start Video press (one per active
                   camera). Iteration is in insertion order, so the
                   resulting bundle list mirrors the order presses
                   happened. Each bundle renders as a card containing
                   one row per angle, plus a bundle header showing the
                   shared player + implement + timestamp + angle count
                   AND a "Save all / Discard all" pair so coaches can
                   make a single decision across every angle when they
                   want to. */
                const bundles = new Map<string, LocalClip[]>();
                for (const c of clips) {
                  /* Pre-bundle clips (saved before this feature
                     existed) have no `bundleId`; bucket each into its
                     own one-clip bundle keyed by `clientId` so they
                     still render properly. */
                  const key = c.bundleId || c.clientId;
                  const arr = bundles.get(key) ?? [];
                  arr.push(c);
                  bundles.set(key, arr);
                }
                return Array.from(bundles.entries()).map(([bundleKey, bundleClips]) => {
                  const first = bundleClips[0];
                  const player = selectedPlayers.find(p => p.id === first.playerId);
                  /* Bundle timestamp — pulled from the bundleId
                     (`${playerId}-${startedAt}`). Falls back to
                     "—" for legacy clips that don't carry a bundleId
                     pattern. */
                  const tsMatch = bundleKey.match(/-(\d{10,})$/);
                  const bundleTs = tsMatch
                    ? new Date(Number(tsMatch[1])).toLocaleTimeString([], { ...tzOpt(), hour: 'numeric', minute: '2-digit', second: '2-digit' })
                    : null;
                  /* Per-bundle action helpers — fire the single-clip
                     handler for every pending clip in this bundle.
                     `handleSaveAll` is awaited per clip so the report-
                     attach flow doesn't race on `Report.videoIds`:
                     the first clip creates the report (when "+ Create
                     new" is picked) and writes its id into
                     `bundleCreatedReports`; subsequent clips read the
                     cached id and append their videoId to the same
                     report's CSV. Without the await, the second clip
                     would fire before the first finished caching the
                     created reportId. */
                  const pendingInBundle = bundleClips.filter(c => c.decision === 'pending' && !c.uploading);
                  const handleSaveAll = async () => {
                    for (const c of pendingInBundle) {
                      await handleSaveClip(c.clientId);
                    }
                  };
                  const handleDiscardAll = () => {
                    for (const c of pendingInBundle) handleDiscardClip(c.clientId);
                  };
                  return (
                    <div key={bundleKey} className={styles.bundleCard}>
                      {/* Bundle header — player + implement + time +
                          angle count + bulk-action buttons. Hidden
                          for single-clip bundles (legacy / one-camera
                          sessions) since the per-clip controls below
                          carry the same information. */}
                      <div className={styles.bundleHeader}>
                        <div className={styles.bundleHeaderInfo}>
                          <span className={styles.bundleHeaderPlayer}>
                            {player ? `${player.firstName} ${player.lastName}` : 'Unknown player'}
                          </span>
                          <span className={styles.bundleHeaderMeta}>
                            {first.implement && <>{first.implement} · </>}
                            {bundleClips.length} angle{bundleClips.length === 1 ? '' : 's'}
                            {bundleTs && <> · {bundleTs}</>}
                          </span>
                        </div>
                        {pendingInBundle.length > 0 && bundleClips.length > 1 && (
                          <div className={styles.bundleHeaderActions}>
                            <button
                              type="button"
                              className={styles.primaryBtn}
                              onClick={handleSaveAll}
                            >
                              Save all
                            </button>
                            <button
                              type="button"
                              className={styles.secondaryBtn}
                              onClick={handleDiscardAll}
                            >
                              Discard all
                            </button>
                          </div>
                        )}
                      </div>
                      <div className={styles.bundleClips}>
                        {bundleClips.map(clip => (
                          <div key={clip.clientId} className={styles.clipRow}>
                            <video
                              src={clip.previewUrl}
                              controls
                              className={styles.clipPreview}
                            />
                            <div className={styles.clipMeta}>
                              {/* Per-angle title — camera label
                                  leads since the player + implement
                                  already show in the bundle header
                                  above. */}
                              <div className={styles.clipPlayer}>
                                {clip.cameraLabel || 'Camera'}
                              </div>
                              <div className={styles.dim}>
                                {clip.durationSec}s · {Math.round(clip.blob.size / 1024)} KB
                              </div>
                              {clip.uploadError && <div className={styles.clipError}>Upload failed: {clip.uploadError}</div>}
                            </div>
                            <div className={styles.clipActions}>
                              {clip.decision === 'pending' && (
                                <>
                                  <button
                                    type="button"
                                    className={styles.primaryBtn}
                                    disabled={!!clip.uploading}
                                    onClick={() => handleSaveClip(clip.clientId)}
                                  >
                                    {clip.uploading ? 'Saving…' : 'Save'}
                                  </button>
                                  <button
                                    type="button"
                                    className={styles.secondaryBtn}
                                    disabled={!!clip.uploading}
                                    onClick={() => handleDiscardClip(clip.clientId)}
                                  >
                                    Discard
                                  </button>
                                </>
                              )}
                              {clip.decision === 'saved' && <div className={styles.clipSaved}>✓ Saved</div>}
                              {clip.decision === 'discarded' && <div className={styles.clipDiscarded}>Discarded</div>}
                            </div>
                          </div>
                        ))}
                      </div>
                      {/* Attach-to-report picker — bundle-level, anchored
                          BELOW the camera-angle list so the workflow
                          reads top-down: review the recorded angles,
                          THEN pick a target report, THEN tap Save. One
                          picker per bundle since every clip in a
                          bundle shares the same player + moment. Only
                          shown when there's at least one pending clip
                          left (no point picking a target after all
                          clips are saved/discarded). The matching-type
                          report list comes from
                          `reportsByPlayer[first.playerId]`; the
                          "+ Create new" row spins up a fresh report
                          for this position's type. */}
                      {pendingInBundle.length > 0 && positionDef && (() => {
                        const playerReports = reportsFor(first.playerId) ?? [];
                        /* Defaults to the most recent report (see bundleTarget). */
                        const sel = bundleTarget(bundleKey, first.playerId);
                        return (
                          <label className={styles.bundleAttachRow}>
                            <span className={styles.bundleAttachLabel}>Attach to:</span>
                            <select
                              className={`${styles.bundleAttachSelect} ${theme.field}`}
                              value={sel}
                              onChange={(e) => setBundleReportSel(prev => ({ ...prev, [bundleKey]: e.target.value }))}
                            >
                              <option value={REPORT_NONE}>No report (save to profile only)</option>
                              {playerReports.map((r, i) => (
                                <option key={r.id} value={r.id}>
                                  {reportLabel(r)}{i === 0 ? ' (most recent)' : ''}
                                </option>
                              ))}
                              <option value={REPORT_CREATE}>+ Create new {positionDef.label} Report</option>
                            </select>
                          </label>
                        );
                      })()}
                    </div>
                  );
                });
              })()}
            </div>
          )}
          <div className={styles.actionsRow}>
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={() => setStep('recording')}
            >
              ← Back to recording
            </button>
            <button
              type="button"
              className={styles.primaryBtn}
              disabled={!allDecisionsMade && clips.length > 0}
              onClick={handleFinishSession}
            >
              Finish Session
            </button>
          </div>
        </section>
      )}

      {/* Viewer for a recorded-this-session video (local recording, not
          uploaded yet) — every angle of the press, synced. */}
      {previewBundleKey && (() => {
        const b = bundles.find(x => x.key === previewBundleKey);
        if (!b) return null;
        const first = b.clips[0];
        const player = selectedPlayers.find(p => p.id === first.playerId);
        const who = player ? `${player.firstName} ${player.lastName}` : 'Athlete';
        return (
          <VideoBundleModal
            autoPlay
            label={[who, first.implement].filter(Boolean).join(' — ')}
            onClose={() => setPreviewBundleKey(null)}
            videos={b.clips.map(c => ({
              id: c.clientId,
              title: [who, positionDef?.label, c.implement, c.cameraLabel].filter(Boolean).join(' - '),
              category: positionDef?.videoCategory ?? 'HITTING',
              createdAt: new Date(Number(first.bundleId.split('-').pop()) || Date.now()).toISOString(),
              originalUrl: c.previewUrl,
            }))}
          />
        );
      })()}
    </div>
  );
}

/* ── Setup dropdowns ──────────────────────────────────────────────
   Position = pick one; Athletes = pick several (search, Select all,
   Clear, removable chips in the trigger). The panels drop below the
   trigger and close on an outside tap (pointerdown — iPad doesn't send
   mousedown to the page reliably) or Esc. */

function useDropdownDismiss(open: boolean, wrapRef: React.RefObject<HTMLDivElement | null>, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, wrapRef, close]);
}

const isTouchScreen = () => typeof window !== 'undefined'
  && typeof window.matchMedia === 'function'
  && window.matchMedia('(pointer: coarse)').matches;

function Chevron({ open }: { open: boolean }) {
  return (
    <svg className={`${styles.ddChevron} ${open ? styles.ddChevronOpen : ''}`} width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.5 4.5 6 8l3.5-3.5" />
    </svg>
  );
}

function PositionDropdown({ value, onChange }: { value: PositionKey | null; onChange: (key: PositionKey) => void }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  useDropdownDismiss(open, wrapRef, () => setOpen(false));
  const current = POSITION_OPTIONS.find((o) => o.key === value) ?? null;
  return (
    <div className={styles.ddField} ref={wrapRef}>
      <span className={styles.ddLabel} id="live-position-label">Position</span>
      <button
        type="button"
        className={`${styles.ddTrigger} ${theme.field} ${theme.firm}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-labelledby="live-position-label"
        onClick={() => setOpen((o) => !o)}
      >
        <span className={`${styles.ddValue} ${current ? '' : styles.ddPlaceholder}`}>
          {current ? current.label : 'Select a position…'}
        </span>
        <Chevron open={open} />
      </button>
      {open && (
        <div className={styles.ddPanel} role="listbox" aria-labelledby="live-position-label">
          <div className={styles.ddList}>
            {POSITION_OPTIONS.map((opt) => {
              const on = opt.key === value;
              return (
                <button
                  key={opt.key}
                  type="button"
                  role="option"
                  aria-selected={on}
                  className={`${styles.ddOption} ${on ? styles.ddOptionOn : ''}`}
                  onClick={() => { onChange(opt.key); setOpen(false); }}
                >
                  <span className={styles.ddOptionName}>{opt.label}</span>
                  {on && <span className={styles.ddTick} aria-hidden="true">✓</span>}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function AthleteDropdown({
  players,
  selected,
  onChange,
  disabled,
  loading,
}: {
  players: Player[];
  selected: Set<string>;
  /* State setter, so each tap builds on the latest selection (two quick
     taps can land before React re-renders). */
  onChange: React.Dispatch<React.SetStateAction<Set<string>>>;
  disabled: boolean;
  loading: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const wrapRef = useRef<HTMLDivElement | null>(null);
  useDropdownDismiss(open, wrapRef, () => { setOpen(false); setSearch(''); });
  useEffect(() => { if (disabled) { setOpen(false); setSearch(''); } }, [disabled]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return players;
    return players.filter((p) => `${p.firstName} ${p.lastName}`.toLowerCase().includes(q)
      || (p.positions || '').toLowerCase().includes(q));
  }, [players, search]);
  const chosen = players.filter((p) => selected.has(p.id));
  const allFilteredOn = filtered.length > 0 && filtered.every((p) => selected.has(p.id));

  const toggle = (id: string) => {
    onChange((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  const toggleAllFiltered = () => {
    const ids = filtered.map((p) => p.id);
    const turnOff = allFilteredOn;
    onChange((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => (turnOff ? next.delete(id) : next.add(id)));
      return next;
    });
  };

  const placeholder = disabled ? 'Pick a position first'
    : loading ? 'Loading roster…'
    : players.length === 0 ? 'No athletes for this position'
    : 'Select athletes…';
  const blocked = disabled || loading || players.length === 0;

  return (
    <div className={styles.ddField} ref={wrapRef}>
      <span className={styles.ddLabel} id="live-athletes-label">Athletes</span>
      <div
        role="button"
        tabIndex={blocked ? -1 : 0}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-disabled={blocked}
        aria-labelledby="live-athletes-label"
        className={`${styles.ddTrigger} ${theme.field} ${theme.firm} ${blocked ? styles.ddTriggerDisabled : ''}`}
        onClick={() => { if (!blocked) setOpen((o) => !o); }}
        onKeyDown={(e) => {
          if (blocked) return;
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen((o) => !o); }
        }}
      >
        <div className={styles.ddChips}>
          {chosen.length === 0 ? (
            <span className={`${styles.ddValue} ${styles.ddPlaceholder}`}>{placeholder}</span>
          ) : chosen.map((p) => (
            <span key={p.id} className={styles.ddChip}>
              {p.firstName} {p.lastName}
              <button
                type="button"
                className={styles.ddChipX}
                aria-label={`Remove ${p.firstName} ${p.lastName}`}
                onClick={(e) => { e.stopPropagation(); toggle(p.id); }}
              >
                ×
              </button>
            </span>
          ))}
        </div>
        <Chevron open={open} />
      </div>
      {open && (
        <div className={styles.ddPanel}>
          <div className={styles.ddSearchRow}>
            <input
              type="text"
              className={`${styles.ddSearch} ${theme.field}`}
              placeholder="Search athletes…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              /* Straight into Search on desktop; on a phone that would pop
                 the keyboard over the list every time. 12pt = 16px stops
                 iOS zooming into the field. */
              autoFocus={!isTouchScreen()}
              style={isTouchScreen() ? { fontSize: '12pt' } : undefined}
              aria-label="Search athletes"
            />
          </div>
          <div className={styles.ddActions}>
            <button type="button" className={styles.ddActionBtn} onClick={toggleAllFiltered} disabled={filtered.length === 0}>
              {allFilteredOn ? 'Unselect all' : `Select all${search.trim() ? ' shown' : ''}`} ({filtered.length})
            </button>
            {selected.size > 0 && (
              <button type="button" className={styles.ddActionBtn} onClick={() => onChange(new Set())}>
                Clear
              </button>
            )}
          </div>
          <div className={styles.ddList} role="listbox" aria-multiselectable="true" aria-labelledby="live-athletes-label">
            {filtered.length === 0 && <div className={styles.ddEmpty}>No athletes found</div>}
            {filtered.map((p) => {
              const on = selected.has(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  role="option"
                  aria-selected={on}
                  className={`${styles.ddOption} ${on ? styles.ddOptionOn : ''}`}
                  onClick={() => toggle(p.id)}
                >
                  <span className={styles.ddCheck} aria-hidden="true">{on ? '✓' : ''}</span>
                  <span className={styles.ddOptionName}>{p.firstName} {p.lastName}</span>
                  <span className={styles.ddMeta}>{p.positions || '—'}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/* ── Recording-screen dropdowns ────────────────────────────────────
   Compact (label inside the trigger) so the row costs one line of
   height above the video. Same panel / option styling as the Setup
   dropdowns. */

function PracticeDropdown({ options, value, onChange, className }: {
  options: readonly string[];
  /** Extra class on the root (grid placement in the stage toolbar). */
  className?: string;
  value: string;
  onChange: (next: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  useDropdownDismiss(open, wrapRef, () => setOpen(false));
  return (
    <div className={`${styles.ddField} ${className ?? ''}`} ref={wrapRef}>
      <button
        type="button"
        className={`${styles.ddTrigger} ${styles.stageDdTrigger} ${theme.field} ${theme.firm}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Practice type: ${value || 'none'}`}
        onClick={() => setOpen((o) => !o)}
      >
        <span className={styles.stageDdLabel}>Practice</span>
        <span className={`${styles.ddValue} ${value ? '' : styles.ddPlaceholder}`}>{value || 'Pick a type…'}</span>
        <Chevron open={open} />
      </button>
      {open && (
        <div className={styles.ddPanel} role="listbox" aria-label="Practice type">
          <div className={styles.ddList}>
            {options.map((opt) => {
              const on = opt === value;
              return (
                <button
                  key={opt}
                  type="button"
                  role="option"
                  aria-selected={on}
                  className={`${styles.ddOption} ${on ? styles.ddOptionOn : ''}`}
                  onClick={() => { onChange(opt); setOpen(false); }}
                >
                  <span className={styles.ddOptionName}>{opt}</span>
                  {on && <span className={styles.ddTick} aria-hidden="true">✓</span>}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function CameraDropdown({ cameras, selected, onChange, max, locked, className }: {
  cameras: Array<{ id: string; label: string }>;
  /** Extra class on the root (grid placement in the stage toolbar). */
  className?: string;
  selected: string[];
  onChange: React.Dispatch<React.SetStateAction<string[]>>;
  max: number;
  /** True while recording — the angle set can't change mid-clip. */
  locked: boolean;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  useDropdownDismiss(open, wrapRef, () => setOpen(false));
  useEffect(() => { if (locked) setOpen(false); }, [locked]);

  const none = cameras.length === 0;
  const chosen = cameras.filter((c) => selected.includes(c.id));
  const value = none ? 'No cameras found'
    : chosen.length === 0 ? 'Pick cameras…'
    : chosen.map((c) => c.label).join(' + ');
  const toggle = (id: string) => onChange((prev) => {
    if (prev.includes(id)) return prev.filter((x) => x !== id);
    if (prev.length >= max) return prev;
    return [...prev, id];
  });

  return (
    <div className={`${styles.ddField} ${className ?? ''}`} ref={wrapRef}>
      <button
        type="button"
        className={`${styles.ddTrigger} ${styles.stageDdTrigger} ${theme.field} ${theme.firm} ${locked || none ? styles.ddTriggerDisabled : ''}`}
        disabled={locked || none}
        title={locked ? 'Stop recording to change cameras' : undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Cameras: ${value}`}
        onClick={() => setOpen((o) => !o)}
      >
        <span className={styles.stageDdLabel}>Cameras</span>
        <span className={`${styles.ddValue} ${chosen.length ? '' : styles.ddPlaceholder}`}>{value}</span>
        {!none && <span className={styles.stageDdCount}>{selected.length}/{max}</span>}
        <Chevron open={open} />
      </button>
      {open && (
        <div className={styles.ddPanel}>
          <div className={styles.ddHint}>Up to {max} at once. Each camera records its own angle.</div>
          <div className={styles.ddList} role="listbox" aria-multiselectable="true" aria-label="Cameras">
            {cameras.map((cam) => {
              const on = selected.includes(cam.id);
              const atCap = !on && selected.length >= max;
              return (
                <button
                  key={cam.id}
                  type="button"
                  role="option"
                  aria-selected={on}
                  disabled={atCap}
                  title={atCap ? `Max ${max} cameras at once — uncheck one first` : cam.label}
                  className={`${styles.ddOption} ${on ? styles.ddOptionOn : ''}`}
                  onClick={() => toggle(cam.id)}
                >
                  <span className={styles.ddCheck} aria-hidden="true">{on ? '✓' : ''}</span>
                  <span className={styles.ddOptionName}>{cam.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
