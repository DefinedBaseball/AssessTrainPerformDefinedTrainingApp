import {
  BadRequestException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash } from 'crypto';
import type { InboundEmail } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { AcademyService } from '../../academy/academy.service';
import { ReportsService } from '../../reports/reports.service';
import { UploadsService } from '../../uploads/uploads.service';
import { CsvProcessingService } from '../../uploads/csv-processing.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { extractTrackmanPdf } from '../../uploads/parsers/trackman-pdf-parser';
import { readTrackmanPdf } from '../../uploads/parsers/trackman-pdf-read';
import { readTrackmanHeader, normName } from '../../uploads/parsers/trackman-pdf-header';
import { localDate } from '../move/move-session';
import {
  addPdfToSlot, addressedToInbox, bareAddress, displayName, INBOX_REPORT_TITLE, MailAuth, reportFileKind, senderVerdict,
  slotFiles, TRACKMAN_EMAIL_PROVIDER, verifyWebhookSignature,
} from './inbox-core';
import { TrackmanVideoService, type StoredVideo } from '../trackman-video/trackman-video.service';
import { decideAthlete } from '../trackman-video/trackman-video-read';

export { INBOX_REPORT_TITLE, TRACKMAN_EMAIL_PROVIDER };

/* ─────────────────────────────────────────────────────────────────────────
   Email inbox: a coach emails a TrackMan Session Report PDF -- or a TrackMan
   pitch video -- to the app's address; it lands on that athlete's Pitching
   report. (Videos: see placeVideo -- the name is read off the picture.)

   1. Resend receives the email and calls POST /integrations/inbox/webhook/resend
      (signed). We store one InboundEmail row per PDF and answer at once.
   2. In the background: fetch the email (sender checks) and its attachments
      from Resend's API -- download links expire, so the file is copied into
      the row straight away.
   3. Sender must be a coach (or an address an Admin allowed) AND verified
      (DKIM / DMARC / SPF pass). Otherwise "held" until an Admin allows it.
   4. Read the athlete's name + date off the report, find the athlete (a saved
      link, else an exact first + last name match), store the pitches exactly
      like an upload on a report, and add the file to the athlete's MOST
      RECENT Pitching report, beside any TrackMan PDF already on it (nothing is
      replaced). A new "TrackMan Session" report only if they have none.
   ───────────────────────────────────────────────────────────────────────── */

const RESEND_API = 'https://api.resend.com';
const SENDERS_KEY = 'inboxSenders';
const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** A 12-second TrackMan clip is ~15 MB; email services stop near 25 MB. */
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
/** Rows accepted per day -- a ceiling on what a flood of emails can store. */
const DAILY_CAP = 300;

/** Statuses a row may be (re)processed from. */
const RETRYABLE = ['received', 'unmatched', 'error', 'held'];
/** A row still "received"/"processing" after this long was interrupted (e.g. a deploy). */
const STUCK_MS = 10 * 60_000;
/** At most one "needs attention" notice to the Admins per this window. */
const ATTENTION_WINDOW_MS = 30 * 60_000;
/** Rows from "Try it with a PDF" -- the Admin chose the file, no sender to check. */
const isTestRow = (emailId: string) => emailId.startsWith('test-');

type Row = InboundEmail;

interface ProcessOpts {
  /** Resend's sender checks (undefined = use the ones stored on the row). */
  auth?: MailAuth | null;
  /** Skip the sender check (an Admin approved it, or a test upload). */
  trusted?: boolean;
  /** Videos: the athlete a coach picked for it. */
  playerId?: string;
  /** Videos: the file itself, when it didn't come by email (test upload). */
  videoBuffer?: Buffer;
}

/** What is kept on a video row once it's read + stored (its bytes never are). */
const VIDEO_KEEP = ['kind', 'video', 'reads', 'title', 'pitchType', 'speed', 'placed'] as const;

interface Outcome {
  status: 'processed' | 'unmatched' | 'held' | 'duplicate' | 'ignored' | 'error';
  playerId?: string | null;
  reportId?: string | null;
  uploadId?: string | null;
  result: Record<string, unknown>;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

@Injectable()
export class InboxService implements OnApplicationBootstrap {
  private readonly logger = new Logger('Inbox');
  private lastAttentionAt = 0;

  constructor(
    private prisma: PrismaService,
    private academy: AcademyService,
    private reports: ReportsService,
    private uploads: UploadsService,
    private csv: CsvProcessingService,
    private notifications: NotificationsService,
    private trackmanVideos: TrackmanVideoService,
  ) {}

  /* ── Config ─────────────────────────────────────────────────────────── */

  private get secret() { return process.env.RESEND_INBOUND_SECRET?.trim() || ''; }
  private get apiKey() { return process.env.RESEND_API_KEY?.trim() || ''; }
  /** INBOX_ADDRESS: the address coaches send to (comma-separate several). */
  private get addresses(): string[] {
    return (process.env.INBOX_ADDRESS || '').split(',').map((a) => a.trim().toLowerCase()).filter(Boolean);
  }

  /** Extra allowed senders an Admin added (coaches are always allowed). */
  private async extraSenders(): Promise<string[]> {
    const row = await this.prisma.appSetting.findUnique({ where: { key: SENDERS_KEY } });
    try {
      const v = JSON.parse(row?.value || '[]');
      return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
    } catch {
      return [];
    }
  }

