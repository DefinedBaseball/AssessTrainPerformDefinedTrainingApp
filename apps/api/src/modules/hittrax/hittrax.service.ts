import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AcademyService } from '../academy/academy.service';
import { ReportsService } from '../reports/reports.service';
import { UploadsService } from '../uploads/uploads.service';
import { CsvProcessingService } from '../uploads/csv-processing.service';
import { slotFiles } from '../integrations/inbox/inbox-core';
import { addPick, lineupOf } from './cage-core';
import {
  athleteCsv, CapturedPitch, matchCapture, MatchedRow, MatchResult, parseHitTraxCsv, ParsedHitTraxCsv, Selection,
} from './hittrax-match';

/* ─────────────────────────────────────────────────────────────────────────
   HitTrax screen captures (Videos → HitTrax, coaches only).

   LIVE         the capture page on the HitTrax PC is reading the screen and
                saving pitches here as they happen (with the selected athlete)
   WAITING_CSV  Finish pressed; waiting for the session CSV
   SAVING       Save running (claimed so a double click can't save twice)
   SAVED        every athlete's rows went onto their most recent Hitting report
   DISCARDED    thrown away (kept for the record, hidden from the list)

   Nothing reaches an athlete's page until the CSV is uploaded and the coach
   saves the review: the live numbers are only a preview.
   ───────────────────────────────────────────────────────────────────────── */

export const CAPTURE_REPORT_TITLE = 'HitTrax Session';
const KINDS = new Set(['pending', 'contact', 'noContact', 'tee']);
const MAX_CSV_BYTES = 5 * 1024 * 1024;
const MAX_BATCH = 300;
const MAX_SELECTIONS = 5000;
/** A Save that died mid-way (server restart) can be retried after this. */
const STALE_SAVING_MS = 5 * 60_000;
/** Captures per page of the list. */
export const LIST_PAGE = 40;

export interface PitchInput {
  localId: number; p: number | null; block: number; at: number; kind: string;
  ev: number | null; la: number | null; dist: number | null; pts: number | null;
  foul: boolean; marked: boolean; late: boolean; playerId: string | null; starred: boolean;
}

/** One athlete's part of a Save. `noData`: a video-only save (Video ticked,
 *  Data not: weighted balls, drills) -- no swing numbers were stored, so
 *  `uploadId` is null and `rows` is the swings in the athlete's video.
 *  `videoRows`: swings in the athlete's video when their numbers were saved
 *  too (Data + Video), or -- with `addedAt`, the numbers added later from
 *  the Saved screen -- the video saved before that. */
export interface SavedAthlete {
  playerId: string; name: string; uploadId: string | null; reportId: string; reportCreated: boolean; rows: number; metrics: number;
  noData?: boolean;
  addedAt?: string;
  videoRows?: number;
}

/* A capture's `result` JSON:
     saved         SavedAthlete[] (what each athlete got)
     rowsByPlayer  { playerId: CSV row numbers } -- the coach's final pick
                   for every row at Save (absent on captures saved before
                   2026-12-15: their review is re-matched instead)
     adding        { playerId: ms } -- "Add the numbers" running
     error         why the last Save stopped */

@Injectable()
export class HitTraxService {
  private readonly logger = new Logger(HitTraxService.name);

  constructor(
    private prisma: PrismaService,
    private academy: AcademyService,
    private reports: ReportsService,
    private uploads: UploadsService,
    private csv: CsvProcessingService,
  ) {}

  /* ── Captures ───────────────────────────────────────────────────────── */

  /** Newest first, LIST_PAGE at a time; `before` = the id of the last
   *  capture already shown, for the next older page (ties on startedAt are
   *  broken by id, so none is skipped or shown twice). */
  async list(before?: string) {
    let older = {};
    if (before) {
      const last = await this.prisma.hitTraxCapture.findUnique({ where: { id: before }, select: { id: true, startedAt: true } });
      if (!last) throw new BadRequestException('That capture is gone — reload the list.');
      older = { OR: [{ startedAt: { lt: last.startedAt } }, { startedAt: last.startedAt, id: { lt: last.id } }] };
    }
    const caps = await this.prisma.hitTraxCapture.findMany({
      where: { status: { not: 'DISCARDED' }, ...older },
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      take: LIST_PAGE,
      select: {
        id: true, status: true, startedAt: true, endedAt: true, createdById: true, csvName: true, csvAt: true, savedAt: true,
        result: true, _count: { select: { pitches: true } },
      },
    });
    const ids = caps.map((c) => c.id);
    const athletes = ids.length
      ? await this.prisma.hitTraxCapturePitch.groupBy({
          by: ['captureId', 'playerId'],
          where: { captureId: { in: ids }, removed: false, playerId: { not: null } },
          _count: { _all: true },
        })
      : [];
    const coaches = await this.userNames(caps.map((c) => c.createdById));
    return caps.map((c) => ({
      id: c.id,
      status: c.status,
      startedAt: c.startedAt,
      endedAt: c.endedAt,
      createdBy: coaches.get(c.createdById) || null,
      pitches: c._count.pitches,
      athletes: athletes.filter((a) => a.captureId === c.id).length,
      csvName: c.csvName,
      csvAt: c.csvAt,
      savedAt: c.savedAt,
      saved: c.status === 'SAVED' ? (parseJson(c.result).saved as SavedAthlete[] | undefined) ?? [] : undefined,
    }));
  }

