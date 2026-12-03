/* HitTrax screen reader.

   Reads ONE frame of the shared HitTrax window and returns what is on it:
   the pitch counter (P, bottom-left stats bar), the top banner (EV / LA /
   Dist / Pts), whether the Pitch panel is showing (hidden on tee swings),
   whether the FOUL / WHIFF buttons are red (no-contact pitch not marked
   yet) and whether this is the game screen at all (Reports / Session
   Review hide the stats bar).

   Positions were measured on 1920x1080 recordings of the academy's HitTrax
   PC (the labels never move; every value is centred in its own slot) and
   scale with the frame size. Digits are read by comparing each character
   with trained glyph templates (see glyphs.ts); anything that doesn't
   look like a clean number comes back null rather than a guess.

   Pure TypeScript with no DOM use, so the same code runs in the browser
   (frames from getDisplayMedia drawn on a canvas) and in the Node test
   harness (frames from ffmpeg). Keep it free of value imports so Node's
   type stripping can load it directly. */

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

/** A frame that can hand out small RGBA crops (canvas getImageData in the
 *  browser, a slice of the raw ffmpeg frame in tests). */
export interface FrameSource {
  width: number;
  height: number;
  crop(x: number, y: number, w: number, h: number): RgbaImage;
}

export interface GlyphTemplate {
  ch: string;
  /** GW x GH ink coverage (0..1), row-major. */
  bits: number[];
  /** Glyph width / text-band height. */
  ratio: number;
}

export interface GlyphSet {
  gw: number;
  gh: number;
  glyphs: GlyphTemplate[];
}

export interface Glyphs {
  /** Top banner font (EV / LA / Dist / Pts values). */
  banner: GlyphSet;
  /** Bottom stats bar font (the P counter). */
  counter: GlyphSet;
}

export interface BannerReading {
  ev: number | null;
  la: number | null;
  dist: number | null;
  pts: number | null;
}

export interface FrameReading {
  /** The normal HitTrax game screen (stats bar visible). */
  gameScreen: boolean;
  /** Pitch counter, null when unreadable. */
  p: number | null;
  /** null = no banner showing (no-contact pitch, or nothing yet). */
  banner: BannerReading | null;
  /** The left "Pitch" panel (Hand / Plate / Angle). Hidden on tee swings. */
  pitchPanel: boolean;
  /** FOUL + WHIFF buttons red = a no-contact pitch nobody has marked. */
  buttonsRed: boolean;
}

interface Box { x: number; y: number; w: number; h: number }

/* Everything in 1920x1080 reference pixels. */
const REF_W = 1920;
const REF_H = 1080;

const BANNER_BAND = { y: 14, h: 38 };
const FIELDS = {
  ev: { x: 258, w: 136 },
  la: { x: 434, w: 103 },
  dist: { x: 600, w: 121 },
  pts: { x: 774, w: 96 },
};
/** Red "EV" label: present whenever the banner is showing. */
const EV_LABEL: Box = { x: 214, y: 18, w: 44, h: 32 };
/** P counter value, centred under the red "P" label. */
const P_FIELD: Box = { x: 22, y: 1014, w: 90, h: 34 };
/** Red "P" label of the stats bar: only on the game screen. */
const P_LABEL: Box = { x: 56, y: 962, w: 24, h: 38 };
/** Red "Pitch" label of the left Pitch panel. */
const PITCH_LABEL: Box = { x: 88, y: 160, w: 92, h: 40 };
const FOUL_BTN: Box = { x: 1410, y: 1010, w: 80, h: 65 };
const WHIFF_BTN: Box = { x: 1495, y: 1010, w: 80, h: 65 };

/** Glyph sampling grid (shared by training and reading). */
export const GLYPH_W = 10;
export const GLYPH_H = 16;

/* ---------- pixel classes (OpenCV-style HSV: h 0..180, s/v 0..255) ---------- */

