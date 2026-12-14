/* Join HitTrax swing clips into one MP4 without re-encoding.

   HitTrax saves every swing as a 2 s, 120 fps, 1280x720 H.264 Baseline MP4
   (one video track, no audio, no B-frames). Clips from the same camera share
   the same codec settings, so the reel is just their frames copied one after
   another into a new MP4: no quality loss, and it takes a fraction of a
   second even on the HitTrax PC.

   `slow` stretches every frame's duration. At 2, a 120 fps clip plays at
   60 fps = half speed with every captured frame kept. Bunny encodes at most
   60 fps, so that's the only way all 120 frames survive the upload.

   Pure byte work (no DOM), so it runs the same in the browser and in Node. */

export interface ReelResult {
  bytes: Uint8Array;
  /** Reel length in seconds. */
  seconds: number;
  /** Where each clip starts in the reel, in seconds (same order as the files). */
  starts: number[];
  frames: number;
  width: number;
  height: number;
}

interface Box { type: string; start: number; body: number; end: number }

interface Sample { offset: number; size: number; delta: number; sync: boolean }

interface Clip {
  data: Uint8Array;
  timescale: number;
  /** tkhd width / height as 16.16 fixed point. */
  width: number;
  height: number;
  /** The whole sample-entry box (avc1 ...), copied into the reel as is. */
  entry: Uint8Array;
  /** Its avcC box: clips with the same avcC can share one sample entry. */
  config: string;
  samples: Sample[];
}

const OUT_TIMESCALE = 90_000;

/* ── Reading ── */

function u32(d: Uint8Array, o: number) {
  return ((d[o] << 24) >>> 0) + (d[o + 1] << 16) + (d[o + 2] << 8) + d[o + 3];
}
function u64(d: Uint8Array, o: number) {
  return u32(d, o) * 2 ** 32 + u32(d, o + 4);
}
function fourcc(d: Uint8Array, o: number) {
  return String.fromCharCode(d[o], d[o + 1], d[o + 2], d[o + 3]);
}

function boxes(d: Uint8Array, from: number, to: number): Box[] {
  const out: Box[] = [];
  let o = from;
  while (o + 8 <= to) {
    let size = u32(d, o);
    let hdr = 8;
    if (size === 1) { size = u64(d, o + 8); hdr = 16; }
    else if (size === 0) size = to - o;
    if (size < hdr || o + size > to) throw new Error('This clip file is damaged.');
    out.push({ type: fourcc(d, o + 4), start: o, body: o + hdr, end: o + size });
    o += size;
  }
  return out;
}

function child(d: Uint8Array, parent: Box, type: string): Box | undefined {
  return boxes(d, parent.body, parent.end).find((b) => b.type === type);
}

function need(b: Box | undefined, what: string): Box {
  if (!b) throw new Error(`This clip isn't a normal MP4 video (no ${what}).`);
  return b;
}

