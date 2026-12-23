import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { ReportsService } from '../reports/reports.service';
import { parseHitTraxCsv } from '../hittrax/hittrax-match';
import type { JwtPayload } from '../auth/jwt.util';
import {
  BuildCtx, CaptureCsv, ContentUndo, MetricRow, PointConflict, PointVideo, ReportLite, Section,
  cleanRef, contentTables, describeContentRef, metricTables, parseObj, removeFromContent, restoreToContent, sortTables,
  tableForRows, trackmanAggregates,
} from './player-data-build';
import { chartSessions } from './chart-sessions';
import { AcademyService } from '../academy/academy.service';

/* ─────────────────────────────────────────────────────────────────────────
   Data -> Player Data (coaches only). Lists every data point an athlete has;
   any coach (not Viewers -- the guard blocks their POSTs) can delete one.
   A delete goes to "Recently deleted" for 30 days (DeletedDataPoint), then
   is purged the next time anyone opens the tab.

   After a delete or restore everything built from the point is redone: a
   TrackMan upload's session averages, the report's trend points and the
   athlete's leaderboards.
   ───────────────────────────────────────────────────────────────────────── */

const KEEP_DAYS = 30;
const SECONDS_PER_SWING = 4; // older links without start times: each 2 s clip at half speed

type MetricsPayload = { type: 'metrics'; at: string | null; rows: (Omit<MetricRow, 'recordedAt'> & { recordedAt: string; unit: string; createdAt: string; playerId: string })[] };
type ContentPayload = { type: 'content'; at: string | null; reportId: string; undo: ContentUndo };

@Injectable()
export class PlayerDataService {
  private readonly logger = new Logger(PlayerDataService.name);

  constructor(private prisma: PrismaService, private reports: ReportsService, private academy: AcademyService) {}

  /* ── list ─────────────────────────────────────────────────────────────── */