  private async saveExtraSenders(list: string[]) {
    const value = JSON.stringify([...new Set(list.map((s) => s.toLowerCase()))].sort());
    await this.prisma.appSetting.upsert({ where: { key: SENDERS_KEY }, create: { key: SENDERS_KEY, value }, update: { value } });
  }

  private async coachEmails(): Promise<string[]> {
    const rows = await this.prisma.user.findMany({ where: { role: 'COACH', status: 'ACTIVE' }, select: { email: true } });
    return rows.map((r) => r.email.toLowerCase());
  }

  private async allowedSenders(): Promise<Set<string>> {
    return new Set([...(await this.coachEmails()), ...(await this.extraSenders())]);
  }

  /* ── Webhook ────────────────────────────────────────────────────────── */

  async receiveWebhook(raw: Buffer | undefined, headers: Record<string, string | undefined>) {
    if (!this.secret) throw new ServiceUnavailableException('The email inbox is not set up');
    const body = raw ? raw.toString('utf8') : '';
    const ok = verifyWebhookSignature(this.secret, {
      id: headers['svix-id'], timestamp: headers['svix-timestamp'], signature: headers['svix-signature'],
    }, body);
    if (!ok) throw new UnauthorizedException('Bad signature');

    let evt: any;
    try { evt = JSON.parse(body); } catch { throw new BadRequestException('Not JSON'); }
    if (evt?.type !== 'email.received') return { ok: true, ignored: String(evt?.type || 'unknown') };
    const d = evt.data || {};
    const emailId = str(d.email_id);
    if (!emailId) throw new BadRequestException('No email id');

    const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
    const to = list(d.to);
    // The inbox may be CC'd or BCC'd -- Resend lists the real recipient in received_for.
    const recipients = [...to, ...list(d.cc), ...list(d.bcc), ...list(d.received_for)];
    if (!addressedToInbox(recipients, this.addresses)) {
      this.logger.log(`Email ${emailId} isn't for the inbox address (to ${recipients.join(', ')}) -- ignored`);
      return { ok: true, ignored: 'address' };
    }
    const since = new Date(Date.now() - 24 * 3600_000);
    if ((await this.prisma.inboundEmail.count({ where: { createdAt: { gte: since } } })) >= DAILY_CAP) {
      this.logger.warn(`Inbox daily cap reached -- email ${emailId} not stored`);
      return { ok: true, ignored: 'daily-cap' };
    }

    const base = {
      emailId,
      fromAddress: bareAddress(d.from),
      fromName: displayName(d.from),
      toAddress: to.map(bareAddress).join(', ').slice(0, 500) || null,
      subject: str(d.subject).slice(0, 300) || null,
      receivedAt: new Date(str(d.created_at) || evt.created_at || Date.now()),
    };
    const files = (Array.isArray(d.attachments) ? d.attachments : [])
      .filter((a: any) => reportFileKind(a?.filename, a?.content_type));
    const rows = files.length
      ? files.map((a: any) => ({
        ...base, providerId: `${emailId}:${str(a.id)}`, status: 'received',
        filename: str(a.filename).slice(0, 200) || null, contentType: str(a.content_type).slice(0, 100) || null,
      }))
      : [{ ...base, providerId: emailId, status: 'ignored', result: JSON.stringify({ note: 'No TrackMan PDF or video attached' }) }];

    let added = 0;
    for (const r of rows) {
      // Resend retries a webhook that didn't get a 2xx: the same email can arrive twice.
      if (await this.prisma.inboundEmail.findUnique({ where: { providerId: r.providerId }, select: { id: true } })) continue;
      await this.prisma.inboundEmail.create({ data: r });
      added++;
    }
    if (added && files.length) {
      void this.fetchAndProcess(emailId).catch((err) => this.logger.warn(`Inbox email ${emailId}: ${err?.message || err}`));
    }
    return { ok: true, stored: added };
  }

  /* ── Resend API ─────────────────────────────────────────────────────── */

