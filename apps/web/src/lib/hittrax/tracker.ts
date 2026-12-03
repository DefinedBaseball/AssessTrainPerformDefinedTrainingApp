/* HitTrax tracker: turns a stream of screen readings into pitches.

   Rules (all confirmed against the academy's recordings + CSVs):
   - P going up by one = a new pitch, timed by the PC clock. Tee swings
     never move P; no-contact pitches (whiffs, takes) do.
   - A new banner (EV/LA) fills the newest pitch that has no numbers yet.
     After a DOUBLE the old banner can stay up 5-6 s past the P tick, so
     the newest pitch simply waits for the next NEW banner.
   - A new banner with no P tick and the Pitch panel hidden = a tee swing.
   - Banner blank after the tick = no contact. FOUL + WHIFF turn red; if
     they go grey again before the next pitch, the coach marked it on
     HitTrax (the CSV says whether it was a whiff or a foul tip).
   - Banners that come back (coach stepping back through swings) are
     recognised by their EV/LA and ignored.
   - P going DOWN = HitTrax session reset: a new block starts.
   - Off the game screen (Reports / Session Review) nothing is read.

   Every value must be seen on two reads in a row before it counts, so a
   single misread frame never creates or changes a pitch. Live numbers are
   a preview only — the session CSV supplies the real data.

   No value imports (type-only), so Node can run it in the test harness. */

import type { FrameReading } from './screen-reader';

export type SwingKind = 'pending' | 'contact' | 'noContact' | 'tee';

export interface TrackedSwing {
  /** Local sequence number, unique within the tracker. */
  id: number;
  /** HitTrax pitch counter; null for tee swings. */
  p: number | null;
  /** Increments each time HitTrax's counter resets. */
  block: number;
  /** PC clock (ms since epoch) when the pitch / swing appeared. */
  at: number;
  kind: SwingKind;
  ev: number | null;
  la: number | null;
  dist: number | null;
  pts: number | null;
  /** Tracked foul ball (contact, Pts 0). */
  foul: boolean;
  /** No-contact pitch marked with FOUL / WHIFF on HitTrax. */
  marked: boolean;
  /** P jumped more than one at once (counter changed while not visible). */
  late: boolean;
}

export type TrackerEvent =
  | { type: 'swing'; swing: TrackedSwing }
  | { type: 'update'; swing: TrackedSwing }
  | { type: 'reset'; block: number; p: number }
  | { type: 'screen'; gameScreen: boolean }
  | { type: 'counter'; p: number };

/** A jump bigger than this is a different HitTrax session, not missed pitches. */
const MAX_JUMP = 30;

export class HitTraxTracker {
  private swings: TrackedSwing[] = [];
  private nextId = 1;
  private block = 0;
  private lastP: number | null = null;
  private pCand: { p: number; at: number; n: number } | null = null;
  private gameScreen: boolean | null = null;
  /** Game-screen reads so far: whatever is on screen in the first few is from before the capture. */
  private reads = 0;

  private bannerKey: string | null = null;
  private bannerCand: { key: string; n: number } | null = null;
  private blankRun = 0;
  private keyOwner = new Map<string, number>(); // key -> swing id (-1 = from before the capture)

  /** Newest P-counted pitch (not tee) in the current block. */
  private current: TrackedSwing | null = null;
  private sawRed = false;
  private greyRun = 0;

  constructor(initial?: { swings?: TrackedSwing[]; lastP?: number | null; block?: number }) {
    if (initial?.swings?.length) {
      this.swings = initial.swings.map((s) => ({ ...s }));
      this.nextId = Math.max(...this.swings.map((s) => s.id)) + 1;
      for (const s of this.swings) if (s.ev != null && s.la != null) this.keyOwner.set(keyOf(s.ev, s.la), s.id);
    }
    if (initial?.block != null) this.block = initial.block;
    if (initial?.lastP != null) this.lastP = initial.lastP;
  }

  get all(): readonly TrackedSwing[] { return this.swings; }

  /** Forget the counter (after a pause or a new share): the next reading is a
   *  fresh baseline, so pitches missed meanwhile aren't invented with the
   *  wrong time — the CSV fills those in from the athlete picked then. */
  rebaseline() {
    this.lastP = null;
    this.pCand = null;
    this.bannerCand = null;
    this.reads = 0;
    this.current = null;
  }
  get counter(): number | null { return this.lastP; }
  get currentBlock(): number { return this.block; }

  push(r: FrameReading, at: number): TrackerEvent[] {
    const ev: TrackerEvent[] = [];
    if (this.gameScreen !== r.gameScreen) {
      this.gameScreen = r.gameScreen;
      ev.push({ type: 'screen', gameScreen: r.gameScreen });
    }
    if (!r.gameScreen) {
      this.pCand = null;
      this.bannerCand = null;
      return ev;
    }
    this.reads++;
    this.readCounter(r, at, ev);
    this.readBanner(r, at, ev);
    this.readButtons(r, ev);
    return ev;
  }

