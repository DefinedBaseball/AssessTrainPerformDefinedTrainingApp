import { HttpException, HttpStatus } from '@nestjs/common';

/* Per-account cap on Bunny upload links (bunny-presign routes).

   Each link creates an empty video object on Bunny before a single byte is
   uploaded, and the athlete's 5-videos-a-day limit only counts FINISHED
   uploads -- so without this, one account could call presign in a loop
   and fill the Bunny library with empty objects. The caps leave plenty of
   room for retries:
     athletes  12 links a day (5 videos + retries)
     coaches   150 links an hour (a busy live session, many drills)

   Kept in memory: the API runs as one instance, and a restart only ever
   resets the count in the user's favour. */

const WINDOWS = {
  PLAYER: { max: 12, ms: 24 * 60 * 60_000, label: 'today' },
  COACH: { max: 150, ms: 60 * 60_000, label: 'this hour' },
} as const;

const issued = new Map<string, number[]>();

export function takePresignSlot(userId: string | undefined, role: string | undefined, now = Date.now()): void {
  if (!userId) return;
  const rule = role === 'PLAYER' ? WINDOWS.PLAYER : WINDOWS.COACH;
  const key = `${role}:${userId}`;
  const recent = (issued.get(key) ?? []).filter((t) => now - t < rule.ms);
  if (recent.length >= rule.max) {
    issued.set(key, recent);
    throw new HttpException(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        message: `Too many uploads started ${rule.label} -- try again later.`,
        code: 'UPLOAD_START_LIMIT',
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
  recent.push(now);
  issued.set(key, recent);
  /* Keep the map from growing without bound. */
  if (issued.size > 5000) {
    for (const [k, list] of issued) if (!list.some((t) => now - t < WINDOWS.PLAYER.ms)) issued.delete(k);
  }
}

/** Tests only. */
export function resetPresignSlots() {
  issued.clear();
}
