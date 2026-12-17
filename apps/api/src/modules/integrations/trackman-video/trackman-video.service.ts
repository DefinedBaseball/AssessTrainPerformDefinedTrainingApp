import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import { PrismaService } from '../../../prisma/prisma.service';
import { AcademyService } from '../../academy/academy.service';
import { ReportsService } from '../../reports/reports.service';
import { VideosService } from '../../videos/videos.service';
import { BunnyService } from '../../videos/bunny.service';
import { S3Service } from '../../videos/s3.service';
import { INBOX_REPORT_TITLE, TRACKMAN_EMAIL_PROVIDER } from '../inbox/inbox-core';
import { localDate } from '../move/move-session';
import { ffmpegPath, readTrackmanVideo } from './trackman-video-frames';
import type { RosterName, VideoReading } from './trackman-video-read';

/* ─────────────────────────────────────────────────────────────────────────
   TrackMan pitch videos -> the athlete's most recent Pitching report.

   Two ways in, same result:
     • Bulk upload (/trackman-videos on the iPad): the iPad reads each name,
       the coach checks the list, and each video uploads like any other
       report video. The page asks here for the roster to match names
       against and for the report each athlete's videos go on.
     • Email (the TrackMan inbox): the server reads the name itself
       (readTrackmanVideo) and places the video -- see InboxService.

   The report is the athlete's MOST RECENT Pitching report (any date), the
   same rule as emailed TrackMan PDFs; a "TrackMan Session" report is made
   only for an athlete with no Pitching report at all.
   ───────────────────────────────────────────────────────────────────────── */

const UPLOAD_DIR = path.join(process.cwd(), 'uploads', 'videos');

/** Reading a video takes ~110-170 MB in the API for a few seconds, plus
 *  ~60 MB for ffmpeg beside it (one frame at a time, one thread; measured
 *  2026-12-17). The live API has 512 MB for both (and idles ~130 MB), so
 *  there a read only starts while the server is below this: 250 + 170 + 60
 *  leaves ~30 MB spare. Dev runs uncompiled (~700 MB) and has room. */
const READ_START_LIMIT_MB = Number(process.env.TRACKMAN_VIDEO_READ_LIMIT_MB)
  || (process.env.NODE_ENV === 'production' ? 250 : 4096);
const rssMb = () => process.memoryUsage().rss / 1048576;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface StoredVideo {
  url: string;
  hlsUrl?: string;
  size: number;
  name: string;
}

