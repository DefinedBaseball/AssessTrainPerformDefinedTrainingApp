'use client';

/* ─────────────────────────────────────────────────────────────────────────
   Reading TrackMan videos on the iPad (the /trackman-videos page).

   Each video plays into a hidden <video>; we jump to a few moments, copy
   the name pill / stats panel onto a <canvas>, clean it up and read it with
   tesseract.js -- the same steps the server uses for emailed videos (see
   trackman-video-read.ts, kept identical in both apps).

   The reader's files are served from this site (/tesseract/, copied there
   by scripts/copy-tesseract.js), never a CDN.
   ───────────────────────────────────────────────────────────────────────── */
import { createWorker, PSM } from 'tesseract.js';
import type { Worker } from 'tesseract.js';
import { inkRgba, pixelBox, readVideo, zoomFor } from './trackman-video-read';
import type { Box, FrameReader, InkPass, RosterName, VideoReading } from './trackman-video-read';

/** Start the reader (a second or two; ~100 MB while open). One per page. */
export async function startTextReader(): Promise<Worker> {
  const base = `${window.location.origin}/tesseract`;
  return createWorker('eng', 1, {
    workerPath: `${base}/worker.min.js`,
    corePath: `${base}/core`,
    langPath: `${base}/lang`,
    workerBlobURL: false,
    gzip: true,
  });
}

const once = (el: HTMLMediaElement, event: string, ms: number) =>
  new Promise<boolean>((resolve) => {
    const done = (ok: boolean) => { clearTimeout(t); el.removeEventListener(event, on); el.removeEventListener('error', fail); resolve(ok); };
    const on = () => done(true);
    const fail = () => done(false);
    const t = setTimeout(() => done(false), ms);
    el.addEventListener(event, on);
    el.addEventListener('error', fail);
  });

/** Wait for the frame at the new position to actually be drawable. */
function frameReady(v: HTMLVideoElement): Promise<void> {
  const rvfc = (v as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }).requestVideoFrameCallback;
  return new Promise((resolve) => {
    const t = setTimeout(resolve, 250);
    if (rvfc) rvfc.call(v, () => { clearTimeout(t); resolve(); });
  });
}

class VideoFrames implements FrameReader {
  private at: number | null = null;
  private ok = false;
  private canvas = document.createElement('canvas');
  private params = '';
  thumb: string | null = null;

  constructor(private video: HTMLVideoElement, private seconds: number, private worker: Worker) {}

  async has(at: number): Promise<boolean> {
    if (this.at === at) return this.ok;
    this.at = at;
    const v = this.video;
    v.currentTime = Math.min(Math.max(0, at * this.seconds), Math.max(0, this.seconds - 0.05));
    this.ok = (await once(v, 'seeked', 6000)) && v.videoWidth > 0;
    if (this.ok) await frameReady(v);
    if (this.ok && !this.thumb) this.thumb = this.makeThumb();
    return this.ok;
  }

  private makeThumb(): string | null {
    const v = this.video;
    const w = 160;
    const h = Math.round((v.videoHeight / v.videoWidth) * w) || 180;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(v, 0, 0, w, h);
    try { return c.toDataURL('image/jpeg', 0.7); } catch { return null; }
  }

  async read(at: number, box: Box, pass: InkPass, digitsOnly = false): Promise<string> {
    if (!(await this.has(at))) return '';
    const v = this.video;
    const p = pixelBox(box, v.videoWidth, v.videoHeight);
    const zoom = zoomFor(pass, p.h);
    const c = this.canvas;
    c.width = Math.max(1, Math.round(p.w * zoom));
    c.height = Math.max(1, Math.round(p.h * zoom));
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) return '';
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(v, p.x, p.y, p.w, p.h, 0, 0, c.width, c.height);
    const data = ctx.getImageData(0, 0, c.width, c.height);
    inkRgba(data.data, pass);
    ctx.putImageData(data, 0, 0);
    const want = digitsOnly ? 'digits' : 'text';
    if (want !== this.params) {
      await this.worker.setParameters({
        tessedit_pageseg_mode: PSM.SINGLE_LINE,
        tessedit_char_whitelist: digitsOnly ? '0123456789.' : '',
      });
      this.params = want;
    }
    const { data: out } = await this.worker.recognize(c);
    return out.text || '';
  }
}

export interface BrowserReading extends VideoReading {
  /** A small JPEG of the video, for the list. */
  thumb: string | null;
  /** Width x height, e.g. for "is this a TrackMan export?" hints. */
  width: number;
  height: number;
  seconds: number;
}

/** Read one video file. Throws when the iPad can't open the video at all. */
export async function readVideoFile(file: File, roster: RosterName[], worker: Worker): Promise<BrowserReading> {
  const url = URL.createObjectURL(file);
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.setAttribute('playsinline', '');
  v.preload = 'auto';
  /* Kept in the page (but invisible): some iPads won't decode a video that
     isn't. */
  Object.assign(v.style, { position: 'fixed', left: '-10000px', top: '0', width: '2px', height: '2px', opacity: '0', pointerEvents: 'none' });
  document.body.appendChild(v);
  try {
    v.src = url;
    if (!(await once(v, 'loadedmetadata', 15000)) || !v.videoWidth) {
      throw new Error("This video couldn't be opened on this device");
    }
    /* iOS only paints frames after the video has played once. */
    try { await v.play(); } catch { /* muted autoplay may still be refused -- seeking usually works anyway */ }
    v.pause();
    const seconds = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 12;
    const frames = new VideoFrames(v, seconds, worker);
    const reading = await readVideo(frames, roster);
    return { ...reading, thumb: frames.thumb, width: v.videoWidth, height: v.videoHeight, seconds };
  } finally {
    v.removeAttribute('src');
    v.load();
    v.remove();
    URL.revokeObjectURL(url);
  }
}