  async start(userId: string, dto: { tzOffsetMin?: unknown; timeZone?: unknown; playerId?: unknown; clientNow?: unknown }) {
    const tzOffsetMin = Number(dto?.tzOffsetMin);
    if (!Number.isInteger(tzOffsetMin) || tzOffsetMin < -840 || tzOffsetMin > 840) {
      throw new BadRequestException('The HitTrax PC time zone is missing.');
    }
    const timeZone = typeof dto?.timeZone === 'string' && dto.timeZone.length <= 64 ? dto.timeZone : null;
    const playerId = dto?.playerId == null ? null : await this.checkPlayer(dto.playerId);
    const now = new Date();
    /* The PC's clock may not match the server's; everything the page sends is
       PC time, so remember the difference (ignored if it's absurd). */
    const clientNow = Number(dto?.clientNow);
    const skew = Number.isFinite(clientNow) && Math.abs(clientNow - now.getTime()) < 6 * 3600_000 ? Math.round(clientNow - now.getTime()) : 0;
    const cap = await this.prisma.hitTraxCapture.create({
      data: {
        createdById: userId,
        tzOffsetMin,
        timeZone,
        clockSkewMs: skew,
        startedAt: now,
        selections: JSON.stringify(playerId ? [{ at: now.getTime() + skew, playerId }] : []),
        lineup: JSON.stringify(playerId ? [playerId] : []),
      },
      select: { id: true },
    });
    return this.get(cap.id);
  }

  async get(id: string) {
    const cap = await this.find(id);
    const pitches = await this.prisma.hitTraxCapturePitch.findMany({
      where: { captureId: id },
      orderBy: [{ at: 'asc' }, { localId: 'asc' }],
    });
    const selections = this.selectionsOf(cap.selections);
    const lineup = lineupOf(cap.lineup, selections);
    const playerIds = [...new Set([...pitches.map((p) => p.playerId), ...selections.map((s) => s.playerId), ...lineup].filter(Boolean) as string[])];
    return {
      id: cap.id,
      status: cap.status,
      startedAt: cap.startedAt,
      endedAt: cap.endedAt,
      tzOffsetMin: cap.tzOffsetMin,
      timeZone: cap.timeZone,
      clockSkewMs: cap.clockSkewMs,
      lastP: cap.lastP,
      block: cap.block,
      csvName: cap.csvName,
      csvAt: cap.csvAt,
      savedAt: cap.savedAt,
      result: parseJson(cap.result),
      selections,
      lineup,
      athletes: await this.athleteNames(playerIds),
      pitches: pitches.map((p) => ({
        localId: p.localId, p: p.p, block: p.block, at: p.at.getTime(), kind: p.kind,
        ev: p.ev, la: p.la, dist: p.dist, pts: p.pts, foul: p.foul, marked: p.marked, late: p.late,
        playerId: p.playerId, removed: p.removed, starred: p.starred,
      })),
    };
  }

  /** Pitches seen (new or changed), plus where the counter is. Upserts by localId. */
  async savePitches(id: string, dto: { pitches?: unknown; lastP?: unknown; block?: unknown }) {
    const cap = await this.find(id);
    if (cap.status !== 'LIVE') throw new ConflictException('This capture has finished. Continue it to keep reading.');
    const list = Array.isArray(dto?.pitches) ? dto.pitches : [];
    if (list.length > MAX_BATCH) throw new BadRequestException(`At most ${MAX_BATCH} pitches at a time.`);
    const lo = cap.startedAt.getTime() + cap.clockSkewMs - 60_000;
    const hi = Date.now() + cap.clockSkewMs + 5 * 60_000;
    const clean: PitchInput[] = list.map((raw) => cleanPitch(raw, lo, hi));
    await this.checkPlayers(clean.map((p) => p.playerId));
    const ops = clean.map((p) => {
      const data = {
        p: p.p, block: p.block, at: new Date(p.at), kind: p.kind, ev: p.ev, la: p.la, dist: p.dist, pts: p.pts,
        foul: p.foul, marked: p.marked, late: p.late, playerId: p.playerId,
        /* The page always sends its current star, and a star toggled while a
           save is on its way is sent again -- the newest one wins. */
        starred: p.starred,
      };
      return this.prisma.hitTraxCapturePitch.upsert({
        where: { captureId_localId: { captureId: id, localId: p.localId } },
        create: { captureId: id, localId: p.localId, ...data },
        update: data,
      });
    });
    const lastP = dto?.lastP == null ? undefined : intOrNull(dto.lastP);
    const block = dto?.block == null ? undefined : intOrNull(dto.block);
    await this.prisma.$transaction([
      ...ops,
      this.prisma.hitTraxCapture.update({
        where: { id },
        data: {
          ...(lastP !== undefined ? { lastP } : {}),
          ...(block != null ? { block } : {}),
        },
      }),
    ]);
    return { ok: true, saved: clean.length };
  }

