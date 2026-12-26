/* Capture engine for /hittrax: shares the HitTrax window, reads ~3 frames a
   second with the screen reader and feeds the tracker.

   Frames come from MediaStreamTrackProcessor (Chrome): it is driven by the
   capture itself, not by timers, so it keeps running when this tab is
   covered by full-screen HitTrax (Chrome throttles timers in hidden tabs).
   Each frame is drawn once onto a CPU canvas and the reader takes a few
   small crops; nothing is recorded, stored or uploaded — only the numbers
   leave this page. */

import { readFrame, type FrameReading, type FrameSource } from '@/lib/hittrax/screen-reader';
import { HITTRAX_GLYPHS } from '@/lib/hittrax/glyphs';
import { HitTraxTracker, type TrackedSwing, type TrackerEvent } from '@/lib/hittrax/tracker';

export interface EngineStatus {
  sharing: boolean;
  /** null until the first frame. */
  gameScreen: boolean | null;
  counter: number | null;
  frameW: number;
  frameH: number;
  /** Frames read per second (last few seconds). */
  fps: number;
  /** Average reader time per frame, ms. */
  readMs: number;
  /** A problem the coach should fix (wrong window, wrong size, sharing stopped). */
  problem: string | null;
  paused: boolean;
}

interface Options {
  onEvents: (events: TrackerEvent[]) => void;
  onStatus: (s: EngineStatus) => void;
  /** Called on every processed frame (the page saves pending pitches from here, not from timers). */
  onTick?: () => void;
  initialSwings?: TrackedSwing[];
  block?: number;
  /** Read at most this many frames a second. */
  maxFps?: number;
}

type VideoFrameLike = VideoFrame;

const HITTRAX_ASPECT = 16 / 9;

export class CaptureEngine {
  private opts: Options;
  private tracker: HitTraxTracker;
  private stream: MediaStream | null = null;
  private running = false;
  private paused = false;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private status: EngineStatus = {
    sharing: false, gameScreen: null, counter: null, frameW: 0, frameH: 0, fps: 0, readMs: 0, problem: null, paused: false,
  };
  private lastRead = 0;
  private lastEmit = 0;
  private readTimes: number[] = [];
  private readCost: number[] = [];
  private startedAt = 0;
  private everGameScreen = false;
  private fallbackVideo: HTMLVideoElement | null = null;
  private ticker: Worker | null = null;

  constructor(opts: Options) {
    this.opts = { maxFps: 3, ...opts };
    this.tracker = new HitTraxTracker({ swings: opts.initialSwings, block: opts.block });
  }

  get swings(): readonly TrackedSwing[] { return this.tracker.all; }
  get counter(): number | null { return this.tracker.counter; }
  get block(): number { return this.tracker.currentBlock; }
  get isSharing(): boolean { return this.running; }

  static supported(): boolean {
    return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia;
  }

