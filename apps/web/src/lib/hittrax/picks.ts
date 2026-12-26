/* Who was hitting when, for the capture page. Picks come from two places:
   this page, and the tablet in the cage (heard about up to a second or so
   later). A tap counts from the moment it was made, so a swing that landed
   before the page heard about the tap still goes to the right athlete. */

export interface Pick {
  /** HitTrax PC time, epoch ms. */
  at: number;
  playerId: string | null;
}

const keyOf = (p: Pick) => `${p.at}|${p.playerId ?? ''}`;

/** `picks` (in time order) with the ones not already there added. `from` =
 *  the earliest new one: only swings since then can belong to someone else. */
export function mergePicks(picks: Pick[], incoming: Pick[]): { picks: Pick[]; from: number | null } {
  const have = new Set(picks.map(keyOf));
  const fresh = incoming.filter((p) => !have.has(keyOf(p)));
  if (!fresh.length) return { picks, from: null };
  return {
    picks: [...picks, ...fresh.map((p) => ({ at: p.at, playerId: p.playerId }))].sort((a, b) => a.at - b.at),
    from: Math.min(...fresh.map((p) => p.at)),
  };
}

/** Who was picked at a moment (null = nobody). */
export function athleteAt(picks: Pick[], at: number): string | null {
  let who: string | null = null;
  for (const p of picks) {
    if (p.at > at) break;
    who = p.playerId;
  }
  return who;
}

/** Swings to move after new picks came in: [swing id, athlete]. Leaves alone
 *  the ones a coach moved by hand. */
export function movedSwings(
  swings: Iterable<{ localId: number; at: number; playerId: string | null }>,
  picks: Pick[],
  from: number,
  byHand: ReadonlySet<number>,
): [number, string | null][] {
  const out: [number, string | null][] = [];
  for (const s of swings) {
    if (s.at < from || byHand.has(s.localId)) continue;
    const who = athleteAt(picks, s.at);
    if (who !== s.playerId) out.push([s.localId, who]);
  }
  return out;
}
