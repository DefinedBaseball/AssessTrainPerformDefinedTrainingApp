/* HitTrax's own swing videos, read straight from its folder on the HitTrax PC.

   HitTrax saves one clip per pitch in C:\InMotion\Video\<HitTrax user>\ and
   puts the pitch's PC-clock time in the file name, to the millisecond:
     Connor_Olson_22619-4736_12_10_2026_18_21_11_493_1000_4736_109400_876267_120_1.mp4
                             MM DD YYYY  HH MM SS mmm
   That's exactly the CSV's Date for the same pitch, so a clip is found by
   name alone, never by guessing.

   The coach picks the folder once (Chrome's File System Access). We only
   READ: list the file names, and open a file when it's played or goes into
   a reel. Nothing in HitTrax's folder is ever written, moved or deleted.
   Chrome keeps the folder between visits (IndexedDB holds the handle); it
   may ask "Allow on every visit?" the first time. */

/* Chrome's File System Access types aren't all in TypeScript's DOM lib. */
type Perm = 'granted' | 'denied' | 'prompt';
interface FsFile { kind: 'file'; name: string; getFile(): Promise<File> }
export interface FsDir {
  kind: 'directory';
  name: string;
  values(): AsyncIterable<FsFile | FsDir>;
  queryPermission?(o: { mode: 'read' }): Promise<Perm>;
  requestPermission?(o: { mode: 'read' }): Promise<Perm>;
}
export type ClipHandle = FsFile;

type PickerWindow = Window & {
  showDirectoryPicker?: (o?: { id?: string; mode?: 'read'; startIn?: string }) => Promise<FsDir>;
};

export function canUseVideoFolder(): boolean {
  return typeof window !== 'undefined' && typeof (window as PickerWindow).showDirectoryPicker === 'function';
}

/* ── Remembering the folder (IndexedDB can store the handle itself) ── */

const DB = 'pdapp-hittrax';
const STORE = 'kv';
const KEY = 'videoFolder';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function kv<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T | undefined> {
  const db = await openDb();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const req = fn(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export async function loadVideoFolder(): Promise<FsDir | null> {
  try { return (await kv<FsDir>('readonly', (s) => s.get(KEY))) ?? null; }
  catch { return null; }
}

async function rememberVideoFolder(dir: FsDir) {
  try { await kv('readwrite', (s) => s.put(dir, KEY)); }
  catch { /* not storable (private window): the coach just picks it again next time */ }
}

export async function forgetVideoFolder() {
  try { await kv('readwrite', (s) => s.delete(KEY)); } catch { /* nothing stored */ }
}

/** Ask for the folder (must run from a click). Null if the coach cancels. */
export async function pickVideoFolder(): Promise<FsDir | null> {
  const w = window as PickerWindow;
  if (!w.showDirectoryPicker) return null;
  try {
    const dir = await w.showDirectoryPicker({ id: 'hittrax-video', mode: 'read' });
    await rememberVideoFolder(dir);
    return dir;
  } catch (e) {
    if ((e as DOMException)?.name === 'AbortError') return null;
    throw e;
  }
}

/** 'granted' = we can read it now; 'prompt' = needs a click on "Allow". */
export async function folderPermission(dir: FsDir, ask = false): Promise<Perm> {
  try {
    const now = dir.queryPermission ? await dir.queryPermission({ mode: 'read' }) : 'granted';
    if (now === 'granted' || !ask || !dir.requestPermission) return now;
    return await dir.requestPermission({ mode: 'read' });
  } catch {
    return 'denied';
  }
}

/* ── Names → times ── */

const NAME_TIME = /_(\d{1,2})_(\d{1,2})_(\d{4})_(\d{1,2})_(\d{2})_(\d{2})_(\d{3})(?:_\d+)*\.mp4$/i;

/** The pitch time in a HitTrax clip name as epoch ms, read as PC-local time
 *  with the capture's `tzOffsetMin` — the same way the server reads the CSV
 *  Date (hittrax-match.ts hitTraxDateToMs), so equal times compare equal. */
export function clipTimeFromName(name: string, tzOffsetMin: number): number | null {
  const m = NAME_TIME.exec(name);
  if (!m) return null;
  const [mo, d, y, h, mi, s, ms] = m.slice(1).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  return Date.UTC(y, mo - 1, d, h, mi, s, ms) + tzOffsetMin * 60_000;
}

export interface ClipIndex {
  /** Clip time (ms) → its file(s), first = the one to use. */
  byTime: Map<number, ClipHandle[]>;
  times: number[];
  /** HitTrax-looking files seen in the time window. */
  files: number;
}

/** List the HitTrax clips in `dir` (and its sub-folders, two levels down)
 *  whose time falls in [from, to]. Reads names only, never file contents. */
export async function indexClips(dir: FsDir, tzOffsetMin: number, from: number, to: number): Promise<ClipIndex> {
  const byTime = new Map<number, ClipHandle[]>();
  let files = 0;
  const walk = async (d: FsDir, depth: number) => {
    for await (const h of d.values()) {
      if (h.kind === 'directory') {
        if (depth < 2) await walk(h, depth + 1);
        continue;
      }
      const t = clipTimeFromName(h.name, tzOffsetMin);
      if (t == null || t < from || t > to) continue;
      files++;
      const list = byTime.get(t);
      if (list) list.push(h); else byTime.set(t, [h]);
    }
  };
  await walk(dir, 0);
  // Same moment from more than one camera: use the lowest-numbered one first.
  for (const list of byTime.values()) list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  return { byTime, times: [...byTime.keys()].sort((a, b) => a - b), files };
}

/** How far a clip's time may be from its CSV row's time when there's no
 *  exact match. Pitches are seconds apart, so this can't pick a neighbour. */
const NEAR_MS = 1000;

/** CSV rows (n, at) → their clip. Exact time first; otherwise the closest
 *  unused clip within a second. */
export function matchClips(rows: { n: number; at: number }[], index: ClipIndex): Map<number, ClipHandle> {
  const out = new Map<number, ClipHandle>();
  const used = new Set<number>();
  const left: { n: number; at: number }[] = [];
  for (const r of rows) {
    const exact = index.byTime.get(r.at);
    if (exact && !used.has(r.at)) { out.set(r.n, exact[0]); used.add(r.at); }
    else left.push(r);
  }
  for (const r of left) {
    let best: number | null = null;
    for (const t of index.times) {
      if (t < r.at - NEAR_MS) continue;
      if (t > r.at + NEAR_MS) break;
      if (used.has(t)) continue;
      if (best == null || Math.abs(t - r.at) < Math.abs(best - r.at)) best = t;
    }
    if (best != null) { out.set(r.n, index.byTime.get(best)![0]); used.add(best); }
  }
  return out;
}
