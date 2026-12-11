/* ─────────────────────────────────────────────────────────────────────────
   Opening a camera for the in-app recorders (Live Training, Live At-Bat).

   Desktops / capture cards: ask for 1080p and REQUIRE >=120 fps (ideal 240)
   so high-speed cameras lock to true slow-mo; a camera that can't do 120
   falls back to its best rate.

   iPhone / iPad (and other touch devices): 1080p at 60 fps. Safari only
   offers a phone camera's 120/240 fps modes at small sizes, so the old "at
   least 120 fps, ideally 240" request made it pick a tiny camera mode --
   pitching clips recorded in the app arrived around 480x360 (Bunny's best
   copy: 360p). 1080p @ 60 is the best a browser can get from those cameras.
   Safari treats an `ideal` frame rate as a hint and keeps the camera's
   default 30 fps mode, so 60 is REQUIRED on the first ask (falling back to
   the soft ask, then none, for a camera with no 60 fps mode). 1080p still
   comes first: when a camera's only 60 fps mode is smaller (older iPads'
   back camera: 1080p at 30, 720p at 60), the 1080p picture is kept.

   Either way, if the camera still opens below 720p, it is reopened asking
   for resolution first (1080p, <=60 fps) and the sharper stream is kept.

   Settings → Cameras → Recording quality changes the ask for everyone:
     high      the above (default)
     standard  1080p up to 60 fps on every device (smaller desktop files;
               phones / iPads are the same as high)
     saver     720p up to 30 fps (smallest files)
   ───────────────────────────────────────────────────────────────────────── */

import { getRecordingQuality, type RecordingQuality } from './camera-labels';

/** Phones and tablets (coarse pointer, or iPadOS reporting as a Mac). */
export function isTouchCaptureDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const ua = navigator.userAgent || '';
  const ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return coarse || ios;
}

/** The short side of the picture (portrait phones report 1080x1920). */
function shortSide(stream: MediaStream): number {
  const s = stream.getVideoTracks()[0]?.getSettings();
  if (!s?.width || !s?.height) return 0;
  return Math.min(s.width, s.height);
}

function stop(stream: MediaStream | null | undefined) {
  try { stream?.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
}

async function open(video: MediaTrackConstraints, audio: boolean): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({ video, audio });
}

/** 60 fps as a requirement (min 59 so a 59.94 camera still counts). */
const FPS_60_REQUIRED: ConstrainDouble = { min: 59, ideal: 60, max: 60 };
/** 60 fps as a hint -- Safari usually ignores this and stays at 30. */
const FPS_60_SOFT: ConstrainDouble = { ideal: 60, max: 60 };

/** Phones / iPads: 1080p first, then 60 fps on top when the camera can do
 *  both (see the file note). `base` = the camera + 1080p ask. */
async function openTouch(base: MediaTrackConstraints, audio: boolean): Promise<MediaStream> {
  let stream: MediaStream;
  try {
    stream = await open({ ...base, frameRate: FPS_60_REQUIRED }, audio);
  } catch (err: any) {
    if (err?.name !== 'OverconstrainedError') throw err;
    /* This camera has no 60 fps mode: the soft ask, then no frame rate. */
    try {
      return await open({ ...base, frameRate: FPS_60_SOFT }, audio);
    } catch (e: any) {
      if (e?.name !== 'OverconstrainedError') throw e;
      return open(base, audio);
    }
  }
  /* 60 fps came at a smaller picture: ask for the sharpest mode instead,
     and go back to 60 only if that isn't any sharper. */
  const at60 = shortSide(stream);
  if (at60 > 0 && at60 < 1080) {
    const track = stream.getVideoTracks()[0];
    /* Size only -- the camera choice (deviceId / facingMode) stays as opened. */
    const size: MediaTrackConstraints = { width: base.width, height: base.height };
    try {
      await track.applyConstraints(size);
      if (shortSide(stream) <= at60) await track.applyConstraints({ ...size, frameRate: FPS_60_REQUIRED });
    } catch { /* keep whatever is running */ }
  }
  return stream;
}

/** Open one camera for recording (see the file note for what it asks for).
 *  With no `deviceId` it opens the default camera -- the back camera on a
 *  phone or tablet (you film the athlete, not yourself). */
export async function openCameraStream(
  deviceId: string | null,
  audio: boolean,
  quality: RecordingQuality = getRecordingQuality(),
): Promise<MediaStream> {
  const which: MediaTrackConstraints = deviceId
    ? { deviceId: { exact: deviceId } }
    : isTouchCaptureDevice() ? { facingMode: { ideal: 'environment' } } : {};

  if (quality === 'saver') {
    const small: MediaTrackConstraints = { ...which, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } };
    try {
      return await open(small, audio);
    } catch (err: any) {
      if (err?.name !== 'OverconstrainedError') throw err;
      return open({ ...which, width: { ideal: 1280 }, height: { ideal: 720 } }, audio);
    }
  }

  const base: MediaTrackConstraints = {
    ...which,
    width: { ideal: 1920 },
    height: { ideal: 1080 },
  };
  /* Resolution first: 1080p, up to 60 fps. */
  const sharp: MediaTrackConstraints = { ...base, frameRate: { ideal: 60, max: 60 } };

  let stream: MediaStream;
  if (isTouchCaptureDevice()) {
    stream = await openTouch(base, audio);
  } else if (quality === 'standard') {
    try {
      stream = await open(sharp, audio);
    } catch (err: any) {
      if (err?.name !== 'OverconstrainedError') throw err;
      stream = await open(base, audio);
    }
  } else {
    try {
      stream = await open({ ...base, frameRate: { min: 120, ideal: 240 } }, audio);
    } catch (err: any) {
      if (err?.name !== 'OverconstrainedError') throw err;
      stream = await open({ ...base, frameRate: { ideal: 240 } }, audio);
    }
  }

  /* Safety net: a camera that opened small gets one more try asking for
     resolution first; keep whichever picture is bigger. */
  const firstSize = shortSide(stream);
  if (firstSize > 0 && firstSize < 720) {
    stop(stream); // a camera usually can't be open twice
    try {
      const retry = await open(sharp, audio);
      if (shortSide(retry) >= firstSize) return retry;
      stop(retry);
    } catch { /* fall through and reopen the first request */ }
    return open(isTouchCaptureDevice() || quality === 'standard' ? base : { ...base, frameRate: { ideal: 240 } }, audio);
  }
  return stream;
}

/** "1080p · 60 fps" for the camera tile, from what the camera delivered. */
export function describeStream(stream: MediaStream | null | undefined): string | null {
  const s = stream?.getVideoTracks()[0]?.getSettings();
  if (!s) return null;
  const parts: string[] = [];
  if (s.width && s.height) parts.push(`${Math.min(s.width, s.height)}p`);
  if (s.frameRate) parts.push(`${Math.round(s.frameRate)} fps`);
  return parts.length ? parts.join(' · ') : null;
}