  /** The coach picked an athlete (null = nobody): everything after this goes to them. */
  async select(id: string, dto: { playerId?: unknown; at?: unknown }) {
    const cap = await this.find(id);
    if (cap.status !== 'LIVE') throw new ConflictException('This capture has finished.');
    const playerId = dto?.playerId == null || dto.playerId === '' ? null : await this.checkPlayer(dto.playerId);
    const atRaw = Number(dto?.at);
    const pcNow = Date.now() + cap.clockSkewMs;
    const at = Number.isFinite(atRaw) && Math.abs(atRaw - pcNow) < 5 * 60_000 ? Math.round(atRaw) : pcNow;
    const { selections } = await this.changePicks(id, (cur) => ({
      selections: addPick(cur.selections, { at, playerId }, false),
      lineup: playerId && !cur.lineup.includes(playerId) ? [...cur.lineup, playerId] : cur.lineup,
    }));
    return { ok: true, selections };
  }

  /** Change a live capture's picks and session athletes. The capture page and
   *  the cage tablet can both do this at the same moment, so the write only
   *  goes through if nobody changed them since they were read -- otherwise
   *  read again and redo it. `change` returns null to leave them alone. */
  async changePicks(
    id: string,
    change: (cur: { selections: Selection[]; lineup: string[] }) => { selections: Selection[]; lineup: string[] } | null,
  ): Promise<{ selections: Selection[]; lineup: string[] }> {
    for (let tries = 0; tries < 10; tries++) {
      const cap = await this.prisma.hitTraxCapture.findUnique({ where: { id }, select: { status: true, selections: true, lineup: true } });
      if (!cap || cap.status === 'DISCARDED') throw new NotFoundException('Capture not found');
      if (cap.status !== 'LIVE') throw new ConflictException('This capture has finished.');
      const selections = this.selectionsOf(cap.selections);
      const cur = { selections, lineup: lineupOf(cap.lineup, selections) };
      const next = change(cur);
      if (!next) return cur;
      if (next.selections.length > MAX_SELECTIONS) {
        throw new BadRequestException('Too many athlete changes in one capture: finish it and start a new one.');
      }
      const r = await this.prisma.hitTraxCapture.updateMany({
        where: { id, status: 'LIVE', selections: cap.selections, lineup: cap.lineup },
        data: { selections: JSON.stringify(next.selections), lineup: JSON.stringify(next.lineup) },
      });
      if (r.count) return next;
    }
    throw new ConflictException('Too many changes at once. Try again.');
  }

  /** Move pitches to another athlete (or nobody), or remove / restore them. */
  async assign(id: string, dto: { localIds?: unknown; playerId?: unknown; removed?: unknown }) {
    const cap = await this.find(id);
    if (cap.status !== 'LIVE' && cap.status !== 'WAITING_CSV') throw new ConflictException('This capture is already saved.');
    const localIds = Array.isArray(dto?.localIds) ? dto.localIds.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
    if (!localIds.length) throw new BadRequestException('Pick at least one pitch.');
    const data: { playerId?: string | null; removed?: boolean } = {};
    if ('playerId' in (dto || {})) data.playerId = dto.playerId == null || dto.playerId === '' ? null : await this.checkPlayer(dto.playerId);
    if (typeof dto?.removed === 'boolean') data.removed = dto.removed;
    if (!Object.keys(data).length) throw new BadRequestException('Nothing to change.');
    const r = await this.prisma.hitTraxCapturePitch.updateMany({ where: { captureId: id, localId: { in: localIds } }, data });
    return { ok: true, changed: r.count };
  }

  async finish(id: string) {
    const r = await this.prisma.hitTraxCapture.updateMany({
      where: { id, status: 'LIVE' },
      data: { status: 'WAITING_CSV', endedAt: new Date() },
    });
    if (!r.count) await this.find(id); // 404 when it doesn't exist; otherwise it was already finished
    return this.get(id);
  }

  async resume(id: string) {
    const r = await this.prisma.hitTraxCapture.updateMany({
      where: { id, status: 'WAITING_CSV' },
      data: { status: 'LIVE', endedAt: null },
    });
    if (!r.count) {
      const cap = await this.find(id);
      if (cap.status !== 'LIVE') throw new ConflictException('Only a capture waiting for its CSV can be continued.');
    }
    return this.get(id);
  }

  async discard(id: string) {
    const cap = await this.find(id);
    if (cap.status === 'SAVED' || cap.status === 'SAVING') throw new ConflictException('A saved capture can’t be discarded.');
    await this.prisma.hitTraxCapture.update({ where: { id }, data: { status: 'DISCARDED', endedAt: cap.endedAt ?? new Date() } });
    return { ok: true };
  }

  /* ── CSV + review ───────────────────────────────────────────────────── */