  private readCounter(r: FrameReading, at: number, out: TrackerEvent[]) {
    if (r.p == null) return;
    if (r.p === this.lastP) { this.pCand = null; return; }
    if (this.pCand && this.pCand.p === r.p) this.pCand.n++;
    else this.pCand = { p: r.p, at, n: 1 };
    if (this.pCand.n < 2) return;
    const { p, at: seenAt } = this.pCand;
    this.pCand = null;
    const prev = this.lastP;
    this.lastP = p;
    if (prev == null) { out.push({ type: 'counter', p }); return; } // first read = baseline
    if (p < prev || p - prev > MAX_JUMP) {
      this.block++;
      this.current = null;
      out.push({ type: 'reset', block: this.block, p });
      return;
    }
    for (let q = prev + 1; q <= p; q++) {
      const s = this.add({ p: q, at: seenAt, kind: 'pending', late: p - prev > 1 });
      out.push({ type: 'swing', swing: { ...s } });
      this.current = s;
    }
    this.sawRed = false;
    this.greyRun = 0;
    out.push({ type: 'counter', p });
  }

  private readBanner(r: FrameReading, at: number, out: TrackerEvent[]) {
    const b = r.banner;
    if (!b) {
      this.bannerCand = null;
      if (++this.blankRun >= 2) {
        this.bannerKey = null;
        const c = this.current;
        if (c && c.kind === 'pending') { c.kind = 'noContact'; out.push({ type: 'update', swing: { ...c } }); }
      }
      return;
    }
    this.blankRun = 0;
    if (b.ev == null || b.la == null) return;
    const key = keyOf(b.ev, b.la);
    if (this.bannerCand && this.bannerCand.key === key) this.bannerCand.n++;
    else this.bannerCand = { key, n: 1 };
    if (this.bannerCand.n < 2) return;

    if (key !== this.bannerKey) {
      this.bannerKey = key;
      if (this.keyOwner.has(key)) return; // re-shown swing
      const c = this.current;
      if (this.lastP == null || this.reads <= 3 || (!c && this.swings.length === 0 && r.pitchPanel)) {
        this.keyOwner.set(key, -1); // already on screen when the capture started
        return;
      }
      if (!r.pitchPanel) {
        const s = this.add({ p: null, at, kind: 'tee', late: false });
        this.fill(s, b);
        this.keyOwner.set(key, s.id);
        out.push({ type: 'swing', swing: { ...s } });
        return;
      }
      if (c && (c.kind === 'pending' || c.kind === 'noContact')) {
        c.kind = 'contact';
        c.marked = false;
        this.fill(c, b);
        this.keyOwner.set(key, c.id);
        out.push({ type: 'update', swing: { ...c } });
        return;
      }
      this.keyOwner.set(key, -1); // an older swing we never saw (stepping back)
      return;
    }

    // Same banner still up: distance counts up in flight, points can change.
    const id = this.keyOwner.get(key);
    const s = id != null && id >= 0 ? this.swings.find((x) => x.id === id) : undefined;
    if (!s) return;
    const dist = b.dist != null ? Math.max(s.dist ?? 0, b.dist) : s.dist;
    const pts = b.pts ?? s.pts;
    if (dist !== s.dist || pts !== s.pts) {
      s.dist = dist;
      s.pts = pts;
      s.foul = pts === 0;
      out.push({ type: 'update', swing: { ...s } });
    }
  }

  private readButtons(r: FrameReading, out: TrackerEvent[]) {
    const c = this.current;
    if (!c || c.kind !== 'noContact' || c.marked) return;
    if (r.buttonsRed) { this.sawRed = true; this.greyRun = 0; return; }
    if (!this.sawRed || this.pCand || r.banner) return;
    if (++this.greyRun >= 2) {
      c.marked = true;
      out.push({ type: 'update', swing: { ...c } });
    }
  }

  private add(x: { p: number | null; at: number; kind: SwingKind; late: boolean }): TrackedSwing {
    const s: TrackedSwing = {
      id: this.nextId++, p: x.p, block: this.block, at: x.at, kind: x.kind,
      ev: null, la: null, dist: null, pts: null, foul: false, marked: false, late: x.late,
    };
    this.swings.push(s);
    return s;
  }

  private fill(s: TrackedSwing, b: { ev: number | null; la: number | null; dist: number | null; pts: number | null }) {
    s.ev = b.ev;
    s.la = b.la;
    s.dist = b.dist;
    s.pts = b.pts;
    s.foul = b.pts === 0;
  }
}

function keyOf(ev: number, la: number): string {
  return `${ev}|${la}`;
}