/** One clip's frames + codec settings, read from its MP4 boxes. */
export function readClip(data: Uint8Array): Clip {
  const moov = need(boxes(data, 0, data.length).find((b) => b.type === 'moov'), 'moov');
  const traks = boxes(data, moov.body, moov.end).filter((b) => b.type === 'trak');
  let trak: Box | undefined;
  for (const t of traks) {
    const hdlr = child(data, need(child(data, t, 'mdia'), 'mdia'), 'hdlr');
    if (hdlr && fourcc(data, hdlr.body + 8) === 'vide') { trak = t; break; }
  }
  trak = need(trak, 'video track');
  const tkhd = need(child(data, trak, 'tkhd'), 'tkhd');
  const mdia = need(child(data, trak, 'mdia'), 'mdia');
  const mdhd = need(child(data, mdia, 'mdhd'), 'mdhd');
  const minf = need(child(data, mdia, 'minf'), 'minf');
  const stbl = need(child(data, minf, 'stbl'), 'stbl');

  const timescale = u32(data, mdhd.body + (data[mdhd.body] === 1 ? 20 : 12));
  const width = u32(data, tkhd.end - 8);
  const height = u32(data, tkhd.end - 4);

  const stsd = need(child(data, stbl, 'stsd'), 'stsd');
  if (u32(data, stsd.body + 4) !== 1) throw new Error('This clip has more than one video format in it.');
  const entryBox = boxes(data, stsd.body + 8, stsd.end)[0];
  if (!entryBox || !/^avc[13]$/.test(entryBox.type)) throw new Error('This clip isn’t H.264 video.');
  const entry = data.slice(entryBox.start, entryBox.end);
  // VisualSampleEntry: 8 header + 78 fixed bytes, then child boxes (avcC, btrt, ...).
  const avcC = boxes(data, entryBox.start + 86, entryBox.end).find((b) => b.type === 'avcC');
  if (!avcC) throw new Error('This clip has no H.264 settings (avcC).');
  let config = '';
  for (let i = avcC.start; i < avcC.end; i++) config += data[i].toString(16).padStart(2, '0');

  // Frame durations.
  const stts = need(child(data, stbl, 'stts'), 'stts');
  const deltas: number[] = [];
  for (let i = 0, n = u32(data, stts.body + 4); i < n; i++) {
    const count = u32(data, stts.body + 8 + i * 8);
    const delta = u32(data, stts.body + 12 + i * 8);
    for (let k = 0; k < count; k++) deltas.push(delta);
  }

  // Reordered frames (B-frames) would need composition offsets; Baseline has none.
  const ctts = child(data, stbl, 'ctts');
  if (ctts) {
    for (let i = 0, n = u32(data, ctts.body + 4); i < n; i++) {
      if (u32(data, ctts.body + 12 + i * 8) !== 0) throw new Error('This clip uses reordered frames, which reels don’t support yet.');
    }
  }

  // Frame sizes.
  const stsz = need(child(data, stbl, 'stsz'), 'stsz');
  const fixed = u32(data, stsz.body + 4);
  const count = u32(data, stsz.body + 8);
  const sizes: number[] = [];
  for (let i = 0; i < count; i++) sizes.push(fixed || u32(data, stsz.body + 12 + i * 4));

  // Keyframes (no stss = every frame is one).
  const stss = child(data, stbl, 'stss');
  const sync = new Set<number>();
  if (stss) for (let i = 0, n = u32(data, stss.body + 4); i < n; i++) sync.add(u32(data, stss.body + 8 + i * 4));

  // Where each chunk starts, and how many frames each chunk holds.
  const stco = child(data, stbl, 'stco');
  const co64 = child(data, stbl, 'co64');
  const chunkOffsets: number[] = [];
  if (stco) for (let i = 0, n = u32(data, stco.body + 4); i < n; i++) chunkOffsets.push(u32(data, stco.body + 8 + i * 4));
  else if (co64) for (let i = 0, n = u32(data, co64.body + 4); i < n; i++) chunkOffsets.push(u64(data, co64.body + 8 + i * 8));
  else throw new Error('This clip isn’t a normal MP4 video (no chunk table).');

  const stsc = need(child(data, stbl, 'stsc'), 'stsc');
  const runs: { first: number; per: number; desc: number }[] = [];
  for (let i = 0, n = u32(data, stsc.body + 4); i < n; i++) {
    const o = stsc.body + 8 + i * 12;
    runs.push({ first: u32(data, o), per: u32(data, o + 4), desc: u32(data, o + 8) });
  }

  const samples: Sample[] = [];
  let s = 0;
  for (let c = 0; c < chunkOffsets.length && s < count; c++) {
    let run = runs[0];
    for (const r of runs) if (r.first <= c + 1) run = r;
    if (!run) break;
    let off = chunkOffsets[c];
    for (let k = 0; k < run.per && s < count; k++, s++) {
      if (off + sizes[s] > data.length) throw new Error('This clip file is cut short.');
      samples.push({ offset: off, size: sizes[s], delta: deltas[s] ?? deltas[deltas.length - 1] ?? 0, sync: !stss || sync.has(s + 1) });
      off += sizes[s];
    }
  }
  if (!samples.length) throw new Error('This clip has no frames.');
  if (!samples[0].sync) throw new Error('This clip doesn’t start on a full frame.');

  return { data, timescale, width, height, entry, config, samples };
}

/* ── Writing ── */

function cat(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function be32(...vals: number[]): Uint8Array {
  const out = new Uint8Array(vals.length * 4);
  vals.forEach((v, i) => {
    out[i * 4] = (v >>> 24) & 255; out[i * 4 + 1] = (v >>> 16) & 255;
    out[i * 4 + 2] = (v >>> 8) & 255; out[i * 4 + 3] = v & 255;
  });
  return out;
}
function be16(...vals: number[]): Uint8Array {
  const out = new Uint8Array(vals.length * 2);
  vals.forEach((v, i) => { out[i * 2] = (v >>> 8) & 255; out[i * 2 + 1] = v & 255; });
  return out;
}
function be64(v: number): Uint8Array {
  return be32(Math.floor(v / 2 ** 32), v >>> 0);
}
function ascii(s: string): Uint8Array {
  return Uint8Array.from(s, (ch) => ch.charCodeAt(0));
}
function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  const body = cat(parts);
  return cat([be32(body.length + 8), ascii(type), body]);
}
function fullBox(type: string, version: number, flags: number, ...parts: Uint8Array[]): Uint8Array {
  return box(type, be32(((version & 255) << 24) | (flags & 0xffffff)), ...parts);
}
const MATRIX = be32(0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000);

/** Join clips (each a whole MP4 file) into one MP4, in the order given.
 *  `slow` = 2 plays them at half speed with every frame kept. */