  async uploadCsv(id: string, file: { buffer: Buffer; originalname?: string; size?: number } | undefined) {
    if (!file?.buffer?.length) throw new BadRequestException('Choose the HitTrax CSV file.');
    if (file.buffer.length > MAX_CSV_BYTES) throw new BadRequestException('That file is too big for a HitTrax session CSV (5 MB max).');
    const cap = await this.find(id);
    if (cap.status === 'LIVE') throw new ConflictException('Finish the capture first, then add the CSV.');
    if (cap.status !== 'WAITING_CSV') throw new ConflictException('This capture is already saved.');
    const text = file.buffer.toString('utf8');
    let parsed: ParsedHitTraxCsv;
    try { parsed = parseHitTraxCsv(text, cap.tzOffsetMin); }
    catch (e) { throw new BadRequestException((e as Error).message); }
    const name = (file.originalname || 'HitTrax.csv').slice(0, 200);
    await this.prisma.hitTraxCapture.update({ where: { id }, data: { csvText: text, csvName: name, csvAt: new Date() } });
    return this.buildReview(id, parsed);
  }

  /** The matched rows. A saved capture shows the athlete each row was saved
   *  to (`assignment: 'saved'`); one saved before that was kept is matched
   *  again (`'matched'`), which can differ where the coach changed a row. */
  async review(id: string) {
    const cap = await this.find(id);
    if (!cap.csvText) throw new BadRequestException('Add the session CSV first.');
    const parsed = parseHitTraxCsv(cap.csvText, cap.tzOffsetMin);
    if (cap.status !== 'SAVED') return this.buildReview(id, parsed);
    const kept = rowsByPlayerOf(parseJson(cap.result));
    return { ...(await this.buildReview(id, parsed, kept)), assignment: kept ? 'saved' as const : 'matched' as const };
  }

  private async match(id: string, parsed: ParsedHitTraxCsv): Promise<{ result: MatchResult; cap: { startedAt: Date; endedAt: Date | null } }> {
    const cap = await this.find(id);
    const pitches = await this.prisma.hitTraxCapturePitch.findMany({ where: { captureId: id } });
    const captured: CapturedPitch[] = pitches.map((p) => ({
      localId: p.localId, p: p.p, at: p.at.getTime(), kind: p.kind, ev: p.ev, la: p.la, playerId: p.playerId, removed: p.removed,
      starred: p.starred,
    }));
    const window = { from: cap.startedAt.getTime() + cap.clockSkewMs, to: (cap.endedAt ?? new Date()).getTime() + cap.clockSkewMs };
    return { result: matchCapture(parsed.rows, captured, this.selectionsOf(cap.selections), window), cap };
  }

  private async buildReview(id: string, parsed: ParsedHitTraxCsv, kept?: Record<string, number[]> | null) {
    const { result } = await this.match(id, parsed);
    if (kept) result.rows = assignRows(result.rows, kept);
    const ids = [...new Set(result.rows.map((r) => r.playerId).filter(Boolean) as string[])];
    const names = await this.athleteNames(ids);
    const athletes = ids.map((pid) => {
      const rows = result.rows.filter((r) => r.playerId === pid);
      return {
        playerId: pid,
        name: names[pid] || 'Unknown athlete',
        rows: rows.length,
        inPlay: rows.filter((r) => r.velo > 0).length,
        noContact: rows.filter((r) => r.velo <= 0).length,
        tee: rows.filter((r) => r.tee).length,
        from: rows.length ? Math.min(...rows.map((r) => r.at)) : null,
        to: rows.length ? Math.max(...rows.map((r) => r.at)) : null,
        warnings: rows.filter((r) => r.warn).length,
      };
    });
    return {
      rows: result.rows,
      athletes,
      names,
      unassigned: result.rows.filter((r) => !r.playerId).length,
      warnings: result.warnings,
      offsetMs: result.offsetMs,
      csvFrom: result.csvFrom,
      csvTo: result.csvTo,
    };
  }

