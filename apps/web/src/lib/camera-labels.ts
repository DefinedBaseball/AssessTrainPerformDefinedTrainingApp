/**
 * Camera names + recording quality (Settings → Cameras), shared by every
 * coach and device.
 *
 * OBS-style: each video input (webcam, USB capture card, built-in camera)
 * can get a friendly name like "Side Angle" or "Bullpen Mound". Live
 * Training appends it to the clip title so the gallery reads at a glance.
 *
 * The names are saved on the server for the whole academy. Each one is kept
 * two ways:
 *   - byId:    the browser's deviceId -- exact, but different in every
 *              browser / computer
 *   - byLabel: the camera's own hardware name ("Logitech BRIO (046d:085e)")
 *              -- follows the camera to another computer or browser
 * A copy is cached in localStorage so the getters stay synchronous; call
 * syncCameraSettings() when a page that uses them opens.
 */
import * as api from '@/lib/api';

export type RecordingQuality = 'high' | 'standard' | 'saver';
type LabelMap = Record<string, string>;
interface Cache { byId: LabelMap; byLabel: LabelMap; quality: RecordingQuality }

const CACHE_KEY = 'camera.settings.v2';
/** The old per-browser names (before they moved to the server). */
const LEGACY_KEY = 'camera.labels';
const QUALITIES: RecordingQuality[] = ['high', 'standard', 'saver'];

function cleanMap(v: unknown): LabelMap {
  const out: LabelMap = {};
  if (!v || typeof v !== 'object') return out;
  for (const [k, raw] of Object.entries(v as Record<string, unknown>)) {
    if (typeof raw === 'string' && raw.trim()) out[k] = raw.trim();
  }
  return out;
}

function readCache(): Cache {
  const empty: Cache = { byId: {}, byLabel: {}, quality: 'high' };
  if (typeof window === 'undefined') return empty;
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      return {
        byId: cleanMap(p?.byId),
        byLabel: cleanMap(p?.byLabel),
        quality: QUALITIES.includes(p?.quality) ? p.quality : 'high',
      };
    }
    /* Not synced yet on this browser: its old local names still apply. */
    const legacy = window.localStorage.getItem(LEGACY_KEY);
    return legacy ? { ...empty, byId: cleanMap(JSON.parse(legacy)) } : empty;
  } catch {
    return empty;
  }
}

function writeCache(c: Cache) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(c));
  } catch { /* storage full / disabled */ }
  /* Live Training re-reads the names when this fires. */
  window.dispatchEvent(new CustomEvent('camera-labels:changed'));
}

let syncing: Promise<void> | null = null;

/** Pull the academy's camera names + quality into the local cache. The old
 *  per-browser names are uploaded once if the academy has none yet. */
export function syncCameraSettings(): Promise<void> {
  if (syncing) return syncing;
  syncing = (async () => {
    try {
      const s = await api.getCameraSettings();
      let byId = cleanMap(s.labels?.byId);
      const byLabel = cleanMap(s.labels?.byLabel);
      if (typeof window !== 'undefined') {
        const legacyRaw = window.localStorage.getItem(LEGACY_KEY);
        const legacy = legacyRaw ? cleanMap(JSON.parse(legacyRaw)) : {};
        const missing = Object.keys(legacy).filter((k) => !byId[k]);
        if (missing.length) {
          byId = { ...legacy, ...byId };
          try {
            await api.saveCameraLabels({ byId, byLabel });
            window.localStorage.removeItem(LEGACY_KEY);
          } catch { /* athletes / viewers can't save -- keep them local */ }
        }
      }
      writeCache({ byId, byLabel, quality: QUALITIES.includes(s.quality) ? s.quality : 'high' });
    } catch { /* offline / signed out: keep the cache */ } finally {
      syncing = null;
    }
  })();
  return syncing;
}

/** The friendly name for one camera, else `fallback` (pass the camera's
 *  own `MediaDeviceInfo.label` -- it doubles as the cross-browser key). */
export function getCameraLabel(deviceId: string, fallback: string): string {
  const c = readCache();
  return c.byId[deviceId] || c.byLabel[fallback] || fallback;
}

export function hasCustomCameraLabel(deviceId: string, hardwareLabel = ''): boolean {
  const c = readCache();
  return !!(c.byId[deviceId] || (hardwareLabel && c.byLabel[hardwareLabel]));
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;

/** Name one camera ('' clears it). `hardwareLabel` is its MediaDeviceInfo
 *  label; pass `shareByHardware: false` when two connected cameras report
 *  the same hardware name (it couldn't tell them apart elsewhere). Saved to
 *  the academy shortly after typing stops. */
export function setCameraLabel(deviceId: string, label: string, hardwareLabel = '', shareByHardware = true): void {
  const c = readCache();
  const name = label.trim();
  const byId = { ...c.byId };
  const byLabel = { ...c.byLabel };
  if (name) byId[deviceId] = name; else delete byId[deviceId];
  if (hardwareLabel) {
    if (name && shareByHardware) byLabel[hardwareLabel] = name; else delete byLabel[hardwareLabel];
  }
  writeCache({ ...c, byId, byLabel });
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const now = readCache();
    void api.saveCameraLabels({ byId: now.byId, byLabel: now.byLabel }).catch(() => undefined);
  }, 700);
}

/** Every saved name, for the Settings list. */
export function getAllCameraLabels(): { byId: LabelMap; byLabel: LabelMap } {
  const c = readCache();
  return { byId: c.byId, byLabel: c.byLabel };
}

/** What the in-app recorders ask the camera for (Settings → Cameras). */
export function getRecordingQuality(): RecordingQuality {
  return readCache().quality;
}

export async function setRecordingQuality(quality: RecordingQuality): Promise<void> {
  await api.saveRecordingQuality(quality);
  writeCache({ ...readCache(), quality });
}