  private async resend(path: string): Promise<any> {
    if (!this.apiKey) throw new Error('RESEND_API_KEY is not set');
    const res = await fetch(`${RESEND_API}${path}`, {
      headers: { Authorization: `Bearer ${this.apiKey}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401 || res.status === 403) {
      throw new Error("The Resend API key can't read received emails -- it needs Full access in Resend");
    }
    if (!res.ok) throw new Error(`Resend ${path} answered ${res.status}`);
    return res.json();
  }

  private async download(url: string, max = MAX_FILE_BYTES): Promise<Buffer> {
    const u = new URL(url);
    if (u.protocol !== 'https:') throw new Error('Attachment link is not https');
    const res = await fetch(url, { signal: AbortSignal.timeout(max > MAX_FILE_BYTES ? 90_000 : 30_000), redirect: 'follow' });
    if (!res.ok) throw new Error(`Attachment download answered ${res.status}`);
    const tooBig = `Attachment is larger than ${Math.round(max / 1048576)} MB`;
    const len = Number(res.headers.get('content-length') || 0);
    if (len > max) throw new Error(tooBig);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > max) throw new Error(tooBig);
    return buf;
  }

  /** Copy the email's files into their rows, check the sender, process. */
  async fetchAndProcess(emailId: string): Promise<void> {
    // Only files not downloaded yet (a retry must not touch placed ones).
    const rows = await this.prisma.inboundEmail.findMany({
      where: { emailId, status: 'received' }, select: { id: true, providerId: true, filename: true, contentType: true, result: true },
    });
    if (!rows.length) return;
    let email: any;
    let attachments: any[] = [];
    try {
      email = await this.resend(`/emails/receiving/${encodeURIComponent(emailId)}`);
      const list = await this.resend(`/emails/receiving/${encodeURIComponent(emailId)}/attachments?limit=100`);
      attachments = Array.isArray(list?.data) ? list.data : [];
    } catch (err: any) {
      await this.prisma.inboundEmail.updateMany({
        where: { emailId, status: 'received' },
        data: { status: 'error', result: JSON.stringify({ error: err?.message || String(err) }), processedAt: new Date() },
      });
      return;
    }
    const auth: MailAuth | null = email?.authentication && typeof email.authentication === 'object' ? email.authentication : null;
    const fromName = displayName(email?.headers?.from) ?? undefined;
    for (const r of rows) {
      /* A video is only downloaded once its sender passes (placeVideo), and
         never into the row -- it's stored like any clip. */
      if (reportFileKind(r.filename, r.contentType) === 'video') {
        await this.prisma.inboundEmail.update({
          where: { id: r.id },
          data: { result: JSON.stringify({ ...parseJson(r.result), auth }), ...(fromName ? { fromName } : {}) },
        });
        await this.processRow(r.id, { auth }).catch((err) => this.logger.warn(`Inbox row ${r.id}: ${err?.message || err}`));
        continue;
      }
      const attId = r.providerId.split(':')[1];
      const a = attachments.find((x) => str(x?.id) === attId);
      try {
        if (!a?.download_url) throw new Error('Attachment not found in Resend');
        const buf = await this.download(str(a.download_url));
        await this.prisma.inboundEmail.update({
          where: { id: r.id },
          data: {
            fileData: buf, fileSize: buf.length, fileHash: createHash('sha256').update(buf).digest('hex'),
            result: JSON.stringify({ auth }),
            ...(fromName ? { fromName } : {}),
          },
        });
      } catch (err: any) {
        await this.prisma.inboundEmail.update({
          where: { id: r.id },
          data: { status: 'error', result: JSON.stringify({ error: err?.message || String(err) }), processedAt: new Date() },
        });
        continue;
      }
      await this.processRow(r.id, { auth }).catch((err) => this.logger.warn(`Inbox row ${r.id}: ${err?.message || err}`));
    }
  }

  /* ── Processing ─────────────────────────────────────────────────────── */

  /**
   * Read, match and place one file. `auth` = Resend's sender checks (null when
   * re-processing later: the stored result keeps them). `trusted` skips the
   * sender check (an Admin approved it, or it came from the in-app test upload).
   */
  async processRow(id: string, opts: ProcessOpts = {}): Promise<Outcome> {
    // Claim it: two triggers (webhook retry + a coach's click) can't both run.
    const claimed = await this.prisma.inboundEmail.updateMany({
      where: { id, status: { in: RETRYABLE } },
      data: { status: 'processing' },
    });
    if (!claimed.count) {
      const row = await this.prisma.inboundEmail.findUnique({ where: { id }, select: { status: true } });
      if (!row) throw new NotFoundException('Email not found');
      throw new BadRequestException(`Already ${row.status}`);
    }
    const row = (await this.prisma.inboundEmail.findUnique({ where: { id } }))!;
    let outcome: Outcome;
    try {
      outcome = await this.place(row, opts);
    } catch (err: any) {
      outcome = { status: 'error', result: { error: err?.message || String(err) } };
    }
    /* Re-read: a video row saves what it read part-way through, and that
       must survive whatever happens after (an error included). */
    const now = parseJson((await this.prisma.inboundEmail.findUnique({ where: { id }, select: { result: true } }))?.result);
    const keep: Record<string, unknown> = now.auth ? { auth: now.auth } : {};
    /* An Admin let this email in: running it again (picking its athlete,
       Process again) mustn't hold it again. */
    if (now.approved === true || (opts.trusted && !isTestRow(row.emailId))) keep.approved = true;
    if (now.kind === 'video') for (const k of VIDEO_KEEP) if (now[k] !== undefined) keep[k] = now[k];
    await this.prisma.inboundEmail.update({
      where: { id },
      data: {
        status: outcome.status,
        playerId: outcome.playerId ?? row.playerId ?? null,
        reportId: outcome.reportId ?? null,
        uploadId: outcome.uploadId ?? null,
        result: JSON.stringify({ ...keep, ...outcome.result }),
        processedAt: new Date(),
      },
    });
    void this.notify(row, outcome).catch(() => {});
    return outcome;
  }

  private async place(row: Row, opts: ProcessOpts): Promise<Outcome> {
    if (reportFileKind(row.filename, row.contentType) === 'video') return this.placeVideo(row, opts);
    if (!row.fileData) return { status: 'error', result: { error: 'The file was never downloaded -- ask the coach to send it again' } };
    if (reportFileKind(row.filename, row.contentType) !== 'pdf') {
      return { status: 'ignored', result: { note: 'Only TrackMan Session Report PDFs and TrackMan videos are read for now' } };
    }

    if (!opts.trusted && parseJson(row.result).approved !== true) {
      const auth = opts.auth !== undefined ? opts.auth : (parseJson(row.result).auth as MailAuth | null) ?? null;
      const v = senderVerdict(row.fromAddress, await this.allowedSenders(), auth);
      if (!v.ok) return { status: 'held', result: { reason: v.reason } };
    }

    const buffer = Buffer.from(row.fileData);
    if (buffer.subarray(0, 5).toString('latin1') !== '%PDF-') return { status: 'error', result: { error: "That file isn't a PDF" } };
    const pages = await extractTrackmanPdf(buffer);
    const header = readTrackmanHeader(pages);
    await this.prisma.inboundEmail.update({
      where: { id: row.id },
      data: { athleteName: header.athleteName, sessionDate: header.sessionDate },
    });
    const summary: Record<string, unknown> = {
      athleteName: header.athleteName, sessionDate: header.sessionDate, sessionType: header.sessionType,
    };
    if (!header.athleteName) {
      return { status: 'unmatched', result: { ...summary, reason: "Couldn't read an athlete name on the report" } };
    }

    const athlete = await this.matchAthlete(header.athleteName);
    if ('reason' in athlete) return { status: 'unmatched', result: { ...summary, reason: athlete.reason } };
    Object.assign(summary, { athlete: athlete.name, matchedBy: athlete.via });

    // Same file already on this athlete (re-sent email): don't add it twice.
    if (row.fileHash) {
      /* Every earlier copy, not just one: only a copy whose report still
         exists counts -- a report that was deleted can be re-added. */
      const earlier = await this.prisma.inboundEmail.findMany({
        where: { fileHash: row.fileHash, playerId: athlete.id, status: 'processed', id: { not: row.id }, reportId: { not: null } },
        select: { reportId: true, uploadId: true },
      });
      // Only while that copy is still ON its report: a report that was deleted,
      // or a PDF a coach removed from it, can be added again.
      let live: string | null = null;
      for (const e of earlier) {
        const rep = await this.prisma.report.findUnique({ where: { id: e.reportId! }, select: { id: true, content: true } });
        const onIt = rep && e.uploadId && slotFiles(parseJson(rep.content).csvUploads?.trackman_pdf).some((f) => f.uploadId === e.uploadId);
        if (onIt) { live = rep!.id; break; }
      }
      if (live) return { status: 'duplicate', playerId: athlete.id, reportId: live, result: { ...summary, note: 'This report was already added' } };
    }

    const when = header.sessionDate ? new Date(`${header.sessionDate}T12:00:00Z`) : row.receivedAt;
    const { result } = await readTrackmanPdf(buffer, when, pages);
    if (!result.totalRows) return { status: 'error', playerId: athlete.id, result: { ...summary, error: 'No pitch data found on the report' } };

    const coach = await this.prisma.user.findFirst({
      where: { email: row.fromAddress, role: 'COACH' }, select: { id: true },
    });
    const uploader = coach?.id
      ?? (await this.prisma.user.findFirst({ where: { isPrimaryAdmin: true }, select: { id: true } }))?.id
      ?? 'inbox';
    const upload = await this.uploads.createUploadRecord({
      uploadedById: uploader, source: 'TRACKMAN', fileUrl: `email:${row.filename || 'report.pdf'}`,
    });
    const metrics = await this.csv.storeParsedMetricsForPlayer(result.success, { playerId: athlete.id, uploadId: upload.id, source: 'TRACKMAN' });
    await this.uploads.updateUploadStatus(upload.id, { status: 'COMPLETED', totalRows: result.totalRows, successRows: metrics });

    const file = { name: row.filename || 'TrackMan report.pdf', uploadId: upload.id, rows: result.totalRows, metrics, via: 'email' };
    let placed: { reportId: string; created: boolean; date: string };
    try {
      placed = await this.placeOnReport(athlete.id, when, file, coach?.id ?? null);
    } catch (err) {
      // Not on a report: don't leave the pitches behind (Process again re-adds them).
      await this.prisma.metric.deleteMany({ where: { uploadId: upload.id } }).catch(() => {});
      await this.uploads.updateUploadStatus(upload.id, { status: 'FAILED', errorDetails: String((err as any)?.message || err) }).catch(() => {});
      throw err;
    }
    return {
      status: 'processed', playerId: athlete.id, reportId: placed.reportId, uploadId: upload.id,
      result: {
        ...summary, pitches: result.totalRows, createdReport: placed.created, date: placed.date,
        ...(await this.pitchingTabWarning(athlete.id, athlete.name)),
      },
    };
  }

  /**
   * An emailed TrackMan pitch video. The sender is checked BEFORE anything is
   * downloaded. Then, one video at a time: download it, read the athlete's
   * name (and pitch type + speed, for its title) off the picture, store it
   * like any clip, and add it to the athlete's most recent Pitching report.
   *
   * What was read and where the video went are kept on the row (result.video,
   * result.reads) as soon as they're known, so "Pick athlete" or "Process
   * again" never needs the email or the reader again. The bytes themselves
   * are never kept in the row.
   */
  private async placeVideo(row: Row, opts: ProcessOpts): Promise<Outcome> {
    const prev = parseJson(row.result);
    if (!opts.trusted && prev.approved !== true) {
      const auth = opts.auth !== undefined ? opts.auth : (prev.auth as MailAuth | null) ?? null;
      const v = senderVerdict(row.fromAddress, await this.allowedSenders(), auth);
      if (!v.ok) return { status: 'held', result: { kind: 'video', reason: v.reason } };
    }
    return this.trackmanVideos.queue(async () => {
      /* Fresh from the row: another run of this same email (a "Process
         again" clicked while this one waited its turn) may already have
         read it -- or even placed it, and it mustn't go on twice. */
      const cur = parseJson((await this.prisma.inboundEmail.findUnique({ where: { id: row.id }, select: { result: true } }))?.result);
      const done = cur.placed && typeof cur.placed === 'object' ? (cur.placed as VideoPlaced) : null;
      if (done && (await this.prisma.video.findUnique({ where: { id: done.videoId }, select: { id: true } }))) {
        return {
          status: 'processed', playerId: done.playerId, reportId: done.reportId,
          result: { kind: 'video', title: cur.title, ...done },
        };
      }
      let kept: VideoKept | null = cur.kind === 'video' && cur.video?.url && Array.isArray(cur.reads)
        ? { video: cur.video, reads: cur.reads, title: str(cur.title) || 'TrackMan Pitch', pitchType: cur.pitchType ?? null, speed: cur.speed ?? null }
        : null;
      if (!kept) {
        const buffer = opts.videoBuffer ?? await this.downloadVideo(row);
        const fileHash = createHash('sha256').update(buffer).digest('hex');
        await this.prisma.inboundEmail.update({ where: { id: row.id }, data: { fileSize: buffer.length, fileHash } });
        const dup = await this.videoAlreadyAdded(row.id, fileHash);
        if (dup) {
          return {
            status: 'duplicate', playerId: dup.playerId, reportId: dup.reportId,
            result: { kind: 'video', athlete: dup.athlete, title: dup.title, note: 'This video was already added' },
          };
        }
        const reading = await this.trackmanVideos.read(buffer, row.filename);
        if (!reading.nameReads.length) {
          /* Not one frame came out: not a video we can open -- don't store it. */
          return { status: 'error', result: { kind: 'video', error: "Couldn't open this video — send the .mov or .mp4 TrackMan saved" } };
        }
        const stored = await this.trackmanVideos.store(buffer, row.filename, reading.title);
        kept = { video: stored, reads: reading.nameReads, title: reading.title, pitchType: reading.pitchType, speed: reading.speed };
        await this.prisma.inboundEmail.update({
          where: { id: row.id },
          data: {
            result: JSON.stringify({
              ...(cur.auth ? { auth: cur.auth } : {}),
              ...(cur.approved === true || (opts.trusted && !isTestRow(row.emailId)) ? { approved: true } : {}),
              kind: 'video', ...kept,
            }),
          },
        });
      }
      const base = { kind: 'video', ...kept };

      /* Whose is it: the athlete a coach picked, else the name read. */
      let athlete: { id: string; name: string; via: 'picked' | 'name' };
      if (opts.playerId) {
        const p = await this.prisma.player.findUnique({ where: { id: opts.playerId }, select: { id: true, firstName: true, lastName: true } });
        if (!p) throw new NotFoundException('Athlete not found');
        athlete = { id: p.id, name: `${p.firstName} ${p.lastName}`.trim(), via: 'picked' };
      } else {
        const d = decideAthlete(kept.reads, await this.trackmanVideos.rosterNames());
        const p = d.playerId
          ? await this.prisma.player.findUnique({ where: { id: d.playerId }, select: { id: true, firstName: true, lastName: true } })
          : null;
        const name = p ? `${p.firstName} ${p.lastName}`.trim() : null;
        await this.prisma.inboundEmail.update({ where: { id: row.id }, data: { athleteName: (name ?? d.read)?.slice(0, 120) ?? null } });
        if (d.status === 'check' && p) {
          return {
            status: 'unmatched',
            result: { ...base, suggestedPlayerId: p.id, suggestedName: name, reason: `The name looks like ${name} but wasn't read clearly — check it's them` },
          };
        }
        if (d.status !== 'matched' || !p) {
          return {
            status: 'unmatched',
            result: { ...base, reason: d.read ? `No athlete found for the name read: "${d.read}"` : "Couldn't read a name on the video" },
          };
        }
        athlete = { id: p.id, name: name!, via: 'name' };
      }

      const coach = await this.prisma.user.findFirst({ where: { email: row.fromAddress, role: 'COACH' }, select: { id: true } });
      const added = await this.trackmanVideos.addToAthlete({
        playerId: athlete.id, title: kept.title, stored: kept.video, createdById: coach?.id ?? null,
      });
      const placed: VideoPlaced = {
        playerId: athlete.id, reportId: added.reportId, athlete: athlete.name, matchedBy: athlete.via, videoId: added.videoId,
        createdReport: added.createdReport, date: added.date, ...(added.warning ? { warning: added.warning } : {}),
      };
      /* Saved at once: the video is on the athlete now, whatever happens next. */
      const latest = parseJson((await this.prisma.inboundEmail.findUnique({ where: { id: row.id }, select: { result: true } }))?.result);
      await this.prisma.inboundEmail.update({
        where: { id: row.id },
        data: { result: JSON.stringify({ ...latest, placed }), ...(opts.playerId ? { athleteName: athlete.name } : {}) },
      });
      return { status: 'processed', playerId: athlete.id, reportId: added.reportId, result: { ...base, ...placed } };
    });
  }

  /** The video, fresh from Resend (download links expire, so never a stored one). */
  private async downloadVideo(row: Row): Promise<Buffer> {
    if (isTestRow(row.emailId)) throw new Error("This test video wasn't kept — try it again with the file");
    const attId = row.providerId.split(':')[1];
    const list = await this.resend(`/emails/receiving/${encodeURIComponent(row.emailId)}/attachments?limit=100`);
    const a = (Array.isArray(list?.data) ? list.data : []).find((x: any) => str(x?.id) === attId);
    if (!a?.download_url) throw new Error('The video is no longer in Resend — ask the coach to send it again');
    return this.download(str(a.download_url), MAX_VIDEO_BYTES);
  }

  /** The same video already placed (re-sent email), while its clip still exists. */
  private async videoAlreadyAdded(rowId: string, fileHash: string) {
    const earlier = await this.prisma.inboundEmail.findMany({
      where: { fileHash, status: 'processed', id: { not: rowId } },
      select: { playerId: true, reportId: true, result: true },
    });
    for (const e of earlier) {
      const r = parseJson(e.result);
      if (r.kind !== 'video' || typeof r.videoId !== 'string') continue;
      if (await this.prisma.video.findUnique({ where: { id: r.videoId }, select: { id: true } })) {
        return { playerId: e.playerId, reportId: e.reportId, athlete: r.athlete ?? null, title: r.title ?? null };
      }
    }
    return null;
  }

  /** The profile only shows the Pitching tab for athletes marked P (and not
   *  hidden by a coach) -- say so, or the report looks like it vanished. */
  private async pitchingTabWarning(playerId: string, name: string): Promise<{ warning?: string }> {
    const p = await this.prisma.player.findUnique({ where: { id: playerId }, select: { positions: true, hiddenTabs: true } });
    if (!p) return {};
    const positions = (p.positions || '').split(',').map((x) => x.trim().toUpperCase());
    let hidden: unknown = [];
    try { hidden = JSON.parse(p.hiddenTabs || '[]'); } catch { /* none */ }
    if (!positions.includes('P')) return { warning: `${name} isn't marked as a pitcher, so the Pitching tab is hidden — add P to their positions to see it` };
    if (Array.isArray(hidden) && hidden.includes('pitching')) return { warning: `The Pitching tab is hidden on ${name}'s profile — show it with the eye icon to see this report` };
    return {};
  }

  /** The athlete whose name is on the report, or why there isn't one. */
  async matchAthlete(name: string): Promise<{ id: string; name: string; via: 'link' | 'name' } | { reason: string }> {
    const key = normName(name);
    if (!key) return { reason: "Couldn't read an athlete name on the report" };
    const link = await this.prisma.integrationAthleteLink.findUnique({
      where: { provider_externalRef: { provider: TRACKMAN_EMAIL_PROVIDER, externalRef: key } },
      select: { player: { select: { id: true, firstName: true, lastName: true } } },
    });
    if (link?.player) return { id: link.player.id, name: `${link.player.firstName} ${link.player.lastName}`.trim(), via: 'link' };

    const players = await this.prisma.player.findMany({
      select: { id: true, firstName: true, lastName: true, user: { select: { status: true } } },
    });
    const hits = players.filter((p) =>
      normName(`${p.firstName} ${p.lastName}`) === key && (!p.user || ['ACTIVE', 'LOCKED'].includes(p.user.status)));
    if (hits.length === 1) return { id: hits[0].id, name: `${hits[0].firstName} ${hits[0].lastName}`.trim(), via: 'name' };
    if (hits.length > 1) return { reason: `More than one athlete is named "${name}" -- pick the right one` };
    return { reason: `No athlete named "${name}"` };
  }

  /**
   * Add the file to the athlete's MOST RECENT Pitching report, beside any
   * TrackMan PDF already on it (keep both -- nothing is replaced; a coach can
   * remove either from the report's uploads). Only an athlete with no
   * Pitching report at all gets a new "TrackMan Session" report.
   */
  private async placeOnReport(
    playerId: string, when: Date, file: { name: string; uploadId: string; rows: number; metrics: number; via: string },
    createdById: string | null,
  ): Promise<{ reportId: string; created: boolean; date: string }> {
    const tz = (await this.academy.get()).timeZone || 'UTC';
    const latest = await this.prisma.report.findFirst({
      where: { playerId, reportType: 'PITCHING' },
      orderBy: { createdAt: 'desc' },
      select: { id: true, content: true, createdAt: true },
    });
    if (latest) {
      const c = parseJson(latest.content);
      const csvUploads = { ...(c.csvUploads && typeof c.csvUploads === 'object' ? c.csvUploads : {}) };
      csvUploads.trackman_pdf = addPdfToSlot(csvUploads.trackman_pdf, file);
      await this.reports.mergeContent(latest.id, { set: { csvUploads } });
      return { reportId: latest.id, created: false, date: localDate(latest.createdAt, { offsetMinutes: null, tz }) };
    }
    const created = await this.prisma.report.create({
      data: {
        playerId,
        createdById,
        reportType: 'PITCHING',
        title: INBOX_REPORT_TITLE,
        content: JSON.stringify({ csvUploads: { trackman_pdf: addPdfToSlot(null, file) } }),
        createdAt: when,
      },
      select: { id: true },
    });
    /* Through the normal save path too, so a new report gets the same metric
       sync + leaderboard refresh as one the file was added to. */
    await this.reports.mergeContent(created.id, { set: {} });
    return { reportId: created.id, created: true, date: localDate(when, { offsetMinutes: null, tz }) };
  }

  /* ── Notifications ──────────────────────────────────────────────────── */

  private async notify(row: Row, o: Outcome) {
    const athlete = (o.result.athlete as string) || (o.result.athleteName as string) || 'an athlete';
    const video = o.result.kind === 'video';
    if (o.status === 'processed' && o.playerId) {
      const coach = await this.prisma.user.findFirst({ where: { email: row.fromAddress, role: 'COACH' }, select: { id: true } });
      if (coach && video) {
        /* A session is often one email per pitch: one notice per athlete
           while it's unread (half an hour), not one per video. */
        await this.notifications.createOnce(coach.id, {
          type: 'REPORT', title: `TrackMan videos added — ${athlete}`,
          body: `${o.result.title ?? 'Pitch video'}${o.result.createdReport ? ' · new Pitching report' : ' · added to Pitching report'}`,
          linkUrl: `/athletes/${o.playerId}?tab=pitching`, entityId: `trackman-videos-${o.playerId}`,
        }, ATTENTION_WINDOW_MS);
      } else if (coach) {
        const where = o.result.createdReport ? ' · new Pitching report' : ' · added to Pitching report';
        await this.notifications.create(coach.id, {
          type: 'REPORT', title: `TrackMan report added — ${athlete}`,
          body: `${o.result.pitches ?? ''} pitches${where}`,
          linkUrl: `/athletes/${o.playerId}?tab=pitching`, entityId: row.id,
        });
      }
      return;
    }
    if (['unmatched', 'held', 'error'].includes(o.status)) {
      // A flood of junk email mustn't fill the Admins' bell: one notice per window.
      if (Date.now() - this.lastAttentionAt < ATTENTION_WINDOW_MS) return;
      this.lastAttentionAt = Date.now();
      await this.notifications.notifyAdmins({
        type: 'DATA_IMPORT', title: `An emailed TrackMan ${video ? 'video' : 'report'} needs attention`,
        body: String(o.result.reason || o.result.error || o.result.note || o.status),
        linkUrl: '/settings?tab=integrations', entityId: row.id,
      });
    }
  }

  /* ── Admin (Settings → Integrations) ────────────────────────────────── */

  async overview() {
    const rows = await this.prisma.inboundEmail.findMany({
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: {
        id: true, fromAddress: true, fromName: true, subject: true, receivedAt: true, status: true, filename: true,
        contentType: true, fileSize: true, athleteName: true, sessionDate: true, playerId: true, reportId: true, result: true,
        processedAt: true,
      },
    });
    return {
      configured: !!this.secret && !!this.apiKey,
      webhookReady: !!this.secret,
      apiKeyReady: !!this.apiKey,
      addresses: this.addresses,
      coachSenders: await this.coachEmails(),
      extraSenders: await this.extraSenders(),
      emails: rows.map((r) => this.shape(r)),
    };
  }

  /** "The name on these reports is this athlete" -- saved, then retried. */
  async link(id: string, playerId: string, actorId: string) {
    const row = await this.prisma.inboundEmail.findUnique({
      where: { id }, select: { athleteName: true, status: true, emailId: true, filename: true, contentType: true },
    });
    if (!row) throw new NotFoundException('Email not found');
    /* A video: this one video is theirs. No name link is saved -- a name
       read off a picture may be a letter off, and must not steer others. */
    if (reportFileKind(row.filename, row.contentType) === 'video') {
      if (row.status !== 'unmatched') throw new BadRequestException(`Already ${row.status}`);
      const player = await this.prisma.player.findUnique({ where: { id: playerId }, select: { id: true } });
      if (!player) throw new NotFoundException('Athlete not found');
      await this.processRow(id, { trusted: isTestRow(row.emailId), playerId });
      return this.one(id);
    }
    if (!row.athleteName) throw new BadRequestException('No athlete name was read from this report');
    const player = await this.prisma.player.findUnique({ where: { id: playerId }, select: { id: true } });
    if (!player) throw new NotFoundException('Athlete not found');
    const externalRef = normName(row.athleteName);
    await this.prisma.integrationAthleteLink.upsert({
      where: { provider_externalRef: { provider: TRACKMAN_EMAIL_PROVIDER, externalRef } },
      create: { provider: TRACKMAN_EMAIL_PROVIDER, externalRef, playerId, createdById: actorId },
      update: { playerId },
    });
    // Every unmatched report with this name now goes to that athlete.
    const waiting = await this.prisma.inboundEmail.findMany({
      where: { status: 'unmatched' }, select: { id: true, athleteName: true, emailId: true },
    });
    for (const w of waiting) {
      if (w.athleteName && normName(w.athleteName) === externalRef) {
        await this.processRow(w.id, { trusted: isTestRow(w.emailId) }).catch(() => {});
      }
    }
    return this.one(id);
  }

  /** An Admin allows this sender from now on, then the held email is placed. */
  async allowSender(id: string) {
    const row = await this.prisma.inboundEmail.findUnique({ where: { id }, select: { fromAddress: true, status: true } });
    if (!row) throw new NotFoundException('Email not found');
    if (row.status !== 'held') throw new BadRequestException('This email isn\'t held');
    if (!row.fromAddress) throw new BadRequestException('This email has no sender address');
    if (!(await this.allowedSenders()).has(row.fromAddress)) {
      await this.saveExtraSenders([...(await this.extraSenders()), row.fromAddress]);
    }
    // The Admin approved THIS email, so it goes in as it is.
    await this.processRow(id, { trusted: true });
    /* Other held emails from that address go through the normal checks: a
       now-allowed sender is placed, but one that failed verification (a
       possible fake) stays held. */
    const held = await this.prisma.inboundEmail.findMany({
      where: { status: 'held', fromAddress: row.fromAddress, id: { not: id } }, select: { id: true, emailId: true },
    });
    for (const h of held) await this.processRow(h.id, { trusted: isTestRow(h.emailId) }).catch(() => {});
    return this.one(id);
  }

  async removeSender(email: string) {
    const e = bareAddress(email);
    await this.saveExtraSenders((await this.extraSenders()).filter((s) => s !== e));
    return { ok: true };
  }

  /** Re-run one email (after fixing a name, or an error). Held ones need allowSender. */
  async processAgain(id: string) {
    const row = await this.prisma.inboundEmail.findUnique({ where: { id }, select: { status: true, fileSize: true, emailId: true, createdAt: true } });
    if (!row) throw new NotFoundException('Email not found');
    if (row.status === 'held') throw new BadRequestException('Allow the sender first');
    const stuck = row.status === 'processing' && Date.now() - row.createdAt.getTime() > STUCK_MS;
    if (!RETRYABLE.includes(row.status) && !stuck) throw new BadRequestException(`Already ${row.status}`);
    await this.rerun(id, row);
    return this.one(id);
  }

  /**
   * Run a row again with the SAME checks it first had: the sender check uses
   * the stored DKIM/SPF/DMARC results (only test uploads skip it). A file
   * that never downloaded is fetched from Resend again (fresh link).
   */
  private async rerun(id: string, row: { fileSize: number | null; emailId: string }) {
    await this.prisma.inboundEmail.update({ where: { id }, data: { status: 'received' } });
    if (row.fileSize == null && !isTestRow(row.emailId)) {
      await this.fetchAndProcess(row.emailId);
      return;
    }
    await this.processRow(id, { trusted: isTestRow(row.emailId) });
  }

  /* A deploy or restart mid-way leaves rows "received"/"processing": pick
     them up shortly after start-up. */
  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    const timer = setTimeout(() => { void this.sweepStuck().catch((err) => this.logger.warn(`Inbox sweep failed: ${err?.message || err}`)); }, 30_000);
    timer.unref?.();
  }

  async sweepStuck(): Promise<number> {
    const rows = await this.prisma.inboundEmail.findMany({
      where: { status: { in: ['received', 'processing'] }, createdAt: { lt: new Date(Date.now() - 2 * 60_000) } },
      select: { id: true, fileSize: true, emailId: true },
      take: 50,
    });
    for (const r of rows) await this.rerun(r.id, r).catch((err) => this.logger.warn(`Inbox row ${r.id}: ${err?.message || err}`));
    if (rows.length) this.logger.log(`Inbox: picked up ${rows.length} interrupted email(s)`);
    return rows.length;
  }

  /** Try the inbox with a file, as if it were emailed by this coach (no email needed). */
  async testUpload(actor: { sub: string; email: string }, file: { buffer: Buffer; originalname: string; mimetype: string }) {
    if (!file?.buffer?.length) throw new BadRequestException('No file');
    const kind = reportFileKind(file.originalname, file.mimetype);
    if (kind !== 'pdf' && kind !== 'video') throw new BadRequestException('Send a TrackMan Session Report PDF or a TrackMan video');
    const max = kind === 'video' ? MAX_VIDEO_BYTES : MAX_FILE_BYTES;
    if (file.buffer.length > max) throw new BadRequestException(`File is larger than ${Math.round(max / 1048576)} MB`);
    const emailId = `test-${Date.now()}`;
    const created = await this.prisma.inboundEmail.create({
      data: {
        providerId: emailId, emailId, fromAddress: actor.email.toLowerCase(), fromName: 'Test upload (Settings)',
        subject: 'Test upload', receivedAt: new Date(), status: 'received',
        filename: file.originalname.slice(0, 200),
        contentType: kind === 'video' ? (str(file.mimetype).slice(0, 100) || 'video/quicktime') : 'application/pdf',
        fileSize: file.buffer.length,
        fileHash: createHash('sha256').update(file.buffer).digest('hex'),
        // A video's bytes are never kept in the row (it's stored like any clip).
        fileData: kind === 'pdf' ? file.buffer : null,
      },
      select: { id: true },
    });
    await this.processRow(created.id, { trusted: true, ...(kind === 'video' ? { videoBuffer: file.buffer } : {}) });
    return this.one(created.id);
  }

  private async one(id: string) {
    const r = await this.prisma.inboundEmail.findUnique({
      where: { id },
      select: {
        id: true, fromAddress: true, fromName: true, subject: true, receivedAt: true, status: true, filename: true,
        contentType: true, fileSize: true, athleteName: true, sessionDate: true, playerId: true, reportId: true, result: true,
        processedAt: true,
      },
    });
    if (!r) throw new NotFoundException('Email not found');
    return this.shape(r);
  }

  /** A row for the Settings card: no sender-check details, raw name reads or
   *  storage links (the video is opened from the athlete's report). */
  private shape<T extends { result: string | null; filename: string | null; contentType: string | null }>(r: T) {
    const res = parseJson(r.result);
    delete res.auth;
    delete res.reads;
    delete res.video;
    delete res.placed;
    return { ...r, kind: reportFileKind(r.filename, r.contentType), result: res };
  }
}

interface VideoKept {
  video: StoredVideo;
  reads: string[];
  title: string;
  pitchType: string | null;
  speed: string | null;
}

/** Where a video went (kept on its row the moment it's added). */
interface VideoPlaced {
  playerId: string;
  reportId: string;
  athlete: string;
  matchedBy: 'picked' | 'name';
  videoId: string;
  createdReport: boolean;
  date: string;
  warning?: string;
}

function parseJson(v: string | null | undefined): Record<string, any> {
  if (!v) return {};
  try {
    const o = JSON.parse(v);
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch {
    return {};
  }
}