  /** Save the reviewed rows: each athlete's rows become one HitTrax upload on
   *  their most recent Hitting report (a new "HitTrax Session" report only
   *  when they have none). `rows` is the coach's final pick per CSV row.
   *
   *  `dataPlayers` = the athletes ticked "Data" (not sent = everyone): their
   *  numbers are added. Anyone else with a swing in `videoRows` (the swings
   *  in the videos) is "Video" only: they just get the report their video
   *  goes on -- the same one a data save would use. The rest get
   *  nothing now. `withData: false` (older pages) = nobody's numbers. Every
   *  row's athlete is kept either way (`rowsByPlayer`), so the Saved screen
   *  can show the session and add the numbers later. */
  async save(id: string, userId: string, dto: { rows?: unknown; withData?: unknown; videoRows?: unknown; dataPlayers?: unknown }) {
    const picks = Array.isArray(dto?.rows) ? dto.rows : null;
    if (!picks) throw new BadRequestException('Nothing to save.');
    if (dto.withData !== undefined && typeof dto.withData !== 'boolean') throw new BadRequestException('Bad save choice.');
    const withData = dto.withData !== false;
    if (dto.videoRows !== undefined && (!Array.isArray(dto.videoRows) || dto.videoRows.length > 5000)) throw new BadRequestException('Bad video swings.');
    if (dto.dataPlayers !== undefined
      && (!Array.isArray(dto.dataPlayers) || dto.dataPlayers.length > 1000 || dto.dataPlayers.some((p) => typeof p !== 'string'))) {
      throw new BadRequestException('Bad athletes for data.');
    }
    /* The athletes ticked Data (none sent = everyone): the rest are saved
       video only (if they have one), numbers later. */
    const dataFor = withData && Array.isArray(dto.dataPlayers) ? new Set(dto.dataPlayers as string[]) : null;
    const numbersFor = (pid: string) => withData && (!dataFor || dataFor.has(pid));
    const cap = await this.find(id);
    if (!cap.csvText) throw new BadRequestException('Add the session CSV first.');
    const stale = cap.status === 'SAVING' && Date.now() - cap.updatedAt.getTime() > STALE_SAVING_MS;
    const claim = await this.prisma.hitTraxCapture.updateMany({
      where: { id, status: stale ? 'SAVING' : 'WAITING_CSV' },
      data: { status: 'SAVING' },
    });
    if (!claim.count) throw new ConflictException(cap.status === 'SAVED' ? 'This capture is already saved.' : 'This capture is being saved.');

    const prev = parseJson(cap.result);
    const done: SavedAthlete[] = Array.isArray(prev.saved) ? prev.saved : [];
    try {
      const parsed = parseHitTraxCsv(cap.csvText, cap.tzOffsetMin);
      const { result } = await this.match(id, parsed);
      const allowed = new Set(result.rows.map((r) => r.n));
      const byPlayer = new Map<string, Set<number>>();
      for (const raw of picks) {
        const n = Number((raw as { n?: unknown })?.n);
        const pid = (raw as { playerId?: unknown })?.playerId;
        if (!allowed.has(n)) throw new BadRequestException(`Row ${n} isn't part of this capture.`);
        if (pid == null || pid === '') continue;
        if (typeof pid !== 'string') throw new BadRequestException('Bad athlete.');
        if (!byPlayer.has(pid)) byPlayer.set(pid, new Set());
        byPlayer.get(pid)!.add(n);
      }
      if (!byPlayer.size) throw new BadRequestException('No rows are given to an athlete.');
      /* The swings in the videos -- what a video-only athlete is saved by.
         An older page sent none: without data every picked row counts (it
         sent only those as `rows`); with data nobody was video-only. */
      const inVideo = new Set<number>();
      if (Array.isArray(dto.videoRows)) {
        for (const raw of dto.videoRows) {
          const n = Number(raw);
          if (!allowed.has(n)) throw new BadRequestException(`Row ${raw} isn't part of this capture.`);
          inVideo.add(n);
        }
      } else if (!withData) {
        for (const ns of byPlayer.values()) for (const n of ns) inVideo.add(n);
      }
      if (![...byPlayer].some(([pid, ns]) => numbersFor(pid) || [...ns].some((n) => inVideo.has(n)))) {
        throw new BadRequestException(withData
          ? 'Tick Data or Video for at least one athlete (Video needs a swing in their video).'
          : 'Pick at least one swing for a video — saving without data saves only videos.');
      }
      await this.checkPlayers([...byPlayer.keys()]);
      const names = await this.athleteNames([...byPlayer.keys()]);
      const tz = cap.timeZone || (await this.academy.get()).timeZone || 'UTC';
      const rowsByPlayer = Object.fromEntries([...byPlayer].map(([pid, ns]) => [pid, [...ns].sort((a, b) => a - b)]));
      const write = () => JSON.stringify({ saved: done, rowsByPlayer });

      for (const [playerId, ns] of byPlayer) {
        if (done.some((d) => d.playerId === playerId)) continue; // saved by an earlier, interrupted Save
        const rows = result.rows.filter((r) => ns.has(r.n));
        if (!numbersFor(playerId)) {
          const vid = rows.filter((r) => inVideo.has(r.n));
          if (!vid.length) continue; // no video: nothing now (the numbers can be added later)
          const placed = await this.placeOnReport(playerId, new Date(Math.min(...rows.map((r) => r.at))), null, userId);
          done.push({ playerId, name: names[playerId] || '', uploadId: null, reportId: placed.reportId, reportCreated: placed.created, rows: vid.length, metrics: 0, noData: true });
          await this.prisma.hitTraxCapture.update({ where: { id }, data: { result: write() } });
          continue;
        }
        const got = await this.saveNumbers(id, parsed, cap.tzOffsetMin, tz, playerId, ns, userId, null);
        const vid = rows.filter((r) => inVideo.has(r.n)).length;
        done.push({ playerId, name: names[playerId] || '', ...got, ...(vid ? { videoRows: vid } : {}) });
        await this.prisma.hitTraxCapture.update({ where: { id }, data: { result: write() } });
      }
      await this.prisma.hitTraxCapture.update({
        where: { id },
        data: { status: 'SAVED', savedAt: new Date(), result: write() },
      });
      return { ok: true, saved: done };
    } catch (e) {
      await this.prisma.hitTraxCapture.update({
        where: { id },
        data: { status: 'WAITING_CSV', result: JSON.stringify({ saved: done, error: (e as Error).message?.slice(0, 300) }) },
      });
      if (e instanceof BadRequestException || e instanceof ConflictException || e instanceof NotFoundException) throw e;
      this.logger.error(`HitTrax save ${id} failed: ${(e as Error).message}`);
      throw new BadRequestException('Saving stopped part way. Athletes already saved stay saved; press Save again to finish the rest.');
    }
  }

