/* Device dates with no time zone ("12/2/2026 16:21:55.920" from a HitTrax
   export) are the device's local wall clock. `new Date(raw)` reads them in
   the SERVER's zone -- UTC on Render -- which put HitTrax swings ~6 hours
   off. These helpers read them in the academy's time zone instead. */

/** Minutes a time zone is ahead of UTC at `utcMs` (America/Chicago in winter = -360). */
export function zoneOffsetMin(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23',
    year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(utcMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
  return Math.round((asUtc - Math.floor(utcMs / 1000) * 1000) / 60000);
}

/** A wall-clock time in `timeZone` -> epoch ms (DST-safe: re-checks the offset at the result). */
export function wallClockToUtc(
  y: number, mo: number, d: number, h: number, mi: number, s: number, ms: number, timeZone: string,
): number {
  const naive = Date.UTC(y, mo - 1, d, h, mi, s, ms);
  let t = naive - zoneOffsetMin(naive, timeZone) * 60000;
  const again = naive - zoneOffsetMin(t, timeZone) * 60000;
  if (again !== t) t = again;
  return t;
}

const HAS_ZONE = /(Z|[+-]\d{2}:?\d{2}|GMT|UTC)\s*$/i;
const US_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?\s*(AM|PM)?)?$/i;
const ISO_DATE = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?)?$/;

/**
 * Parse a device date. With a valid `timeZone`, zone-less m/d/yyyy and
 * yyyy-mm-dd times are read as that zone's wall clock; dates that carry a
 * zone (ISO with offset) are taken as written. Without a time zone it falls
 * back to the old `new Date()` behaviour. Returns null when unreadable.
 */
export function parseDeviceDate(raw: string | null | undefined, timeZone?: string | null): Date | null {
  const s = (raw ?? '').trim();
  if (!s) return null;
  if (timeZone && !HAS_ZONE.test(s)) {
    let y = 0, mo = 0, d = 0, h = 0, mi = 0, sec = 0, ms = 0;
    let m = US_DATE.exec(s);
    if (m) {
      [mo, d, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
      if (m[4] != null) {
        h = Number(m[4]); mi = Number(m[5]); sec = Number(m[6] ?? 0); ms = Number((m[7] ?? '0').padEnd(3, '0'));
        const ap = m[8]?.toUpperCase();
        if (ap === 'PM' && h < 12) h += 12;
        if (ap === 'AM' && h === 12) h = 0;
      }
    } else if ((m = ISO_DATE.exec(s))) {
      [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
      if (m[4] != null) { h = Number(m[4]); mi = Number(m[5]); sec = Number(m[6] ?? 0); ms = Number((m[7] ?? '0').padEnd(3, '0')); }
    } else {
      m = null;
    }
    if (m) {
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && h <= 23 && mi <= 59 && sec <= 59) {
        try {
          const t = wallClockToUtc(y, mo, d, h, mi, sec, ms, timeZone);
          if (Number.isFinite(t)) return new Date(t);
        } catch { /* bad zone: fall through */ }
      }
    }
  }
  const d1 = new Date(s);
  if (!isNaN(d1.getTime())) return d1;
  const d2 = new Date(s.replace(/\.\d+$/, ''));
  return isNaN(d2.getTime()) ? null : d2;
}