  /** Ask Chrome to share the HitTrax window. */
  async share(): Promise<void> {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: this.opts.maxFps, max: 5 }, displaySurface: 'window' } as MediaTrackConstraints,
      audio: false,
      // Chrome-only hints: don't offer this tab, don't allow switching mid-share.
      ...({ selfBrowserSurface: 'exclude', surfaceSwitching: 'exclude' } as object),
    } as DisplayMediaStreamOptions);
    this.start(stream);
  }

  /** Read from any video stream (the share, or a test recording). */
  start(stream: MediaStream) {
    this.stop();
    this.stream = stream;
    const track = stream.getVideoTracks()[0];
    if (!track) throw new Error('No video in the shared screen.');
    track.addEventListener('ended', () => this.ended());
    this.tracker.rebaseline();
    this.running = true;
    this.startedAt = Date.now();
    this.everGameScreen = false;
    this.setStatus({ sharing: true, problem: null, gameScreen: null });
    const Processor = (globalThis as unknown as { MediaStreamTrackProcessor?: new (o: { track: MediaStreamTrack; maxBufferSize?: number }) => { readable: ReadableStream<VideoFrameLike> } }).MediaStreamTrackProcessor;
    if (Processor) void this.loopProcessor(new Processor({ track, maxBufferSize: 1 }).readable.getReader());
    else this.loopFallback(stream);
  }

  stop() {
    this.running = false;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.ticker?.terminate();
    this.ticker = null;
    if (this.fallbackVideo) { this.fallbackVideo.srcObject = null; this.fallbackVideo = null; }
    this.setStatus({ sharing: false });
  }

  setPaused(paused: boolean) {
    if (this.paused && !paused) this.tracker.rebaseline();
    this.paused = paused;
    this.setStatus({ paused });
  }

  private ended() {
    if (!this.running) return;
    this.running = false;
    this.stream = null;
    this.setStatus({ sharing: false, problem: 'Screen sharing stopped. Share the HitTrax window again to keep reading.' });
  }

  private async loopProcessor(reader: ReadableStreamDefaultReader<VideoFrameLike>) {
    try {
      while (this.running) {
        const { value: frame, done } = await reader.read();
        if (done || !frame) break;
        try {
          if (this.due()) this.process(frame, frame.displayWidth, frame.displayHeight);
        } finally {
          frame.close();
        }
      }
    } catch (e) {
      if (this.running) this.setStatus({ problem: `Reading stopped: ${(e as Error).message}` });
    } finally {
      reader.releaseLock?.();
    }
  }

  /** Browsers without MediaStreamTrackProcessor: a <video> plus a worker
   *  clock (worker timers aren't throttled like a hidden tab's). */
  private loopFallback(stream: MediaStream) {
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.srcObject = stream;
    void v.play().catch(() => undefined);
    this.fallbackVideo = v;
    try {
      this.ticker = new Worker('/hittrax-ticker.js');
      this.ticker.onmessage = () => {
        if (this.running && this.due() && v.videoWidth) this.process(v, v.videoWidth, v.videoHeight);
      };
      this.ticker.postMessage({ ms: Math.round(1000 / (this.opts.maxFps || 3)) });
    } catch {
      this.setStatus({ problem: 'This browser can’t read the screen in the background. Use Chrome.' });
    }
  }

  private due(): boolean {
    const now = Date.now();
    if (now - this.lastRead < 1000 / (this.opts.maxFps || 3) - 15) return false;
    this.lastRead = now;
    return true;
  }

  private process(img: CanvasImageSource, w: number, h: number) {
    const t0 = performance.now();
    if (!this.canvas) {
      this.canvas = document.createElement('canvas');
      this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    }
    const canvas = this.canvas, ctx = this.ctx;
    if (!ctx || !w || !h) return;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    ctx.drawImage(img, 0, 0, w, h);
    const src: FrameSource = {
      width: w,
      height: h,
      crop: (x, y, cw, ch) => ctx.getImageData(x, y, cw, ch),
    };
    const reading: FrameReading = readFrame(src, HITTRAX_GLYPHS);
    const now = Date.now();
    if (reading.gameScreen) this.everGameScreen = true;

    if (!this.paused) {
      const events = this.tracker.push(reading, now);
      if (events.length) this.opts.onEvents(events);
    }

    // Status, at most a few times a second.
    this.readTimes.push(now);
    while (this.readTimes.length && now - this.readTimes[0] > 3000) this.readTimes.shift();
    this.readCost.push(performance.now() - t0);
    if (this.readCost.length > 20) this.readCost.shift();
    const aspectOff = Math.abs(w / h - HITTRAX_ASPECT) > 0.03;
    let problem: string | null = null;
    if (aspectOff) problem = `The shared window is ${w}×${h}. Run HitTrax full screen (1920×1080) so the numbers are where the reader expects them.`;
    else if (!this.everGameScreen && now - this.startedAt > 8000) problem = 'This doesn’t look like the HitTrax game screen. Share the HitTrax window (not this browser).';
    this.setStatus({
      gameScreen: reading.gameScreen,
      counter: this.tracker.counter,
      frameW: w,
      frameH: h,
      fps: this.readTimes.length / 3,
      readMs: this.readCost.reduce((a, b) => a + b, 0) / this.readCost.length,
      problem,
    });
    this.opts.onTick?.();
  }

  /** Tell the page right away when something it shows changes; the read
   *  rate / cost numbers alone at most once a second (each update
   *  re-renders the page, and this runs on every frame). */
  private setStatus(p: Partial<EngineStatus>) {
    const next = { ...this.status, ...p };
    const changed = STATUS_KEYS.some((k) => next[k] !== this.status[k]);
    this.status = next;
    const now = Date.now();
    if (changed || now - this.lastEmit >= 1000) {
      this.lastEmit = now;
      this.opts.onStatus(next);
    }
  }
}

const STATUS_KEYS = ['sharing', 'gameScreen', 'counter', 'frameW', 'frameH', 'problem', 'paused'] as const;