  /** One athlete's swing numbers: their rows become one HitTrax upload (the
   *  stats) placed on a Hitting report as its own session. */
  private async saveNumbers(
    id: string, parsed: ParsedHitTraxCsv, tzOffsetMin: number, tz: string, playerId: string, ns: Set<number>, userId: string,
    preferReportId: string | null,
  ): Promise<Omit<SavedAthlete, 'playerId' | 'name'>> {
    const rows = parsed.rows.filter((r) => ns.has(r.n));
    if (!rows.length) throw new BadRequestException('This athlete has no swings in this session.');
    const from = Math.min(...rows.map((r) => r.at));
    const to = Math.max(...rows.map((r) => r.at));
    const upload = await this.uploads.createUploadRecord({ uploadedById: userId, source: 'HITTRAX', fileUrl: `hittrax-capture:${id}` });
    try {
      const processed = await this.csv.processCSV(athleteCsv(parsed, ns, tzOffsetMin), upload.id, userId, {
        source: 'HITTRAX', playerId, recordedAt: new Date(from),
      });
      const file = {
        name: `HitTrax capture · ${sessionLabel(from, to, tz)}`,
        uploadId: upload.id,
        rows: rows.length,
        metrics: processed.metricsCreated,
        via: 'capture',
      };
      const placed = await this.placeOnReport(playerId, new Date(from), file, userId, preferReportId);
      return { uploadId: upload.id, reportId: placed.reportId, reportCreated: placed.created, rows: rows.length, metrics: processed.metricsCreated };
    } catch (e) {
      /* Stopped part way: take this attempt's numbers back off, so the
         athlete isn't left with swings the capture doesn't know it saved --
         which pressing Save / Add the numbers again would count twice. */
      await this.dropUpload(upload.id, playerId);
      throw e;
    }
  }

  private async dropUpload(uploadId: string, playerId: string) {
    try {
      const gone = await this.prisma.metric.deleteMany({ where: { uploadId } });
      await this.prisma.csvUpload.deleteMany({ where: { id: uploadId } });
      if (gone.count) await this.reports.recomputeLeaderboards(playerId);
    } catch (err) {
      this.logger.error(`HitTrax: couldn't remove half-saved upload ${uploadId}: ${(err as Error).message}`);
    }
  }

  /** "Add the numbers" on a saved capture: an athlete saved video-only (or
   *  left out for having no video) gets their swing numbers after all. They
   *  go on the report the athlete's video from this session is on, else the
   *  most recent Hitting report, as their own session -- like a normal Save. */
  async addNumbers(id: string, userId: string, dto: { playerId?: unknown }) {
    const playerId = await this.checkPlayer(dto?.playerId);
    /* Numbers from this capture already on their stats (an add the server
       stopped in the middle of, before it could note it): never twice. */
    const ups = await this.prisma.csvUpload.findMany({ where: { fileUrl: `hittrax-capture:${id}` }, select: { id: true } });
    if (ups.length && await this.prisma.metric.findFirst({ where: { playerId, uploadId: { in: ups.map((u) => u.id) } }, select: { id: true } })) {
      throw new ConflictException('Their swing numbers from this session are already on their stats.');
    }
    /* Check, then claim the athlete -- only if the capture hasn't changed
       since it was read (else read it again): a double click or a second
       coach can't add the same swings twice, while two different athletes
       added at once both go through. */
    let cap!: Awaited<ReturnType<HitTraxService['find']>>;
    let ns!: number[];
    let entry: SavedAthlete | undefined;
    for (let attempt = 0; ; attempt++) {
      cap = await this.find(id);
      if (cap.status !== 'SAVED') throw new ConflictException('Save this capture first.');
      if (!cap.csvText) throw new BadRequestException('This capture has no session CSV.');
      const res = parseJson(cap.result);
      const mine = rowsByPlayerOf(res)?.[playerId];
      if (!mine?.length) throw new BadRequestException('This athlete has no swings in this session.');
      ns = mine;
      entry = ((Array.isArray(res.saved) ? res.saved : []) as SavedAthlete[]).find((s) => s.playerId === playerId);
      if (entry?.uploadId) throw new ConflictException('Their swing numbers from this session are already saved.');
      const adding = addingOf(res);
      if (adding[playerId] && Date.now() - adding[playerId] < STALE_SAVING_MS) {
        throw new ConflictException('Their swing numbers are being added right now.');
      }
      const claimed = await this.prisma.hitTraxCapture.updateMany({
        where: { id, status: 'SAVED', result: cap.result },
        data: { result: JSON.stringify({ ...res, adding: { ...adding, [playerId]: Date.now() } }) },
      });
      if (claimed.count) break;
      if (attempt >= 7) throw new ConflictException('This session is busy — refresh and try again.');
    }

    let got: Omit<SavedAthlete, 'playerId' | 'name'>;
    try {
      const parsed = parseHitTraxCsv(cap.csvText, cap.tzOffsetMin);
      const tz = cap.timeZone || (await this.academy.get()).timeZone || 'UTC';
      got = await this.saveNumbers(id, parsed, cap.tzOffsetMin, tz, playerId, new Set(ns), userId, entry?.reportId ?? null);
    } catch (e) {
      await this.updateResult(id, (r) => { const a = addingOf(r); delete a[playerId]; return { ...r, adding: a }; });
      if (e instanceof BadRequestException || e instanceof ConflictException || e instanceof NotFoundException) throw e;
      this.logger.error(`HitTrax add numbers ${id}/${playerId} failed: ${(e as Error).message}`);
      throw new BadRequestException('Adding the numbers didn’t finish. Refresh and try again.');
    }
    const name = entry?.name || (await this.athleteNames([playerId]))[playerId] || '';
    await this.updateResult(id, (r) => {
      const a = addingOf(r);
      delete a[playerId];
      const saved = (Array.isArray(r.saved) ? r.saved : []) as SavedAthlete[];
      const next: SavedAthlete = {
        playerId, name, ...got,
        reportCreated: got.reportCreated || !!entry?.reportCreated,
        addedAt: new Date().toISOString(),
        ...(entry ? { videoRows: entry.rows } : {}),
      };
      const i = saved.findIndex((s) => s.playerId === playerId);
      return { ...r, adding: a, saved: i >= 0 ? saved.map((s, k) => (k === i ? next : s)) : [...saved, next] };
    });
    return this.get(id);
  }