  async list(playerId: string) {
    const player = await this.prisma.player.findUnique({ where: { id: playerId }, select: { id: true, firstName: true, lastName: true } });
    if (!player) throw new NotFoundException('Athlete not found');
    await this.purge();

    const [metrics, reports] = await Promise.all([
      this.prisma.metric.findMany({
        where: { playerId, NOT: { source: { startsWith: 'REPORT_' } } },
        select: { id: true, source: true, metricType: true, value: true, unit: true, recordedAt: true, rawData: true, uploadId: true },
      }),
      this.prisma.report.findMany({
        where: { playerId },
        select: { id: true, title: true, reportType: true, content: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const ctx = await this.context(metrics, reports);
    const tables = sortTables([...metricTables(metrics, ctx), ...contentTables(reports)]);
    const charts = chartSessions(metrics, ctx, (await this.academy.get()).timeZone);
    const deleted = await this.prisma.deletedDataPoint.count({ where: { playerId } });
    return { player: { id: player.id, name: `${player.firstName} ${player.lastName}`.trim() }, tables, charts, deleted };
  }

  /** Report + file name per upload, HitTrax capture CSVs, swing videos. */
  private async context(metrics: MetricRow[], reports: ReportLite[]): Promise<BuildCtx> {
    const uploads: BuildCtx['uploads'] = new Map();
    const swingVideos: BuildCtx['swingVideos'] = new Map();
    for (const r of reports) {
      const content = parseObj(r.content) ?? {};
      const title = r.title?.trim() || `${r.reportType.charAt(0)}${r.reportType.slice(1).toLowerCase()} report`;
      const slots = content.csvUploads && typeof content.csvUploads === 'object' ? Object.values(content.csvUploads) : [];
      for (const slot of slots as any[]) {
        const files: any[] = Array.isArray(slot?.files) ? slot.files : [];
        const ids: string[] = Array.isArray(slot?.uploadIds) ? slot.uploadIds : slot?.uploadId ? [slot.uploadId] : [];
        for (const id of ids) {
          if (typeof id !== 'string' || uploads.has(id)) continue;
          const f = files.find((x) => x?.uploadId === id);
          const name = f?.name ?? f?.fileName ?? (ids.length === 1 ? slot?.fileName ?? slot?.name : null) ?? null;
          uploads.set(id, { reportId: r.id, reportTitle: title, fileName: typeof name === 'string' ? baseName(name) : null });
        }
      }
      for (const v of Array.isArray(content.videos) ? content.videos : []) {
        const link = v?.hittrax;
        if (!v?.id || !link?.captureId || !Array.isArray(link.rows)) continue;
        const starts: unknown[] | null = Array.isArray(link.starts) && link.starts.length === link.rows.length ? link.starts : null;
        link.rows.forEach((n: number, i: number) => {
          const key = `${link.captureId}:${n}`;
          const at = starts && typeof starts[i] === 'number' ? (starts[i] as number) : i * SECONDS_PER_SWING;
          const video: PointVideo = { id: String(v.id), title: String(v.name || 'HitTrax video'), startSec: at };
          swingVideos.set(key, [...(swingVideos.get(key) ?? []), video]);
        });
      }
    }

    // File names the reports don't carry, and which uploads came from a capture.
    const uploadIds = [...new Set(metrics.map((m) => m.uploadId).filter((x): x is string => !!x))];
    const csvUploads = uploadIds.length
      ? await this.prisma.csvUpload.findMany({ where: { id: { in: uploadIds } }, select: { id: true, fileUrl: true } })
      : [];
    const uploadCapture = new Map<string, string>();
    for (const u of csvUploads) {
      const cap = /^hittrax-capture:(.+)$/.exec(u.fileUrl)?.[1];
      if (cap) uploadCapture.set(u.id, cap);
      const known = uploads.get(u.id);
      const name = cap ? 'HitTrax capture' : baseName(u.fileUrl.replace(/^email:/, ''));
      if (!known) uploads.set(u.id, { reportId: '', reportTitle: '', fileName: name });
      else if (!known.fileName) known.fileName = name;
    }

    // Capture CSVs, only for capture swings saved before the row was kept.
    const needCaptures = new Set<string>();
    for (const m of metrics) {
      if (m.source !== 'HITTRAX' || m.metricType !== 'max_exit_velo' || !m.uploadId) continue;
      const cap = uploadCapture.get(m.uploadId);
      if (cap && !parseObj(m.rawData)?.row) needCaptures.add(cap);
    }
    const captures: BuildCtx['captures'] = new Map();
    if (needCaptures.size) {
      const caps = await this.prisma.hitTraxCapture.findMany({
        where: { id: { in: [...needCaptures] } },
        select: { id: true, csvText: true, tzOffsetMin: true },
      });
      for (const c of caps) {
        if (!c.csvText) continue;
        try {
          const parsed = parseHitTraxCsv(c.csvText, c.tzOffsetMin ?? 0);
          const csv: CaptureCsv = {
            captureId: c.id,
            rows: parsed.rows.map((r) => ({ n: r.n, at: r.at, velo: r.velo, record: parsed.records[r.idx] })),
          };
          captures.set(c.id, csv);
        } catch (e) {
          this.logger.warn(`Capture ${c.id} CSV unreadable for Player Data: ${(e as Error).message}`);
        }
      }
    }
    return { uploads, uploadCapture, captures, swingVideos };
  }

  /* ── delete ───────────────────────────────────────────────────────────── */

  async remove(playerId: string, rawRef: unknown, user: JwtPayload) {
    const ref = cleanRef(rawRef);
    if (!ref) throw new BadRequestException('Which data point?');
    const who = await this.whoIs(user);

    if (ref.kind === 'metrics') {
      const ids = ref.ids;
      const rows = await this.prisma.metric.findMany({ where: { id: { in: ids }, playerId } });
      if (rows.length !== ids.length) throw new ConflictException('That data point was already deleted or changed — reload the page.');
      if (rows.some((r) => r.source.startsWith('REPORT_'))) throw new BadRequestException('Report trend points come from the report itself.');
      const { key, section } = tableForRows(rows);
      const payload: MetricsPayload = {
        type: 'metrics',
        at: rows[0].recordedAt.toISOString(),
        rows: rows.map((r) => ({ ...r, recordedAt: r.recordedAt.toISOString(), createdAt: r.createdAt.toISOString() })),
      };
      /* All or nothing: if another coach deleted some of these meanwhile,
         nothing is deleted and no trash entry is made. */
      const trash = await this.prisma.$transaction(async (tx) => {
        const gone = await tx.metric.deleteMany({ where: { id: { in: ids }, playerId } });
        if (gone.count !== ids.length) throw new ConflictException('That data point was already deleted or changed — reload the page.');
        return tx.deletedDataPoint.create({
          data: { playerId, section, tableKey: key, label: metricsLabel(key, rows), payload: JSON.stringify(payload), ...who },
        });
      });
      await this.afterMetricsChange(playerId, rows);
      return { ok: true, deletedId: trash.id };
    }

    if (ref.kind === 'typed' || ref.kind === 'entry' || ref.kind === 'box' || ref.kind === 'move' || ref.kind === 'armThrow') {
      const report = await this.prisma.report.findUnique({ where: { id: ref.reportId }, select: { id: true, playerId: true, title: true, reportType: true, createdAt: true } });
      if (!report || report.playerId !== playerId) throw new NotFoundException('Report not found');
      let trashId = '';
      try {
        await this.reports.transformContent(report.id, async (content, tx, reportType) => {
          const { content: next, undo } = removeFromContent(reportType, content, ref);
          const title = report.title?.trim() || `${reportType.charAt(0)}${reportType.slice(1).toLowerCase()} report`;
          const where = describeContentRef(reportType, content, ref, title);
          const at = undo.op === 'entry' ? undo.entry.date : report.createdAt.toISOString();
          const payload: ContentPayload = { type: 'content', at, reportId: report.id, undo };
          const trash = await tx.deletedDataPoint.create({
            data: { playerId, section: where.section, tableKey: where.key, label: where.label, payload: JSON.stringify(payload), ...who },
          });
          trashId = trash.id;
          return next;
        });
      } catch (e) {
        if (e instanceof PointConflict) throw new ConflictException(e.message);
        throw e;
      }
      return { ok: true, deletedId: trashId };
    }
    throw new BadRequestException('Unknown data point.');
  }

  /* ── recently deleted + restore ──────────────────────────────────────── */

  async deleted(playerId: string) {
    await this.purge();
    const rows = await this.prisma.deletedDataPoint.findMany({
      where: { playerId },
      orderBy: { deletedAt: 'desc' },
      select: { id: true, section: true, tableKey: true, label: true, payload: true, deletedAt: true, deletedByName: true },
    });
    return rows.map(({ payload, ...r }) => ({
      ...r,
      at: (parseObj(payload)?.at as string | null) ?? null,
      expiresAt: new Date(r.deletedAt.getTime() + KEEP_DAYS * 86_400_000).toISOString(),
    }));
  }

  async restore(id: string) {
    await this.purge();
    const entry = await this.prisma.deletedDataPoint.findUnique({ where: { id } });
    if (!entry) throw new NotFoundException('That deleted data point is gone (restored already, or past 30 days).');
    const payload = parseObj(entry.payload) as MetricsPayload | ContentPayload | null;
    if (!payload) throw new BadRequestException('That deleted data point can\'t be read.');

    if (payload.type === 'metrics') {
      const rows = payload.rows.map((r) => ({ ...r, recordedAt: new Date(r.recordedAt), createdAt: new Date(r.createdAt) }));
      const uploadIds = [...new Set(rows.map((r) => r.uploadId).filter((x): x is string => !!x))];
      if (uploadIds.length) {
        const live = await this.prisma.csvUpload.count({ where: { id: { in: uploadIds } } });
        if (live < uploadIds.length) {
          throw new ConflictException('The upload it came from was deleted since (its report or file was removed), so it can\'t come back.');
        }
      }
      const existing = new Set((await this.prisma.metric.findMany({ where: { id: { in: rows.map((r) => r.id) } }, select: { id: true } })).map((r) => r.id));
      const missing = rows.filter((r) => !existing.has(r.id));
      await this.prisma.$transaction([
        this.prisma.metric.createMany({ data: missing }),
        this.prisma.deletedDataPoint.delete({ where: { id } }),
      ]);
      await this.afterMetricsChange(entry.playerId, rows);
      return { ok: true };
    }

    const report = await this.prisma.report.findUnique({ where: { id: payload.reportId }, select: { id: true, playerId: true, createdAt: true } });
    if (!report || report.playerId !== entry.playerId) throw new ConflictException('Its report was deleted since, so it can\'t come back.');
    const reportDay = await this.reports.reportDay(report.createdAt);
    try {
      await this.reports.transformContent(report.id, async (content, tx, reportType) => {
        const next = restoreToContent(reportType, content, payload.undo, { reportDay, newId: randomUUID });
        await tx.deletedDataPoint.delete({ where: { id } });
        return next;
      });
    } catch (e) {
      if (e instanceof PointConflict) throw new ConflictException(e.message);
      throw e;
    }
    return { ok: true };
  }

  /* ── keeping derived numbers right ───────────────────────────────────── */

  /** Readings came out or went back: redo TrackMan session averages, the
   *  reports' trend points and the leaderboards. */
  private async afterMetricsChange(playerId: string, rows: { source: string; metricType: string; rawData: string | null; uploadId: string | null }[]) {
    try {
      const tmUploads = new Set(
        rows.filter((r) => r.source === 'TRACKMAN' && r.metricType === 'trackman_pitch' && r.uploadId && tableForRows([r]).key === 'TRACKMAN')
          .map((r) => r.uploadId!),
      );
      for (const uploadId of tmUploads) await this.reaverageTrackman(uploadId, playerId);

      const uploadIds = new Set(rows.map((r) => r.uploadId).filter((x): x is string => !!x));
      const reports = await this.prisma.report.findMany({ where: { playerId }, select: { id: true, content: true } });
      const touched = reports.filter((r) => {
        const cu = parseObj(r.content)?.csvUploads;
        if (!cu || typeof cu !== 'object') return false;
        return Object.values(cu).some((slot: any) =>
          (Array.isArray(slot?.uploadIds) ? slot.uploadIds : [slot?.uploadId]).some((id: unknown) => typeof id === 'string' && uploadIds.has(id)));
      });
      for (const r of touched) await this.reports.resync(r.id);
      if (!touched.length) await this.reports.recomputeLeaderboards(playerId);
    } catch (e) {
      this.logger.warn(`Player Data recalculation for ${playerId} failed: ${(e as Error).message}`);
    }
  }

  /** A TrackMan upload's session averages from the pitches it has now. */
  private async reaverageTrackman(uploadId: string, playerId: string) {
    const all = await this.prisma.metric.findMany({
      where: { uploadId, playerId, source: 'TRACKMAN' },
      orderBy: { recordedAt: 'asc' },
    });
    const pitches = all.filter((m) => m.metricType === 'trackman_pitch');
    const aggs = all.filter((m) => m.metricType !== 'trackman_pitch');
    const pdf = aggs.some((a) => parseObj(a.rawData)?.source === 'trackman_pdf_aggregate') || pitches.some((p) => parseObj(p.rawData)?.pdfSource);
    const computed = trackmanAggregates(pitches.map((p) => parseObj(p.rawData) ?? {}), pdf ? 'pdf' : 'csv');
    const recordedAt = aggs[0]?.recordedAt ?? pitches[0]?.recordedAt ?? new Date();
    await this.prisma.$transaction([
      this.prisma.metric.deleteMany({ where: { id: { in: aggs.map((a) => a.id) } } }),
      this.prisma.metric.createMany({
        data: computed.map((c) => ({
          playerId, source: 'TRACKMAN', metricType: c.metricType, value: c.value, unit: c.unit, recordedAt, uploadId,
          rawData: JSON.stringify({ source: pdf ? 'trackman_pdf_aggregate' : 'trackman_aggregate', pitchCount: c.pitchCount }),
        })),
      }),
    ]);
  }

  private async purge() {
    const cutoff = new Date(Date.now() - KEEP_DAYS * 86_400_000);
    await this.prisma.deletedDataPoint.deleteMany({ where: { deletedAt: { lt: cutoff } } });
  }

  private async whoIs(user: JwtPayload): Promise<{ deletedById: string | null; deletedByName: string | null }> {
    const u = await this.prisma.user.findUnique({ where: { id: user.sub }, select: { name: true } }).catch(() => null);
    const name = u?.name?.trim() ?? '';
    return { deletedById: user.sub ?? null, deletedByName: name || null };
  }
}

/** "s3://bucket/uploads/x/session.csv" -> "session.csv". */
const baseName = (name: string) => name.split(/[\\/]/).pop() || name;

/** "HitTrax swing · 95.2 mph" for the Recently deleted list. */
function metricsLabel(key: string, rows: { metricType: string; value: number; rawData: string | null }[]): string {
  const v = (t: string) => rows.find((r) => r.metricType === t)?.value;
  const f = (n: number | undefined) => (n == null ? '—' : String(Math.round(n * 10) / 10));
  switch (key) {
    case 'TRACKMAN': {
      const raw = parseObj(rows[0].rawData) ?? {};
      return `TrackMan pitch · ${raw.pitchType ?? 'Pitch'} · ${f(rows[0].value)} mph`;
    }
    case 'TRACKMAN_SESSION': return `TrackMan session · ${rows.filter((r) => r.metricType === 'trackman_pitch').length || '?'} pitches`;
    case 'HITTRAX': return `HitTrax swing · ${f(v('max_exit_velo'))} mph`;
    case 'HITTRAX_POI': return `HitTrax contact point · ${f(Number(parseObj(rows[0].rawData)?.velo) || undefined)} mph`;
    case 'FULL_SWING': return v('max_exit_velo') != null ? `Full Swing swing · ${f(v('max_exit_velo'))} mph` : `Full Swing swing · bat speed ${f(v('bat_speed'))} mph`;
    case 'BLAST_MOTION': return `Blast Motion set · max bat speed ${f(v('max_bat_speed'))} mph`;
    default: return `${rows[0].metricType.replace(/_/g, ' ')} ${f(rows[0].value)}`;
  }
}

export type { Section };
