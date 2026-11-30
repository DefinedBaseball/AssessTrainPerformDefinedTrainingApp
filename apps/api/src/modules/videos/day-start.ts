/* Pure helper (no Nest/Prisma imports) so it can be unit-tested. */
/** Midnight today in `timeZone` (DST-day edges are off by at most an hour);
 *  24 hours ago when no valid zone is set. */
export function startOfToday(timeZone: string | null | undefined, now = new Date()): Date {
  if (!timeZone) return new Date(now.getTime() - 24 * 60 * 60 * 1000);
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', hour: 'numeric', minute: 'numeric', second: 'numeric',
    }).formatToParts(now);
    const n = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
    const secsIntoDay = n('hour') * 3600 + n('minute') * 60 + n('second');
    return new Date(now.getTime() - secsIntoDay * 1000 - now.getMilliseconds());
  } catch {
    return new Date(now.getTime() - 24 * 60 * 60 * 1000);
  }
}