  /** Read-change-write the result JSON, retried if it changed meanwhile
   *  (two athletes' numbers added at once). */
  private async updateResult(id: string, change: (r: Record<string, any>) => Record<string, any>) {
    for (let i = 0; i < 8; i++) {
      const cap = await this.prisma.hitTraxCapture.findUnique({ where: { id }, select: { result: true } });
      if (!cap) return;
      const r = await this.prisma.hitTraxCapture.updateMany({
        where: { id, result: cap.result },
        data: { result: JSON.stringify(change(parseJson(cap.result))) },
      });
      if (r.count) return;
    }
    throw new ConflictException('This session is busy — refresh and try again.');
  }

  /** Most recent Hitting report gets the file beside its other HitTrax files
   *  (nothing replaced); an athlete with no Hitting report gets a new one.
   *  `file` null (a video-only save): the report is only looked up -- or made,
   *  empty -- for the video to go on; its content is left as it is.
   *  `preferReportId`: use that report instead, if it's still this
   *  athlete's Hitting report (numbers added later go with the video). */
  private async placeOnReport(
    playerId: string, when: Date, file: { name: string; uploadId: string; rows: number; metrics: number; via: string } | null, createdById: string,
    preferReportId: string | null = null,
  ): Promise<{ reportId: string; created: boolean }> {
    const preferred = preferReportId
      ? await this.prisma.report.findFirst({ where: { id: preferReportId, playerId, reportType: 'HITTING' }, select: { id: true, content: true } })
      : null;
    const latest = preferred ?? await this.prisma.report.findFirst({
      where: { playerId, reportType: 'HITTING' },
      orderBy: { createdAt: 'desc' },
      select: { id: true, content: true },
    });
    if (latest && !file) return { reportId: latest.id, created: false };
    if (latest && file) {
      /* The report's files are read under its lock: a file another save
         adds to it at the same moment isn't lost. */
      await this.reports.transformContent(latest.id, async (c) => {
        const csvUploads = { ...(c.csvUploads && typeof c.csvUploads === 'object' ? c.csvUploads : {}) };
        csvUploads.hittrax = addFileToHitTraxSlot(csvUploads.hittrax, file);
        return { ...c, csvUploads };
      });
      return { reportId: latest.id, created: false };
    }
    const created = await this.prisma.report.create({
      data: {
        playerId,
        createdById,
        reportType: 'HITTING',
        title: CAPTURE_REPORT_TITLE,
        content: JSON.stringify(file ? { csvUploads: { hittrax: addFileToHitTraxSlot(null, file) } } : {}),
        createdAt: when,
      },
      select: { id: true },
    });
    await this.reports.mergeContent(created.id, { set: {} });
    return { reportId: created.id, created: true };
  }

  /* ── helpers ────────────────────────────────────────────────────────── */

  private async find(id: string) {
    const cap = await this.prisma.hitTraxCapture.findUnique({ where: { id } });
    if (!cap || cap.status === 'DISCARDED') throw new NotFoundException('Capture not found');
    return cap;
  }

  selectionsOf(json: string): Selection[] {
    try {
      const a = JSON.parse(json);
      if (!Array.isArray(a)) return [];
      return a
        .filter((s) => s && Number.isFinite(s.at) && (s.playerId === null || typeof s.playerId === 'string'))
        .map((s): Selection => (s.by === 'cage' ? { at: s.at, playerId: s.playerId, by: 'cage' } : { at: s.at, playerId: s.playerId }))
        .sort((x, y) => x.at - y.at);
    } catch { return []; }
  }

  private async checkPlayer(raw: unknown): Promise<string> {
    if (typeof raw !== 'string' || !raw) throw new BadRequestException('Pick an athlete.');
    const p = await this.prisma.player.findUnique({ where: { id: raw }, select: { id: true } });
    if (!p) throw new BadRequestException('That athlete no longer exists.');
    return p.id;
  }