export function joinClips(files: Uint8Array[], opts: { slow?: number } = {}): ReelResult {
  if (!files.length) throw new Error('No clips to join.');
  const slow = opts.slow && opts.slow > 0 ? opts.slow : 1;
  const clips = files.map(readClip);

  // One sample entry per distinct codec setup (normally just one).
  const configs: string[] = [];
  const entries: Uint8Array[] = [];
  const clipDesc = clips.map((c) => {
    let i = configs.indexOf(c.config);
    if (i < 0) { configs.push(c.config); entries.push(c.entry); i = configs.length - 1; }
    return i + 1;
  });

  // Frame timing in the reel's clock, rounded on the running total so it can't drift.
  const sizes: number[] = [];
  const deltas: number[] = [];
  const syncs: number[] = [];
  const startTicks: number[] = [];
  let ticks = 0;
  for (const c of clips) {
    startTicks.push(ticks);
    let src = 0;
    let last = 0;
    for (const s of c.samples) {
      sizes.push(s.size);
      if (s.sync) syncs.push(sizes.length);
      src += s.delta;
      const t = Math.round((src * OUT_TIMESCALE * slow) / c.timescale);
      deltas.push(t - last);
      ticks += t - last;
      last = t;
    }
  }
  const frames = sizes.length;
  const mediaDuration = deltas.reduce((a, b) => a + b, 0);
  const movieDuration = Math.round((mediaDuration * 1000) / OUT_TIMESCALE);
  const dataSize = sizes.reduce((a, b) => a + b, 0);

  const sttsRuns: [number, number][] = [];
  for (const d of deltas) {
    const last = sttsRuns[sttsRuns.length - 1];
    if (last && last[1] === d) last[0]++; else sttsRuns.push([1, d]);
  }
  const stscRuns: [number, number, number][] = [];
  clips.forEach((c, i) => {
    const last = stscRuns[stscRuns.length - 1];
    if (!last || last[1] !== c.samples.length || last[2] !== clipDesc[i]) stscRuns.push([i + 1, c.samples.length, clipDesc[i]]);
  });

  const width = clips[0].width;
  const height = clips[0].height;

  const ftyp = box('ftyp', ascii('isom'), be32(512), ascii('isom'), ascii('iso2'), ascii('avc1'), ascii('mp41'));

  const bigFile = ftyp.length + 4096 + 16 + dataSize > 0xffffffff;
  const buildMoov = (chunkOffsets: number[]) => {
    const stsd = fullBox('stsd', 0, 0, be32(entries.length), ...entries);
    const stts = fullBox('stts', 0, 0, be32(sttsRuns.length), ...sttsRuns.map(([n, d]) => be32(n, d)));
    const stss = fullBox('stss', 0, 0, be32(syncs.length), be32(...syncs));
    const stsc = fullBox('stsc', 0, 0, be32(stscRuns.length), ...stscRuns.map((r) => be32(...r)));
    const stsz = fullBox('stsz', 0, 0, be32(0, frames), be32(...sizes));
    const stco = bigFile
      ? fullBox('co64', 0, 0, be32(chunkOffsets.length), ...chunkOffsets.map(be64))
      : fullBox('stco', 0, 0, be32(chunkOffsets.length), be32(...chunkOffsets));
    const stbl = box('stbl', stsd, stts, stss, stsc, stsz, stco);
    const dinf = box('dinf', fullBox('dref', 0, 0, be32(1), fullBox('url ', 0, 1)));
    const minf = box('minf', fullBox('vmhd', 0, 1, be16(0, 0, 0, 0)), dinf, stbl);
    const hdlr = fullBox('hdlr', 0, 0, be32(0), ascii('vide'), be32(0, 0, 0), ascii('VideoHandler\0'));
    const mdhd = fullBox('mdhd', 0, 0, be32(0, 0, OUT_TIMESCALE, mediaDuration), be16(0x55c4, 0)); // language "und"
    const mdia = box('mdia', mdhd, hdlr, minf);
    const tkhd = fullBox('tkhd', 0, 3,
      be32(0, 0, 1, 0, movieDuration, 0, 0), be16(0, 0, 0, 0), MATRIX, be32(width, height));
    const trak = box('trak', tkhd, mdia);
    const mvhd = fullBox('mvhd', 0, 0,
      be32(0, 0, 1000, movieDuration, 0x00010000), be16(0x0100, 0), be32(0, 0), MATRIX, be32(0, 0, 0, 0, 0, 0), be32(2));
    return box('moov', mvhd, trak);
  };

  // Offsets don't change the moov's size, so size it once with zeros, then fill them in.
  const moovSize = buildMoov(clips.map(() => 0)).length;
  const mdatHeader = bigFile ? cat([be32(1), ascii('mdat'), be64(dataSize + 16)]) : cat([be32(dataSize + 8), ascii('mdat')]);
  let at = ftyp.length + moovSize + mdatHeader.length;
  const chunkOffsets = clips.map((c) => {
    const o = at;
    for (const s of c.samples) at += s.size;
    return o;
  });
  const moov = buildMoov(chunkOffsets);

  const parts: Uint8Array[] = [ftyp, moov, mdatHeader];
  for (const c of clips) for (const s of c.samples) parts.push(c.data.subarray(s.offset, s.offset + s.size));

  return {
    bytes: cat(parts),
    seconds: mediaDuration / OUT_TIMESCALE,
    starts: startTicks.map((t) => Math.round((t / OUT_TIMESCALE) * 100) / 100),
    frames,
    width: width / 65536,
    height: height / 65536,
  };
}