function hsvAt(d: Uint8ClampedArray | Uint8Array, i: number): [number, number, number] {
  const r = d[i], g = d[i + 1], b = d[i + 2];
  const max = r > g ? (r > b ? r : b) : (g > b ? g : b);
  const min = r < g ? (r < b ? r : b) : (g < b ? g : b);
  const diff = max - min;
  const s = max === 0 ? 0 : (diff * 255) / max;
  let h = 0;
  if (diff > 0) {
    if (max === r) h = 60 * ((g - b) / diff);
    else if (max === g) h = 60 * ((b - r) / diff) + 120;
    else h = 60 * ((r - g) / diff) + 240;
    if (h < 0) h += 360;
  }
  return [h / 2, s, max];
}

function isRed(d: Uint8ClampedArray | Uint8Array, i: number): boolean {
  const [h, s, v] = hsvAt(d, i);
  return (h < 8 || h > 170) && s > 120 && v > 120;
}

/** Bright white or bright green text (values turn green when they're good). */
function isInk(d: Uint8ClampedArray | Uint8Array, i: number): boolean {
  const [h, s, v] = hsvAt(d, i);
  return v > 170 && (s < 60 || (h > 35 && h < 90));
}

function redShare(img: RgbaImage): number {
  const n = img.width * img.height;
  if (!n) return 0;
  let c = 0;
  for (let i = 0; i < n; i++) if (isRed(img.data, i * 4)) c++;
  return c / n;
}

/* ---------- geometry ---------- */

function scaleBox(src: FrameSource, b: Box): Box {
  const sx = src.width / REF_W;
  const sy = src.height / REF_H;
  const x = Math.max(0, Math.round(b.x * sx));
  const y = Math.max(0, Math.round(b.y * sy));
  const w = Math.max(1, Math.min(src.width - x, Math.round(b.w * sx)));
  const h = Math.max(1, Math.min(src.height - y, Math.round(b.h * sy)));
  return { x, y, w, h };
}

function cropBox(src: FrameSource, b: Box): RgbaImage {
  const s = scaleBox(src, b);
  return src.crop(s.x, s.y, s.w, s.h);
}

/* ---------- glyphs ---------- */

export interface GlyphSample {
  bits: Float32Array;
  ratio: number;
  x0: number;
  x1: number;
}

/** Split a one-line text crop into characters (runs of ink columns) and
 *  sample each one onto the GLYPH_W x GLYPH_H grid. The grid always spans
 *  the full band height, so '.', '-' and '°' keep their vertical place. */
export function segmentGlyphs(img: RgbaImage): GlyphSample[] {
  const { width: w, height: h, data } = img;
  const mask = new Uint8Array(w * h);
  const cols = new Uint16Array(w);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const k = y * w + x;
      if (isInk(data, k * 4)) { mask[k] = 1; cols[x]++; }
    }
  }
  const minInk = Math.max(6, Math.round((h * h) / 120));
  const out: GlyphSample[] = [];
  let start = -1;
  for (let x = 0; x <= w; x++) {
    const on = x < w && cols[x] > 0;
    if (on && start < 0) start = x;
    if (!on && start >= 0) {
      const x0 = start, x1 = x - 1;
      start = -1;
      let ink = 0;
      for (let c = x0; c <= x1; c++) ink += cols[c];
      if (ink < minInk) continue;
      const gw = x1 - x0 + 1;
      const bits = new Float32Array(GLYPH_W * GLYPH_H);
      for (let gy = 0; gy < GLYPH_H; gy++) {
        const ya = (gy * h) / GLYPH_H, yb = ((gy + 1) * h) / GLYPH_H;
        for (let gx = 0; gx < GLYPH_W; gx++) {
          const xa = x0 + (gx * gw) / GLYPH_W, xb = x0 + ((gx + 1) * gw) / GLYPH_W;
          let sum = 0, area = 0;
          for (let y = Math.floor(ya); y < Math.ceil(yb); y++) {
            const wy = Math.min(yb, y + 1) - Math.max(ya, y);
            if (wy <= 0) continue;
            for (let xx = Math.floor(xa); xx < Math.ceil(xb); xx++) {
              const wx = Math.min(xb, xx + 1) - Math.max(xa, xx);
              if (wx <= 0) continue;
              sum += mask[y * w + xx] * wx * wy;
              area += wx * wy;
            }
          }
          bits[gy * GLYPH_W + gx] = area ? sum / area : 0;
        }
      }
      out.push({ bits, ratio: gw / h, x0, x1 });
    }
  }
  return out;
}