  async checkPlayers(ids: (string | null)[]) {
    const want = [...new Set(ids.filter(Boolean) as string[])];
    if (!want.length) return;
    const found = await this.prisma.player.findMany({ where: { id: { in: want } }, select: { id: true } });
    if (found.length !== want.length) throw new BadRequestException('One of those athletes no longer exists.');
  }

  async athleteNames(ids: string[]): Promise<Record<string, string>> {
    if (!ids.length) return {};
    const ps = await this.prisma.player.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, lastName: true } });
    return Object.fromEntries(ps.map((p) => [p.id, `${p.firstName} ${p.lastName}`.trim()]));
  }

  private async userNames(ids: string[]): Promise<Map<string, string>> {
    const want = [...new Set(ids)];
    if (!want.length) return new Map();
    const us = await this.prisma.user.findMany({ where: { id: { in: want } }, select: { id: true, name: true, email: true } });
    return new Map(us.map((u) => [u.id, (u.name || u.email || '').trim()]));
  }
}

/* ── pure helpers (exported for tests) ──────────────────────────────────── */

export function cleanPitch(raw: unknown, lo: number, hi: number): PitchInput {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const localId = Number(o.localId);
  if (!Number.isInteger(localId) || localId < 1) throw new BadRequestException('Bad pitch id.');
  const at = Number(o.at);
  if (!Number.isFinite(at) || at < lo || at > hi) throw new BadRequestException('Pitch time is outside this capture.');
  const kind = String(o.kind);
  if (!KINDS.has(kind)) throw new BadRequestException('Bad pitch kind.');
  const p = o.p == null ? null : intOrNull(o.p);
  const block = intOrNull(o.block) ?? 0;
  const num = (v: unknown, min: number, max: number) => {
    if (v == null) return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= min && n <= max ? n : null;
  };
  const playerId = o.playerId == null || o.playerId === '' ? null : typeof o.playerId === 'string' ? o.playerId : null;
  return {
    localId, p: kind === 'tee' ? null : p, block, at: Math.round(at), kind,
    ev: num(o.ev, 0, 200), la: num(o.la, -90, 90), dist: num(o.dist, 0, 1000), pts: num(o.pts, 0, 1000),
    foul: o.foul === true, marked: o.marked === true, late: o.late === true, playerId,
    starred: o.starred === true,
  };
}

function intOrNull(v: unknown): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n < 1_000_000 ? n : null;
}

/** The report's HitTrax slot with `file` added beside what's already there. */
export function addFileToHitTraxSlot(existing: unknown, file: { name: string; uploadId: string; rows: number; metrics: number; via?: string }) {
  const files = [...slotFiles(existing).filter((f) => f.uploadId !== file.uploadId), file];
  return {
    vendor: 'HitTrax',
    files,
    uploadIds: files.map((f) => f.uploadId),
    uploadId: files[0].uploadId,
    rows: files.reduce((n, f) => n + (f.rows || 0), 0),
    metrics: files.reduce((n, f) => n + (f.metrics || 0), 0),
  };
}

/** "Dec 2 · 6:39–7:06 PM" in the HitTrax PC's zone. */
export function sessionLabel(from: number, to: number, tz: string): string {
  const fmt = (o: Intl.DateTimeFormatOptions, at: number) => {
    try { return new Intl.DateTimeFormat('en-US', { timeZone: tz, ...o }).format(at); }
    catch { return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...o }).format(at); }
  };
  const day = fmt({ month: 'short', day: 'numeric' }, from);
  const a = fmt({ hour: 'numeric', minute: '2-digit' }, from);
  const b = fmt({ hour: 'numeric', minute: '2-digit' }, to);
  const am = (s: string) => s.slice(-2);
  const t1 = am(a) === am(b) ? a.slice(0, -3) : a;
  return `${day} · ${t1}–${b}`;
}

/** The kept "which athlete each row was saved to" of a capture's result,
 *  or null (saved before it was kept, or not readable). */
export function rowsByPlayerOf(result: Record<string, any>): Record<string, number[]> | null {
  const raw = result?.rowsByPlayer;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Record<string, number[]> = {};
  for (const [pid, ns] of Object.entries(raw)) {
    if (!pid || !Array.isArray(ns)) continue;
    const ok = ns.filter((n) => Number.isInteger(n));
    if (ok.length) out[pid] = ok;
  }
  return out;
}

/** Rows with the kept athletes put back (a row nobody was saved to = null). */
export function assignRows<T extends { n: number; playerId: string | null }>(rows: T[], kept: Record<string, number[]>): T[] {
  const who = new Map<number, string>();
  for (const [pid, ns] of Object.entries(kept)) for (const n of ns) who.set(n, pid);
  return rows.map((r) => ({ ...r, playerId: who.get(r.n) ?? null }));
}

function addingOf(result: Record<string, any>): Record<string, number> {
  const a = result?.adding;
  return a && typeof a === 'object' && !Array.isArray(a) ? { ...a } : {};
}

function parseJson(v: string | null | undefined): Record<string, any> {
  if (!v) return {};
  try {
    const o = JSON.parse(v);
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch { return {}; }
}

export type { MatchedRow };
