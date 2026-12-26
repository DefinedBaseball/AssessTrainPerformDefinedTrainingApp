import { BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { HitTraxService } from './hittrax.service';
import {
  activeCaptures, addPick, Beat, BEAT_MS, cleanPairCode, hashScreenKey, lineupOf, MAX_TAP_AGE_MS, MIN_SEARCH, newPairCode, newScreenKey, nextBeat,
  PAIR_MS, SCREEN_ON_MS, searchNames, WrongCodeCap,
} from './cage-core';

/* ─────────────────────────────────────────────────────────────────────────
   Cage tablet (/cage): athletes tap their name in the cage and the HitTrax
   capture running on the HitTrax PC switches to them.

   - A coach adds a tablet once with a 6-digit code. From then on it signs in
     with its own key (only its hash is stored) and follows whichever capture
     is running. A coach can disconnect it at any time.
   - The tablet never gets a coach login. All its key can do: see the
     session's athletes by name, look up a name, and pick who's hitting.
   - The capture page checks in here about once a second (sync): it learns
     what was tapped, and we learn which capture is live and whether it's
     paused. That's kept in memory: one API server runs, and after a restart
     the page fills it back in within seconds.
   ───────────────────────────────────────────────────────────────────────── */

/** A page that's sharing checks in every few seconds even when covered. */
const READING_MS = 20_000;
const MAX_SCREENS = 10;
const MAX_LINEUP = 100;
/** lastSeenAt is only for the coach's list; no need to write it every second. */
const SEEN_WRITE_MS = 5 * 60_000;
const ROSTER_MS = 30_000;
/** Page asks for picks since its newest one, minus this (a pick may land late). */
const PICK_OVERLAP_MS = 60_000;

export interface CageScreenAuth { id: string; name: string }

@Injectable()
export class CageService {
  private beats = new Map<string, Beat>();
  private seen = new Map<string, number>();
  private seenWritten = new Map<string, number>();
  private roster: { at: number; people: { id: string; name: string }[] } | null = null;
  private wrongCodes = new WrongCodeCap();
  private readonly bootedAt = Date.now();

  constructor(private prisma: PrismaService, private hittrax: HitTraxService) {}

  /* ── Coach: tablets ─────────────────────────────────────────────────── */

  async screens() {
    const rows = await this.prisma.cageScreen.findMany({
      where: { tokenHash: { not: null } },
      orderBy: { createdAt: 'asc' },
      select: { id: true, name: true, connectedAt: true, lastSeenAt: true },
    });
    const now = Date.now();
    return rows.map((r) => {
      const seen = this.seen.get(r.id);
      return {
        id: r.id,
        name: r.name,
        connectedAt: r.connectedAt,
        lastSeenAt: seen ? new Date(seen) : r.lastSeenAt,
        on: !!seen && now - seen <= SCREEN_ON_MS,
      };
    });
  }

  /** A new 6-digit code to type into a tablet. Replaces this coach's unused one. */
  async addScreen(userId: string) {
    const now = Date.now();
    await this.prisma.cageScreen.deleteMany({
      where: { tokenHash: null, OR: [{ pairExpiresAt: { lt: new Date(now) } }, { createdById: userId }] },
    });
    const taken = await this.prisma.cageScreen.findMany({ select: { name: true, pairCode: true, tokenHash: true } });
    if (taken.filter((t) => t.tokenHash).length >= MAX_SCREENS) {
      throw new BadRequestException(`${MAX_SCREENS} tablets are already connected. Disconnect one first.`);
    }
    let code = newPairCode();
    while (taken.some((t) => t.pairCode === code)) code = newPairCode();
    let n = 1;
    while (taken.some((t) => t.name === `Cage tablet ${n}`)) n += 1;
    const expiresAt = new Date(now + PAIR_MS);
    const row = await this.prisma.cageScreen.create({
      data: { name: `Cage tablet ${n}`, pairCode: code, pairExpiresAt: expiresAt, createdById: userId },
      select: { id: true, name: true },
    });
    return { id: row.id, name: row.name, code, expiresAt };
  }

  async removeScreen(id: string) {
    const r = await this.prisma.cageScreen.deleteMany({ where: { id } });
    if (!r.count) throw new NotFoundException('That tablet is already disconnected.');
    this.seen.delete(id);
    this.seenWritten.delete(id);
    return { ok: true };
  }

  /* ── Tablet: connect ────────────────────────────────────────────────── */

  async pair(rawCode: unknown) {
    const now = Date.now();
    if (this.wrongCodes.blocked(now)) {
      throw new HttpException('Too many wrong codes. Wait a few minutes and try again.', HttpStatus.TOO_MANY_REQUESTS);
    }
    const code = cleanPairCode(rawCode);
    if (!code) throw new BadRequestException('Enter the 6-digit code.');
    const key = newScreenKey();
    // One claim only: the row must still be waiting for its tablet.
    const row = await this.prisma.cageScreen.findFirst({
      where: { pairCode: code, tokenHash: null, pairExpiresAt: { gt: new Date(now) } },
      select: { id: true, name: true },
    });
    const claimed = row && await this.prisma.cageScreen.updateMany({
      where: { id: row.id, pairCode: code, tokenHash: null },
      data: { tokenHash: hashScreenKey(key), pairCode: null, pairExpiresAt: null, connectedAt: new Date(now), lastSeenAt: new Date(now) },
    });
    if (!row || !claimed?.count) {
      this.wrongCodes.miss(now);
      throw new BadRequestException('That code didn’t work. Check it, or get a new one on the HitTrax page.');
    }
    this.seen.set(row.id, now);
    this.seenWritten.set(row.id, now);
    return { key, name: row.name };
  }

  /** The tablet behind a key; 401 once a coach disconnects it. */
  async authenticate(key: unknown): Promise<CageScreenAuth> {
    const gone = () => new UnauthorizedException('This tablet isn’t connected.');
    if (typeof key !== 'string' || key.length < 20 || key.length > 200) throw gone();
    const row = await this.prisma.cageScreen.findUnique({ where: { tokenHash: hashScreenKey(key) }, select: { id: true, name: true } });
    if (!row) throw gone();
    return row;
  }

  /* ── Tablet: the session ────────────────────────────────────────────── */

  async state(screen: CageScreenAuth) {
    const now = Date.now();
    this.seen.set(screen.id, now);
    if (now - (this.seenWritten.get(screen.id) ?? 0) > SEEN_WRITE_MS) {
      this.seenWritten.set(screen.id, now);
      await this.prisma.cageScreen.updateMany({ where: { id: screen.id }, data: { lastSeenAt: new Date(now) } });
    }
    const cap = await this.liveCapture(now);
    if (!cap) return { screen: screen.name, session: null };
    const selections = this.hittrax.selectionsOf(cap.selections);
    const currentId = selections.length ? selections[selections.length - 1].playerId : null;
    const ids = lineupOf(cap.lineup, selections);
    const names = await this.hittrax.athleteNames(currentId && !ids.includes(currentId) ? [...ids, currentId] : ids);
    const beat = this.beats.get(cap.id);
    return {
      screen: screen.name,
      session: {
        id: cap.id,
        /** The capture page is sharing the HitTrax window. */
        reading: !!beat?.sharing && now - beat.at < READING_MS,
        paused: !!beat?.paused,
        current: currentId && names[currentId] ? { id: currentId, name: names[currentId] } : null,
        athletes: ids.filter((id) => names[id]).map((id) => ({ id, name: names[id] })),
      },
    };
  }

  /** A name was tapped (null = nobody). */
  async pick(screen: CageScreenAuth, dto: { session?: unknown; playerId?: unknown; ageMs?: unknown }) {
    const now = Date.now();
    const cap = await this.liveCapture(now);
    if (!cap || cap.id !== dto?.session) throw new ConflictException('That session ended. Tap again on the new one.');
    const beat = this.beats.get(cap.id);
    if (beat?.paused) throw new ConflictException('Your coach paused the session.');
    const playerId = dto?.playerId == null ? null : await this.knownPlayer(dto.playerId);
    const age = Number(dto?.ageMs);
    const ageMs = Number.isFinite(age) ? Math.min(Math.max(age, 0), MAX_TAP_AGE_MS) : 0;
    const at = Math.round(now + (beat?.skew ?? cap.clockSkewMs) - ageMs);
    await this.hittrax.changePicks(cap.id, ({ selections, lineup }) => {
      const last = selections[selections.length - 1];
      // Already up: nothing to change (also a tap sent twice).
      if ((last?.playerId ?? null) === playerId) return null;
      return {
        selections: addPick(selections, { at, playerId, by: 'cage' }, ageMs < 2000),
        lineup: playerId && !lineup.includes(playerId) ? [...lineup, playerId] : lineup,
      };
    });
    return this.state(screen);
  }

  /** Names only, a few at a time, and only while a session is on. */
  async search(q: unknown) {
    if (typeof q !== 'string' || q.trim().length < MIN_SEARCH || q.length > 60) return { results: [] };
    const now = Date.now();
    if (!(await this.liveCapture(now))) return { results: [] };
    if (!this.roster || now - this.roster.at > ROSTER_MS) {
      const ps = await this.prisma.player.findMany({
        where: { user: { status: 'ACTIVE' } },
        select: { id: true, firstName: true, lastName: true },
      });
      this.roster = { at: now, people: ps.map((p) => ({ id: p.id, name: `${p.firstName} ${p.lastName}`.trim() })).filter((p) => p.name) };
    }
    return { results: searchNames(this.roster.people, q) };
  }

  /* ── Capture page ───────────────────────────────────────────────────── */

  /** The page checking in: what was tapped in the cage, and the session's athletes. */
  async sync(id: string, dto: { since?: unknown; clientNow?: unknown; sharing?: unknown; paused?: unknown }) {
    const cap = await this.prisma.hitTraxCapture.findUnique({
      where: { id },
      select: { status: true, startedAt: true, clockSkewMs: true, selections: true, lineup: true },
    });
    if (!cap || cap.status === 'DISCARDED') throw new NotFoundException('Capture not found');
    if (cap.status !== 'LIVE') {
      this.beats.delete(id);
      return { live: false, picks: [], lineup: [], screens: 0 };
    }
    const now = Date.now();
    const skew = Number(dto?.clientNow) - now;
    this.beats.set(id, nextBeat(this.beats.get(id), {
      at: now,
      skew: Number.isFinite(skew) && Math.abs(skew) < 6 * 3600_000 ? Math.round(skew) : cap.clockSkewMs,
      sharing: dto?.sharing === true,
      paused: dto?.paused === true,
      startedAt: cap.startedAt.getTime(),
    }));
    for (const [k, b] of this.beats) if (now - b.at > BEAT_MS) this.beats.delete(k);
    const since = Number(dto?.since);
    const from = Number.isFinite(since) ? since - PICK_OVERLAP_MS : 0;
    const selections = this.hittrax.selectionsOf(cap.selections);
    return {
      live: true,
      picks: selections.filter((s) => s.by === 'cage' && s.at >= from).map((s) => ({ at: s.at, playerId: s.playerId })),
      lineup: lineupOf(cap.lineup, selections),
      screens: [...this.seen.values()].filter((t) => now - t <= SCREEN_ON_MS).length,
    };
  }

  /** Put athletes on (or take them off) the session's buttons. */
  async setLineup(id: string, dto: { add?: unknown; remove?: unknown }) {
    const idsIn = (v: unknown) => [...new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x) : [])];
    const add = idsIn(dto?.add);
    const remove = new Set(idsIn(dto?.remove));
    if (add.length > MAX_LINEUP) throw new BadRequestException(`At most ${MAX_LINEUP} athletes in a session.`);
    await this.hittrax.checkPlayers(add);
    const { lineup } = await this.hittrax.changePicks(id, ({ selections, lineup: cur }) => {
      const hitting = selections[selections.length - 1]?.playerId ?? null;
      const next = [...cur.filter((x) => !remove.has(x) || x === hitting), ...add.filter((x) => !cur.includes(x))];
      if (next.length > MAX_LINEUP) throw new BadRequestException(`At most ${MAX_LINEUP} athletes in a session.`);
      return { selections, lineup: next };
    });
    return { lineup };
  }

  /* ── helpers ────────────────────────────────────────────────────────── */

  /** The capture running now, or null. */
  private async liveCapture(now: number) {
    const select = { id: true, status: true, selections: true, lineup: true, clockSkewMs: true } as const;
    for (const id of activeCaptures(this.beats, now)) {
      const cap = await this.prisma.hitTraxCapture.findUnique({ where: { id }, select });
      if (cap?.status === 'LIVE') return cap;
      this.beats.delete(id); // finished or thrown away
    }
    /* Just restarted (a deploy mid-session): the page hasn't checked in yet,
       so keep showing the session that was running. */
    if (now - this.bootedAt < 30_000 && !this.beats.size) {
      return this.prisma.hitTraxCapture.findFirst({
        where: { status: 'LIVE', updatedAt: { gt: new Date(now - 30 * 60_000) } },
        orderBy: { startedAt: 'desc' },
        select,
      });
    }
    return null;
  }

  private async knownPlayer(raw: unknown): Promise<string> {
    const p = typeof raw === 'string' && raw
      ? await this.prisma.player.findUnique({ where: { id: raw }, select: { id: true } })
      : null;
    if (!p) throw new BadRequestException('That athlete isn’t in the app any more.');
    return p.id;
  }
}
