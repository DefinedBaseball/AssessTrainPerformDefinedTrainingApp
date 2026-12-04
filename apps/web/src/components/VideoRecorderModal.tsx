'use client';

/* ─────────────────────────────────────────────────────────────────────────
   Record a video in the app (Player Profile → Upload Video → Record video).

   Why this exists: on an iPhone / iPad, "Take Video" from the file picker
   is Safari's own camera, and it records at 480x360 whatever the page asks
   for -- profile clips arrived at 360p. Here the page opens the camera
   itself (lib/camera-capture: 1080p, up to 60 fps on phones and tablets,
   high-speed on desktops), records with MediaRecorder and hands the clip
   back as a File for the normal upload queue.

   Flow: live viewfinder → Start → Stop → review → Upload / Retake / Discard.
   ───────────────────────────────────────────────────────────────────────── */

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { openCameraStream, describeStream, isTouchCaptureDevice } from '@/lib/camera-capture';
import { syncCameraSettings } from '@/lib/camera-labels';
import styles from './VideoRecorderModal.module.css';

type Phase = 'starting' | 'live' | 'recording' | 'review' | 'novideo' | 'error';

/** The browser can record here (camera access + MediaRecorder). */
export function canRecordVideo(): boolean {
  return typeof window !== 'undefined'
    && !!navigator.mediaDevices?.getUserMedia
    && typeof MediaRecorder !== 'undefined';
}

/* Stop before the server's 500 MB video limit. Phones keep the clip in
   memory until Upload, so they stop sooner (about 3 minutes at 1080p60). */
function maxBytes(): number {
  return (isTouchCaptureDevice() ? 300 : 480) * 1024 * 1024;
}

