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
  addPdfToSlot, addressedToInbox, bareAddress, displayName, MailAuth, reportFileKind, senderVerdict, slotFiles,
  verifyWebhookSignature,
} from './inbox-core';

/* ─────────────────────────────────────────────────────────────────────────
   Email inbox: a coach emails a TrackMan Session Report PDF to the app's
   address; it lands on that athlete's Pitching report.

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
/** IntegrationAthleteLink provider for "name on a TrackMan report = athlete". */
export const TRACKMAN_EMAIL_PROVIDER = 'trackman-email';
const SENDERS_KEY = 'inboxSenders';
const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** Rows accepted per day -- a ceiling on what a flood of emails can store. */
const DAILY_CAP = 300;
export const INBOX_REPORT_TITLE = 'TrackMan Session';

/** Statuses a row may be (re)processed from. */
const RETRYABLE = ['received', 'unmatched', 'error', 'held'];
/** A row still "received"/"processing" after this long was interrupted (e.g. a deploy). */
const STUCK_MS = 10 * 60_000;
/** At most one "needs attention" notice to the Admins per this window. */
const ATTENTION_WINDOW_MS = 30 * 60_000;
/** Rows from "Try it with a PDF" -- the Admin chose the file, no sender to check. */
const isTestRow = (emailId: string) => emailId.startsWith('test-');

type Row = InboundEmail;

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
      : [{ ...base, providerId: emailId, status: 'ignored', result: JSON.stringify({ note: 'No PDF attached' }) }];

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

  private async download(url: string): Promise<Buffer> {
    const u = new URL(url);
    if (u.protocol !== 'https:') throw new Error('Attachment link is not https');
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000), redirect: 'follow' });
    if (!res.ok) throw new Error(`Attachment download answered ${res.status}`);
    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_FILE_BYTES) throw new Error('Attachment is larger than 20 MB');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_FILE_BYTES) throw new Error('Attachment is larger than 20 MB');
    return buf;
  }

  /** Copy the email's files into their rows, check the sender, process. */
  async fetchAndProcess(emailId: string): Promise<void> {
    // Only files not downloaded yet (a retry must not touch placed ones).
    const rows = await this.prisma.inboundEmail.findMany({ where: { emailId, status: 'received' }, select: { id: true, providerId: true } });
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
  async processRow(id: string, opts: { auth?: MailAuth | null; trusted?: boolean } = {}): Promise<Outcome> {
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
    const prev = parseJson(row.result);
    await this.prisma.inboundEmail.update({
      where: { id },
      data: {
        status: outcome.status,
        playerId: outcome.playerId ?? row.playerId ?? null,
        reportId: outcome.reportId ?? null,
        uploadId: outcome.uploadId ?? null,
        result: JSON.stringify({ ...(prev.auth ? { auth: prev.auth } : {}), ...outcome.result }),
        processedAt: new Date(),
      },
    });
    void this.notify(row, outcome).catch(() => {});
    return outcome;
  }

  private async place(row: Row, opts: { auth?: MailAuth | null; trusted?: boolean }): Promise<Outcome> {
    if (!row.fileData) return { status: 'error', result: { error: 'The file was never downloaded -- ask the coach to send it again' } };
    if (reportFileKind(row.filename, row.contentType) !== 'pdf') {
      return { status: 'ignored', result: { note: 'Only TrackMan Session Report PDFs are read for now' } };
    }

    if (!opts.trusted) {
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
    if (o.status === 'processed' && o.playerId) {
      const coach = await this.prisma.user.findFirst({ where: { email: row.fromAddress, role: 'COACH' }, select: { id: true } });
      if (coach) {
        await this.notifications.create(coach.id, {
          type: 'REPORT', title: `TrackMan report added — ${athlete}`,
          body: `${o.result.pitches ?? ''} pitches${o.result.createdReport ? ' · new Pitching report' : ' · added to Pitching report'}`,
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
        type: 'DATA_IMPORT', title: 'An emailed TrackMan report needs attention',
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
        fileSize: true, athleteName: true, sessionDate: true, playerId: true, reportId: true, result: true, processedAt: true,
      },
    });
    return {
      configured: !!this.secret && !!this.apiKey,
      webhookReady: !!this.secret,
      apiKeyReady: !!this.apiKey,
      addresses: this.addresses,
      coachSenders: await this.coachEmails(),
      extraSenders: await this.extraSenders(),
      emails: rows.map((r) => {
        const res = parseJson(r.result);
        delete res.auth;
        return { ...r, result: res };
      }),
    };
  }

  /** "The name on these reports is this athlete" -- saved, then retried. */
  async link(id: string, playerId: string, actorId: string) {
    const row = await this.prisma.inboundEmail.findUnique({ where: { id }, select: { athleteName: true } });
    if (!row) throw new NotFoundException('Email not found');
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
    if (reportFileKind(file.originalname, file.mimetype) !== 'pdf') throw new BadRequestException('Send a TrackMan Session Report PDF');
    if (file.buffer.length > MAX_FILE_BYTES) throw new BadRequestException('File is larger than 20 MB');
    const emailId = `test-${Date.now()}`;
    const created = await this.prisma.inboundEmail.create({
      data: {
        providerId: emailId, emailId, fromAddress: actor.email.toLowerCase(), fromName: 'Test upload (Settings)',
        subject: 'Test upload', receivedAt: new Date(), status: 'received',
        filename: file.originalname.slice(0, 200), contentType: 'application/pdf', fileSize: file.buffer.length,
        fileHash: createHash('sha256').update(file.buffer).digest('hex'), fileData: file.buffer,
      },
      select: { id: true },
    });
    await this.processRow(created.id, { trusted: true });
    return this.one(created.id);
  }

  private async one(id: string) {
    const r = await this.prisma.inboundEmail.findUnique({
      where: { id },
      select: {
        id: true, fromAddress: true, fromName: true, subject: true, receivedAt: true, status: true, filename: true,
        fileSize: true, athleteName: true, sessionDate: true, playerId: true, reportId: true, result: true, processedAt: true,
      },
    });
    if (!r) throw new NotFoundException('Email not found');
    const res = parseJson(r.result);
    delete res.auth;
    return { ...r, result: res };
  }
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