@Injectable()
export class TrackmanVideoService implements OnModuleInit {
  private readonly logger = new Logger('TrackManVideo');
  /** Emailed videos are read and stored one at a time (memory: one video's
   *  bytes + one reader on the 512 MB server). */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private prisma: PrismaService,
    private academy: AcademyService,
    private reports: ReportsService,
    private videos: VideosService,
    private bunny: BunnyService,
    private s3: S3Service,
  ) {}

  /** Say so at start if the video tool isn't there (scripts/get-ffmpeg.js
   *  runs in build:prod) -- otherwise it only shows on the first email. */
  onModuleInit() {
    const bin = ffmpegPath();
    if (bin) this.logger.log(`ffmpeg: ${bin}`);
    else this.logger.warn("ffmpeg is missing (apps/api/bin/ffmpeg) -- emailed TrackMan videos can't be read; run scripts/get-ffmpeg.js");
  }

  /** Run `fn` after every earlier queued job has finished. */
  queue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  /* ── Roster ─────────────────────────────────────────────────────────── */

  /** Athletes a video may belong to (as the PDF inbox: active, locked, or no login). */
  async athletes(): Promise<{ id: string; firstName: string; lastName: string }[]> {
    const rows = await this.prisma.player.findMany({
      select: { id: true, firstName: true, lastName: true, user: { select: { status: true } } },
    });
    return rows
      .filter((p) => !p.user || ['ACTIVE', 'LOCKED'].includes(p.user.status))
      .map(({ id, firstName, lastName }) => ({ id, firstName, lastName }));
  }

  /** Every name an athlete may appear under on a TrackMan video: their name
   *  in the app, plus the TrackMan name saved for them from emailed PDFs. */
  async rosterNames(): Promise<RosterName[]> {
    const athletes = await this.athletes();
    const ids = new Set(athletes.map((a) => a.id));
    const names: RosterName[] = athletes.map((a) => ({ playerId: a.id, name: `${a.firstName} ${a.lastName}`.trim() }));
    const links = await this.prisma.integrationAthleteLink.findMany({
      where: { provider: TRACKMAN_EMAIL_PROVIDER },
      select: { playerId: true, externalRef: true },
    });
    for (const l of links) if (ids.has(l.playerId) && l.externalRef) names.push({ playerId: l.playerId, name: l.externalRef });
    return names;
  }

  async roster() {
    const athletes = await this.athletes();
    athletes.sort((a, b) => `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`));
    return { athletes, names: await this.rosterNames() };
  }

  /* ── Where a video goes ─────────────────────────────────────────────── */

  /** The athlete's most recent Pitching report, or a new "TrackMan Session" one. */
  async pitchingReportFor(playerId: string, createdById: string | null): Promise<{ reportId: string; created: boolean; date: string; warning?: string }> {
    const player = await this.prisma.player.findUnique({
      where: { id: playerId }, select: { id: true, firstName: true, lastName: true, positions: true, hiddenTabs: true },
    });
    if (!player) throw new NotFoundException('Athlete not found');
    const latest = await this.prisma.report.findFirst({
      where: { playerId, reportType: 'PITCHING' },
      orderBy: { createdAt: 'desc' },
      select: { id: true, createdAt: true },
    });
    let report = latest;
    let created = false;
    if (!report) {
      report = await this.prisma.report.create({
        data: { playerId, createdById, reportType: 'PITCHING', title: INBOX_REPORT_TITLE, content: JSON.stringify({}) },
        select: { id: true, createdAt: true },
      });
      /* Through the normal save path, like any new report. */
      await this.reports.mergeContent(report.id, { set: {} });
      created = true;
    }
    const tz = (await this.academy.get()).timeZone || 'UTC';
    const warning = this.pitchingTabWarning(player);
    return {
      reportId: report.id, created, date: localDate(report.createdAt, { offsetMinutes: null, tz }),
      ...(warning ? { warning } : {}),
    };
  }

  /** The profile only shows the Pitching tab for athletes marked P (and not
   *  hidden by a coach) -- say so, or the video looks like it vanished. */
  private pitchingTabWarning(p: { firstName: string; lastName: string; positions: string | null; hiddenTabs: string | null }): string | null {
    const name = `${p.firstName} ${p.lastName}`.trim();
    const positions = (p.positions || '').split(',').map((x) => x.trim().toUpperCase());
    let hidden: unknown = [];
    try { hidden = JSON.parse(p.hiddenTabs || '[]'); } catch { /* none */ }
    if (!positions.includes('P')) return `${name} isn't marked as a pitcher, so the Pitching tab is hidden — add P to their positions to see it`;
    if (Array.isArray(hidden) && hidden.includes('pitching')) return `The Pitching tab is hidden on ${name}'s profile — show it with the eye icon to see this video`;
    return null;
  }

  /* ── Emailed videos ─────────────────────────────────────────────────── */

  /** Read the name, pitch type and speed off a video (one at a time). */
  async read(buffer: Buffer, filename: string | null): Promise<VideoReading> {
    /* Busy (a big upload or report in flight): wait for it to pass rather
       than risk running out of memory. */
    for (let i = 0; rssMb() > READ_START_LIMIT_MB; i++) {
      if (i >= 30) {
        this.logger.warn(`Video not read: server memory ${Math.round(rssMb())} MB stayed above ${READ_START_LIMIT_MB} MB`);
        throw new Error('The server was too busy to read the video — use Process again in a minute');
      }
      await sleep(2000);
    }
    const t0 = Date.now();
    const startMb = Math.round(rssMb());
    const roster = await this.rosterNames();
    const reading = await readTrackmanVideo(buffer, path.extname(filename || '') || '.mov', roster);
    this.logger.log(`Read a video in ${Date.now() - t0} ms (memory ${startMb} -> ${Math.round(rssMb())} MB): ${reading.athlete.status}`);
    if (!reading.nameReads.length) {
      this.logger.warn(`No frames could be taken from "${filename}" -- not an H.264/HEVC .mov/.mp4 ffmpeg can open`);
    }
    return reading;
  }

  /** Put the video where every other clip lives (Bunny on the live site,
   *  the local uploads folder in dev). No athlete yet -- that's addToAthlete. */
  async store(buffer: Buffer, filename: string | null, title: string): Promise<StoredVideo> {
    const name = (filename || 'TrackMan video.mov').slice(0, 200);
    const driver = process.env.STORAGE_DRIVER || 'local';
    if (driver === 'bunny' && this.bunny.isConfigured()) {
      const res = await this.bunny.uploadBuffer(buffer, title);
      return { url: res.mp4Url, hlsUrl: res.hlsUrl, size: buffer.length, name };
    }
    const ext = (path.extname(name) || '.mov').toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 6) || '.mov';
    const file = `${randomUUID()}${ext}`;
    if (driver === 's3' && this.s3.isConfigured()) {
      const key = `uploads/${new Date().toISOString().slice(0, 7)}/${file}`;
      await this.s3.putObjectFromBuffer(key, buffer, ext === '.mov' ? 'video/quicktime' : 'video/mp4');
      return { url: this.s3.publicUrlFor(key), size: buffer.length, name };
    }
    await fs.mkdir(UPLOAD_DIR, { recursive: true });
    await fs.writeFile(path.join(UPLOAD_DIR, file), buffer);
    return { url: `/api/videos/file/${file}`, size: buffer.length, name };
  }

  /** Make the stored video the athlete's and put it on their most recent
   *  Pitching report. */
  async addToAthlete(opts: { playerId: string; title: string; stored: StoredVideo; createdById: string | null }) {
    const athlete = await this.prisma.player.findUnique({ where: { id: opts.playerId }, select: { id: true } });
    if (!athlete) throw new BadRequestException('Athlete not found');
    const { reportId, created, date, warning } = await this.pitchingReportFor(opts.playerId, opts.createdById);
    const video = await this.videos.create({
      playerId: opts.playerId,
      title: opts.title.slice(0, 200),
      category: 'PITCHING',
      originalUrl: opts.stored.url,
    });
    await this.videos.updateStatus(video.id, 'READY', opts.stored.hlsUrl);
    try {
      await this.reports.attachVideo(reportId, {
        id: video.id, name: opts.stored.name, size: opts.stored.size, url: opts.stored.url, section: 'swing',
      });
    } catch (err) {
      /* Not on the report: take the clip row back off the athlete (the
         stored video stays -- the inbox row still points at it, so trying
         again doesn't need the email). */
      await this.prisma.video.delete({ where: { id: video.id } }).catch(() => undefined);
      throw err;
    }
    this.logger.log(`TrackMan video ${video.id} -> athlete ${opts.playerId}, report ${reportId}`);
    return { videoId: video.id, reportId, createdReport: created, date, warning };
  }
}