function formatElapsed(sec: number): string {
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

function cameraError(err: unknown): string {
  const name = (err as { name?: string })?.name;
  if (name === 'NotAllowedError') return 'Camera access is blocked. Allow the camera for this site in the browser settings, then try again.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'That camera isn’t available.';
  if (name === 'NotReadableError' || name === 'TrackStartError') return 'That camera is in use by another app.';
  return `Couldn’t start the camera: ${(err as Error)?.message || String(err)}`;
}

export default function VideoRecorderModal({
  title = 'Record Video',
  onSave,
  onClose,
}: {
  title?: string;
  /** The finished clip and a title for it ("Recording Dec 3, 4:12 PM").
   *  The modal closes itself after handing it over. */
  onSave: (file: File, title: string) => void;
  onClose: () => void;
}) {
  const [phase, setPhase] = useState<Phase>('starting');
  const [error, setError] = useState<string | null>(null);
  const [quality, setQuality] = useState<string | null>(null);
  const [shortSide, setShortSide] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [sizeMb, setSizeMb] = useState(0);
  const [autoStopped, setAutoStopped] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState('');

  const camerasRef = useRef<MediaDeviceInfo[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const bytesRef = useRef(0);
  const fileRef = useRef<File | null>(null);
  const titleRef = useRef('');
  const liveRef = useRef<HTMLVideoElement | null>(null);
  const aliveRef = useRef(true);
  /** Each open gets a number; a slower, older open that finishes late is dropped. */
  const openSeq = useRef(0);

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  /* Labels only appear after camera permission, so list after opening. */
  const refreshCameras = useCallback(async () => {
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const vids = list.filter((d) => d.kind === 'videoinput' && d.deviceId);
      camerasRef.current = vids;
      if (aliveRef.current) setCameras(vids);
    } catch { /* best effort */ }
  }, []);

  const openCamera = useCallback(async (requestedId?: string) => {
    const seq = ++openSeq.current;
    setError(null);
    setPhase('starting');
    stopStream();
    try {
      let stream: MediaStream;
      try {
        stream = await openCameraStream(requestedId || null, true);
      } catch (err) {
        /* No microphone (or it's blocked): keep the video. */
        const name = (err as { name?: string })?.name;
        if (name !== 'NotFoundError' && name !== 'NotAllowedError') throw err;
        stream = await openCameraStream(requestedId || null, false);
      }
      if (!aliveRef.current || seq !== openSeq.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;
      const s = stream.getVideoTracks()[0]?.getSettings();
      setDeviceId(s?.deviceId || requestedId || '');
      setQuality(describeStream(stream));
      setShortSide(s?.width && s?.height ? Math.min(s.width, s.height) : 0);
      void refreshCameras();
      setPhase('live');
    } catch (err) {
      if (!aliveRef.current || seq !== openSeq.current) return;
      setError(cameraError(err));
      await refreshCameras();
      if (!aliveRef.current || seq !== openSeq.current) return;
      setDeviceId(requestedId || camerasRef.current[0]?.deviceId || '');
      setPhase(camerasRef.current.length > 1 ? 'novideo' : 'error');
    }
  }, [refreshCameras, stopStream]);

  useEffect(() => {
    aliveRef.current = true;
    /* Use the academy's latest recording quality (Settings -> Cameras),
       but don't hold the camera up for more than a moment waiting on it. */
    void Promise.race([syncCameraSettings(), new Promise((r) => setTimeout(r, 1500))])
      .then(() => { if (aliveRef.current) void openCamera(); });
    return () => {
      aliveRef.current = false;
      const r = recorderRef.current;
      if (r && r.state !== 'inactive') { r.ondataavailable = null; r.onstop = null; r.stop(); }
      stopStream();
    };
  }, [openCamera, stopStream]);

  useEffect(() => {
    const md = navigator.mediaDevices;
    if (!md?.addEventListener) return;
    const onChange = () => { void refreshCameras(); };
    md.addEventListener('devicechange', onChange);
    return () => md.removeEventListener('devicechange', onChange);
  }, [refreshCameras]);

  /* srcObject is a property, so it's set here, once the <video> is mounted. */
  useEffect(() => {
    const el = liveRef.current;
    if (el && streamRef.current && el.srcObject !== streamRef.current) el.srcObject = streamRef.current;
  }, [phase]);

  useEffect(() => {
    if (phase !== 'recording') return;
    const id = setInterval(() => setElapsed((e) => e + 1), 1000);
    return () => clearInterval(id);
  }, [phase]);

  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);

  const startRecording = () => {
    const stream = streamRef.current;
    if (!stream) return;
    /* MP4 first: iPhones and iPads can't play webm, and athletes watch on
       their phones. webm only where MP4 recording isn't available. */
    const mime = [
      'video/mp4;codecs=avc1,mp4a.40.2',
      'video/mp4;codecs=avc1',
      'video/mp4',
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
    ].find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
    /* Bitrate from what the camera actually gave (0.10 bits per pixel,
       like the Live recorders): 1080p60 ≈ 12 Mbps. */
    const s = stream.getVideoTracks()[0]?.getSettings();
    const pps = (s?.width ?? 1920) * (s?.height ?? 1080) * (s?.frameRate ?? 30);
    const videoBitsPerSecond = Math.max(3_500_000, Math.min(60_000_000, Math.round(pps * 0.10)));

    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond });
    } catch (err) {
      setError(`This browser can’t record video: ${(err as Error)?.message || String(err)}`);
      setPhase('error');
      return;
    }
    recorderRef.current = recorder;
    chunksRef.current = [];
    bytesRef.current = 0;
    setElapsed(0);
    setSizeMb(0);
    setAutoStopped(false);
    const limit = maxBytes();

    recorder.ondataavailable = (ev) => {
      if (!ev.data || ev.data.size === 0) return;
      chunksRef.current.push(ev.data);
      bytesRef.current += ev.data.size;
      setSizeMb(bytesRef.current / (1024 * 1024));
      if (bytesRef.current >= limit && recorder.state === 'recording') {
        setAutoStopped(true);
        recorder.stop();
      }
    };
    recorder.onstop = () => {
      const type = recorder.mimeType || mime || 'video/webm';
      const blob = new Blob(chunksRef.current, { type });
      const ext = type.includes('mp4') ? 'mp4' : 'webm';
      /* The upload gets the bare mime ("video/mp4"); the server's video
         check doesn't accept the ";codecs=..." form. */
      const stamp = new Date();
      titleRef.current = `Recording ${stamp.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${stamp.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
      fileRef.current = new File([blob], `recording-${stamp.getTime()}.${ext}`, { type: type.split(';')[0].trim() || 'video/webm' });
      setPreviewUrl((prev) => { if (prev) URL.revokeObjectURL(prev); return URL.createObjectURL(blob); });
      setPhase('review');
    };
    recorder.start(1000);
    setPhase('recording');
  };

  const stopRecording = () => {
    const r = recorderRef.current;
    if (r && r.state === 'recording') r.stop();
  };

  const retake = () => {
    setPreviewUrl((prev) => { if (prev) URL.revokeObjectURL(prev); return null; });
    fileRef.current = null;
    chunksRef.current = [];
    bytesRef.current = 0;
    setElapsed(0);
    setSizeMb(0);
    setAutoStopped(false);
    if (streamRef.current?.getVideoTracks().some((t) => t.readyState === 'live')) setPhase('live');
    else void openCamera(deviceId || undefined);
  };

  const save = () => {
    const file = fileRef.current;
    if (!file) return;
    stopStream();
    onSave(file, titleRef.current || 'Recording');
    onClose();
  };

  const close = () => {
    const r = recorderRef.current;
    if (r && r.state !== 'inactive') { r.ondataavailable = null; r.onstop = null; r.stop(); }
    stopStream();
    onClose();
  };

  /* Escape closes -- but not mid-recording or with a clip waiting, where
     it would throw the take away. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && phase !== 'recording' && phase !== 'review') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- close only reads refs + onClose
  }, [phase]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div className={styles.overlay} role="dialog" aria-modal="true" aria-label={title}>
      <div className={styles.dialog}>
        <div className={styles.head}>
          <span className={styles.title}>{title}</span>
          {quality && phase !== 'error' && (
            <span className={`${styles.quality} ${shortSide > 0 && shortSide < 720 ? styles.qualityLow : ''}`}>{quality}</span>
          )}
        </div>

        {phase === 'error' ? (
          <div className={styles.errorBox}>{error}</div>
        ) : (
          <div className={styles.stage}>
            {phase === 'novideo' ? (
              <div className={styles.noVideo}>No video</div>
            ) : phase === 'review' && previewUrl ? (
              <video className={styles.video} src={previewUrl} controls playsInline autoPlay />
            ) : (
              /* Muted: needed to autoplay, and no echo while the mic is on. */
              <video ref={liveRef} className={styles.video} autoPlay muted playsInline />
            )}
            {phase === 'recording' && (
              <div className={styles.badge}>
                <span className={styles.dot} />
                REC {formatElapsed(elapsed)}
                <span className={styles.badgeSize}>{sizeMb.toFixed(0)} MB</span>
              </div>
            )}
          </div>
        )}

        {(phase === 'live' || phase === 'novideo') && cameras.length > 1 && (
          <label className={styles.cameraRow}>
            <span className={styles.cameraLabel}>Camera</span>
            <select className={styles.cameraSelect} value={deviceId} onChange={(e) => void openCamera(e.target.value)}>
              {cameras.map((c, i) => (
                <option key={c.deviceId} value={c.deviceId}>{c.label || `Camera ${i + 1}`}</option>
              ))}
            </select>
          </label>
        )}

        <div className={styles.meta} aria-live="polite">
          {phase === 'starting' && 'Starting the camera…'}
          {phase === 'novideo' && `${error} Pick another camera.`}
          {phase === 'live' && (shortSide > 0 && shortSide < 720
            ? `This camera only gives ${shortSide}p. Try another camera if there is one.`
            : `Records at ${quality ?? 'the camera’s best quality'}.`)}
          {phase === 'recording' && 'Recording…'}
          {phase === 'review' && (
            <>
              {formatElapsed(elapsed)} · {sizeMb.toFixed(1)} MB
              {autoStopped && ' · stopped at the size limit'}
            </>
          )}
        </div>

        <div className={styles.actions}>
          {phase === 'review' ? (
            <>
              <button type="button" className="btn btn-ghost" onClick={close}>Discard</button>
              <button type="button" className="btn btn-outline" onClick={retake}>Retake</button>
              <button type="button" className="btn btn-primary" onClick={save}>Upload</button>
            </>
          ) : phase === 'recording' ? (
            <>
              <button type="button" className="btn btn-ghost" onClick={close}>Discard</button>
              <button type="button" className={`btn ${styles.stopBtn}`} onClick={stopRecording}>
                <span className={styles.stopSquare} aria-hidden="true" /> Stop
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn btn-ghost" onClick={close}>Cancel</button>
              {(phase === 'error' || phase === 'novideo') && (
                <button type="button" className="btn btn-outline" onClick={() => void openCamera(deviceId || undefined)}>Try Again</button>
              )}
              <button type="button" className={`btn ${styles.recBtn}`} onClick={startRecording} disabled={phase !== 'live'}>
                <span className={styles.recDot} aria-hidden="true" /> Start Recording
              </button>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