/** Best template for one glyph; `margin` = how much worse the runner-up is. */
export function classifyGlyph(g: GlyphSample, set: GlyphSet): { ch: string; dist: number; margin: number } {
  let best = '', bestD = Infinity, second = Infinity;
  for (const t of set.glyphs) {
    let d = 0;
    for (let i = 0; i < t.bits.length; i++) d += Math.abs(g.bits[i] - t.bits[i]);
    d = d / t.bits.length + 0.6 * Math.abs(g.ratio - t.ratio);
    if (d < bestD) { second = bestD; bestD = d; best = t.ch; }
    else if (d < second) second = d;
  }
  return { ch: best, dist: bestD, margin: second - bestD };
}

/** A glyph further than this from every template is treated as unreadable. */
const MAX_GLYPH_DIST = 0.2;

function readText(img: RgbaImage, set: GlyphSet): string | null {
  const segs = segmentGlyphs(img);
  if (!segs.length) return null;
  let s = '';
  for (const g of segs) {
    const c = classifyGlyph(g, set);
    if (c.dist > MAX_GLYPH_DIST) return null;
    s += c.ch;
  }
  return s;
}

function bandBox(f: { x: number; w: number }): Box {
  return { x: f.x, y: BANNER_BAND.y, w: f.w, h: BANNER_BAND.h };
}

function parseNum(text: string | null, re: RegExp): number | null {
  if (text == null || !re.test(text)) return null;
  const n = parseFloat(text.replace('°', ''));
  return Number.isFinite(n) ? n : null;
}

/* ---------- the frame ---------- */

export function readFrame(src: FrameSource, glyphs: Glyphs): FrameReading {
  const gameScreen = redShare(cropBox(src, P_LABEL)) > 0.1;
  if (!gameScreen) {
    return { gameScreen: false, p: null, banner: null, pitchPanel: false, buttonsRed: false };
  }
  const pText = readText(cropBox(src, P_FIELD), glyphs.counter);
  const p = parseNum(pText, /^\d{1,5}$/);

  let banner: BannerReading | null = null;
  if (redShare(cropBox(src, EV_LABEL)) > 0.12) {
    banner = {
      ev: parseNum(readText(cropBox(src, bandBox(FIELDS.ev)), glyphs.banner), /^\d{1,3}\.\d$/),
      la: parseNum(readText(cropBox(src, bandBox(FIELDS.la)), glyphs.banner), /^-?\d{1,2}°$/),
      dist: parseNum(readText(cropBox(src, bandBox(FIELDS.dist)), glyphs.banner), /^\d{1,3}$/),
      pts: parseNum(readText(cropBox(src, bandBox(FIELDS.pts)), glyphs.banner), /^\d{1,3}$/),
    };
  }
  const pitchPanel = redShare(cropBox(src, PITCH_LABEL)) > 0.06;
  const buttonsRed = redShare(cropBox(src, FOUL_BTN)) > 0.08 && redShare(cropBox(src, WHIFF_BTN)) > 0.08;
  return { gameScreen, p, banner, pitchPanel, buttonsRed };
}

/** Crops used by the glyph trainer (same boxes the reader uses). */
export const TRAINING_FIELDS = {
  ev: bandBox(FIELDS.ev),
  la: bandBox(FIELDS.la),
  dist: bandBox(FIELDS.dist),
  pts: bandBox(FIELDS.pts),
  p: P_FIELD,
  evLabel: EV_LABEL,
};

export function cropRef(src: FrameSource, b: Box): RgbaImage {
  return cropBox(src, b);
}

export function redShareOf(img: RgbaImage): number {
  return redShare(img);
}
