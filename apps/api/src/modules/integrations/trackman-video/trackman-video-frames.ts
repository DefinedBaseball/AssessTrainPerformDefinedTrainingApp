import { spawn } from 'child_process';
import { randomUUID } from 'crypto';
import { existsSync, promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createWorker, PSM } from 'tesseract.js';
import { inkRgba, pixelBox, readVideo, zoomFor } from './trackman-video-read';
import type { Box, FrameReader, InkPass, RosterName, VideoReading } from './trackman-video-read';

/* ─────────────────────────────────────────────────────────────────────────
   Reading an emailed TrackMan video on the server.

   ffmpeg pulls single frames out of the video (as PNGs), @napi-rs/canvas
   crops + zooms them exactly the way the iPad does with a <canvas>, and
   tesseract.js reads the text. One video at a time (the caller queues):
   the reader is started per video and shut down after, so its memory
   (~100 MB) is only held while a video is being read.
   ───────────────────────────────────────────────────────────────────────── */

/** ffmpeg: the pinned FFmpeg 9.1 build scripts/get-ffmpeg.js puts in
 *  apps/api/bin/ffmpeg. Never whatever else is on the machine (Render's
 *  servers carry Debian's older one) -- that would undo the point of
 *  pinning. null = not there, so videos can't be read. */
let ffmpegBin: string | null | undefined;
export function ffmpegPath(): string | null {
  if (ffmpegBin !== undefined) return ffmpegBin;
  ffmpegBin = null;
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  /* src/... in dev, dist/... on Render: walk up to apps/api. */
  for (let dir = __dirname, i = 0; i < 6; i++, dir = path.dirname(dir)) {
    const bin = path.join(dir, 'bin', 'ffmpeg', exe);
    if (existsSync(bin)) { ffmpegBin = bin; break; }
  }
  return ffmpegBin;
}

/** ffmpeg gets none of the server's settings (database address, keys): a
 *  file built to break ffmpeg finds nothing in its environment. Windows
 *  needs SystemRoot to start a program at all. */
const FFMPEG_ENV: NodeJS.ProcessEnv = process.platform === 'win32'
  ? { SystemRoot: process.env.SystemRoot || 'C:\\Windows' }
  : {};

/** English text model, best_int (the LSTM model tesseract.js uses by default). */
function langPath(): string {
  return path.join(path.dirname(require.resolve('@tesseract.js-data/eng')), '4.0.0_best_int');
}

function run(args: string[], maxBytes: number, timeoutMs = 30_000): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const bin = ffmpegPath();
    if (!bin) { reject(new Error('ffmpeg is missing')); return; }
    const p = spawn(bin, args, { windowsHide: true, env: FFMPEG_ENV });
    const out: Buffer[] = [];
    let size = 0;
    let err = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.stdout.on('data', (b: Buffer) => {
      size += b.length;
      if (size > maxBytes) { p.kill('SIGKILL'); return; }
      out.push(b);
    });
    p.stderr.on('data', (b: Buffer) => { err = (err + b.toString()).slice(-16_000); });
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', () => { clearTimeout(timer); resolve({ stdout: Buffer.concat(out), stderr: err }); });
  });
}

/** How ffmpeg opens an emailed (untrusted) file:
 *   - only from disk, only as QuickTime / MP4: a disguised playlist can't
 *     make it fetch web addresses or read other files;
 *   - only H.264 / HEVC pictures -- what TrackMan (H.264) and iPads (HEVC)
 *     save. Any other decoder is refused before it runs, closing off the
 *     rarely used ones most of ffmpeg's security bugs have been in (this
 *     also covers the sound track: it's never decoded);
 *   - one decoding thread: a few frames need no more, and it keeps memory
 *     small on the 512 MB server. */
export const ffmpegInput = (file: string) => [
  '-protocol_whitelist', 'file', '-codec_whitelist', 'h264,hevc', '-threads', '1', '-f', 'mov', '-i', file,
];

/** The clip's length in seconds (ffmpeg prints "Duration: 00:00:12.40"). */
async function duration(file: string): Promise<number | null> {
  const { stderr } = await run(['-hide_banner', ...ffmpegInput(file)], 1024).catch(() => ({ stderr: '' }));
  const m = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const s = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  return s > 0 ? s : null;
}

class FfmpegFrames implements FrameReader {
  /** Only the frame being read is kept (readVideo finishes one before the next). */
  private current: { at: number; frame: Promise<any | null> } | null = null;

  constructor(
    private file: string,
    private seconds: number,
    private ocr: (png: Buffer, digitsOnly: boolean) => Promise<string>,
  ) {}

  private frame(at: number): Promise<any | null> {
    if (this.current?.at !== at) this.current = { at, frame: this.grab(at).catch(() => null) };
    return this.current.frame;
  }

  private async grab(at: number): Promise<any | null> {
    const t = Math.max(0, at * this.seconds).toFixed(3);
    const { stdout } = await run(
      ['-v', 'error', '-ss', t, ...ffmpegInput(this.file), '-map', '0:v:0', '-an', '-sn', '-dn', '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1'],
      40 * 1024 * 1024,
    );
    if (!stdout.length) return null;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { loadImage } = require('@napi-rs/canvas');
    return loadImage(stdout);
  }

  async has(at: number): Promise<boolean> {
    return !!(await this.frame(at));
  }

  async read(at: number, box: Box, pass: InkPass, digitsOnly = false): Promise<string> {
    const img = await this.frame(at);
    if (!img) return '';
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { createCanvas } = require('@napi-rs/canvas');
    const p = pixelBox(box, img.width, img.height);
    const zoom = zoomFor(pass, p.h);
    const w = Math.max(1, Math.round(p.w * zoom));
    const h = Math.max(1, Math.round(p.h * zoom));
    const canvas = createCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, p.x, p.y, p.w, p.h, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h);
    inkRgba(data.data, pass);
    ctx.putImageData(data, 0, 0);
    return this.ocr(canvas.toBuffer('image/png'), digitsOnly);
  }
}

/** Read the athlete's name, pitch type and speed off a TrackMan video. */
export async function readTrackmanVideo(buffer: Buffer, ext: string, roster: RosterName[]): Promise<VideoReading> {
  if (!ffmpegPath()) throw new Error("The server can't open videos right now (its video tool is missing) — use Process again after the next update");
  const safeExt = /^\.[a-z0-9]{1,5}$/i.test(ext) ? ext : '.mov';
  const file = path.join(os.tmpdir(), `trackman-video-${randomUUID()}${safeExt}`);
  await fs.writeFile(file, buffer);
  const worker = await createWorker('eng', 1, { langPath: langPath(), cacheMethod: 'none', gzip: true });
  try {
    const seconds = (await duration(file)) ?? 12;
    const ocr = async (png: Buffer, digitsOnly: boolean) => {
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.SINGLE_LINE,
        tessedit_char_whitelist: digitsOnly ? '0123456789.' : '',
      });
      const { data } = await worker.recognize(png);
      return data.text || '';
    };
    return await readVideo(new FfmpegFrames(file, seconds, ocr), roster);
  } finally {
    await worker.terminate().catch(() => undefined);
    await fs.unlink(file).catch(() => undefined);
  }
}
