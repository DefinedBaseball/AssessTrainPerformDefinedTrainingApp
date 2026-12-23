import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { LeaderboardsService } from '../leaderboards/leaderboards.service';
import { cleanPitchFields, describeRange, describeReading, isPossibleReading, withPossible } from '../../common/metric-limits';
import { trendPointsFor } from '../reports/trend-points';
import { AcademyService } from '../academy/academy.service';

@Injectable()
export class MetricsService {
  private readonly logger = new Logger(MetricsService.name);

  constructor(
    private prisma: PrismaService,
    private leaderboardsService: LeaderboardsService,
    private academy: AcademyService,
  ) {}

  async create(data: {
    playerId: string;
    source: string;
    metricType: string;
    value: number;
    unit: string;
    recordedAt: Date;
    rawData?: string;
  }) {
    if (!isPossibleReading(data.metricType, data.value)) {
      throw new BadRequestException(`${describeReading(data.metricType, data.value)} can't be real (possible: ${describeRange(data.metricType)})`);
    }
    const metric = await this.prisma.metric.create({ data });

    // Auto-recompute leaderboard for this player's grad year
    this.triggerLeaderboardRecompute([data.playerId]).catch(() => {});

    return metric;
  }

  async createMany(metrics: {
    playerId: string;
    source: string;
    metricType: string;
    value: number;
    unit: string;
    recordedAt: Date;
    rawData?: string;
  }[]) {
    /* Readings that can't be real are left out (common/metric-limits). */
    metrics = metrics.filter((m) => isPossibleReading(m.metricType, m.value));
    const result = await this.prisma.metric.createMany({ data: metrics });

    // Auto-recompute leaderboard for all affected players' grad years
    const playerIds = [...new Set(metrics.map(m => m.playerId))];
    this.triggerLeaderboardRecompute(playerIds).catch(() => {});

    return result;
  }

  /**
   * Look up the grad years for given player IDs and recompute their leaderboards.
   * Runs async (fire-and-forget) so it doesn't slow down the main response.
   */
  private async triggerLeaderboardRecompute(playerIds: string[]) {
    try {
      const players = await this.prisma.player.findMany({
        where: { id: { in: playerIds } },
        select: { gradYear: true },
      });
      const gradYears = [...new Set(
        players.map(p => p.gradYear).filter((y): y is number => y !== null),
      )];

      for (const year of gradYears) {
        await this.leaderboardsService.recompute(year);
      }

      if (gradYears.length > 0) {
        this.logger.log(`Leaderboard auto-recomputed for grad years: ${gradYears.join(', ')}`);
      }
    } catch (err) {
      this.logger.warn(`Leaderboard auto-recompute failed: ${err}`);
    }
  }

  async findByPlayer(
    playerId: string,
    options?: {
      source?: string;
      date?: string;      // specific date YYYY-MM-DD
      month?: string;     // YYYY-MM
      latest?: boolean;
      from?: string;
      to?: string;
      uploadIds?: string[];
    },
  ) {
    const where: any = { playerId };

    if (options?.source) where.source = options.source;

    if (options?.uploadIds?.length) {
      where.uploadId = { in: options.uploadIds };
    }

    if (options?.date) {
      const start = new Date(options.date);
      const end = new Date(options.date);
      end.setDate(end.getDate() + 1);
      where.recordedAt = { gte: start, lt: end };
    } else if (options?.month) {
      const [year, month] = options.month.split('-').map(Number);
      const start = new Date(year, month - 1, 1);
      const end = new Date(year, month, 1);
      where.recordedAt = { gte: start, lt: end };
    } else if (options?.from && options?.to) {
      where.recordedAt = { gte: new Date(options.from), lte: new Date(options.to) };
    }

    const metrics = await this.prisma.metric.findMany({
      where: withPossible(where),
      orderBy: { recordedAt: 'desc' },
      take: options?.latest ? 1 : undefined,
    });

    return metrics;
  }

  async getProgressData(playerId: string, metricType: string, source?: string) {
    /* Optional `source` filter — when set, only metrics ingested by that
       parser (e.g. 'HITTRAX' vs 'FULL_SWING') are returned. Lets the
       Hitting tab read HitTrax-only progress for the HitTrax section
       and Full Swing-only progress for the Full Swing section, even
       though both vendors store the same metric_type names.

       Special selector `source=REPORT` returns the trend-chart points
       built from the player's reports: one per session (each day of an
       upload, each manual entry) for Hitting / Pitching, one per report for the rest
       (reports/trend-points) — rows no report holds never reach a trend. */
    if (source === 'REPORT') return (await this.trendPoints(playerId, [metricType]))[metricType] ?? [];
    const sourceFilter = source ? { source } : {};
    return this.prisma.metric.findMany({
      where: withPossible({ playerId, metricType, ...sourceFilter }),
      orderBy: { recordedAt: 'asc' },
      select: { value: true, recordedAt: true },
    });
  }

  /**
   * getProgressData for several metric types in one query. Returns
   * { [metricType]: [{ value, recordedAt }] } in date order; a type with
   * no points is left out.
   */
  async getProgressDataBatch(playerId: string, metricTypes: string[], source?: string) {
    if (source === 'REPORT') return this.trendPoints(playerId, metricTypes);
    const sourceFilter = source ? { source } : {};
    const rows = await this.prisma.metric.findMany({
      where: withPossible({ playerId, metricType: { in: metricTypes }, ...sourceFilter }),
      orderBy: { recordedAt: 'asc' },
      select: { metricType: true, value: true, recordedAt: true },
    });
    const out: Record<string, { value: number; recordedAt: Date }[]> = {};
    for (const r of rows) {
      (out[r.metricType] ||= []).push({ value: r.value, recordedAt: r.recordedAt });
    }
    return out;
  }

  private async trendPoints(playerId: string, metricTypes: string[]) {
    return trendPointsFor(this.prisma, playerId, metricTypes, (await this.academy.get()).timeZone);
  }

  async getAvailableDates(playerId: string, source: string) {
    const metrics = await this.prisma.metric.findMany({
      where: { playerId, source },
      select: { recordedAt: true },
      distinct: ['recordedAt'],
      orderBy: { recordedAt: 'desc' },
    });
    return metrics.map(m => m.recordedAt);
  }

  /**
   * Get session-level batted ball data for spray charts.
   * Returns all individual data points (not aggregated) for the given metric types.
   */
  async getSessionData(
    playerId: string,
    source: string,
    metricTypes: string[],
    options?: { date?: string; from?: string; to?: string; uploadIds?: string[] },
  ) {
    const where: any = { playerId, source, metricType: { in: metricTypes } };
    if (options?.uploadIds?.length) {
      where.uploadId = { in: options.uploadIds };
    }
    if (options?.date) {
      const start = new Date(options.date);
      const end = new Date(options.date);
      end.setDate(end.getDate() + 1);
      where.recordedAt = { gte: start, lt: end };
    } else if (options?.from && options?.to) {
      where.recordedAt = { gte: new Date(options.from), lte: new Date(options.to) };
    }
    return this.prisma.metric.findMany({
      where: withPossible(where),
      // `id` tiebreaker after `recordedAt` so old-style HitTrax data
      // (every aggregate stamped to the same `lastDate`) comes back
      // in insertion order — which mirrors CSV row order — letting
      // the spray-chart frontend pair EV / LA / Distance to spray
      // dots by sorted index when timestamps collide.
      orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
      select: { metricType: true, value: true, unit: true, recordedAt: true, rawData: true },
    });
  }

  /**
   * Get all Trackman pitch-level data for a player.
   * Returns parsed rawData for each pitch for visualization.
   */
  /**
   * One row per uploaded file (the report dropdown's Session tab): when the
   * session happened (first / last data point) and when the file was
   * uploaded. Only files with data on THIS athlete are returned, so another
   * athlete's upload ids reveal nothing.
   */
  async getUploadSessions(playerId: string, uploadIds: string[]) {
    const ids = [...new Set(uploadIds)].slice(0, 200);
    if (!ids.length) return [];
    const grouped = await this.prisma.metric.groupBy({
      by: ['uploadId'],
      where: { playerId, uploadId: { in: ids } },
      _min: { recordedAt: true },
      _max: { recordedAt: true },
    });
    const found = grouped.map((g) => g.uploadId).filter((id): id is string => !!id);
    const uploads = found.length
      ? await this.prisma.csvUpload.findMany({ where: { id: { in: found } }, select: { id: true, createdAt: true, source: true } })
      : [];
    const byId = new Map(uploads.map((u) => [u.id, u]));
    return grouped
      .filter((g) => g.uploadId)
      .map((g) => ({
        uploadId: g.uploadId as string,
        firstAt: g._min.recordedAt,
        lastAt: g._max.recordedAt,
        uploadedAt: byId.get(g.uploadId as string)?.createdAt ?? null,
        source: byId.get(g.uploadId as string)?.source ?? null,
      }));
  }

  async getTrackmanPitches(playerId: string, options?: { from?: string; to?: string; uploadIds?: string[] }) {
    const where: any = { playerId, source: 'TRACKMAN', metricType: 'trackman_pitch' };
    if (options?.uploadIds?.length) {
      where.uploadId = { in: options.uploadIds };
    }
    if (options?.from && options?.to) {
      where.recordedAt = { gte: new Date(options.from), lte: new Date(options.to) };
    }

    const metrics = await this.prisma.metric.findMany({
      where: withPossible(where),
      orderBy: { recordedAt: 'asc' },
      select: { id: true, value: true, recordedAt: true, rawData: true, uploadId: true },
    });

    return metrics.map(m => {
      let pitchData: any = {};
      try {
        pitchData = m.rawData ? JSON.parse(m.rawData) : {};
      } catch { /* ignore parse errors */ }
      /* Spin / break / release readings that can't be real (saved before
         uploads started blanking them) are blanked here too. */
      pitchData = cleanPitchFields(pitchData)?.pitch ?? pitchData;
      return {
        id: m.id,
        velocity: m.value,
        recordedAt: m.recordedAt,
        ...pitchData,
        uploadId: m.uploadId,
      };
    });
  }

  /**
   * Get computed session averages & max values for batted ball metrics.
   * Groups all individual data points and computes aggregate stats.
   */
  async getBattedBallSummary(playerId: string, source?: string, uploadIds?: string[]) {
    const where: any = {
      playerId,
      metricType: { in: [
        // Full Swing metrics
        'max_exit_velo', 'launch_angle', 'bat_speed', 'distance', 'smash_factor', 'squared_up_pct', 'spray_angle',
        // Blast Motion metrics
        'max_bat_speed', 'avg_bat_speed', 'peak_hand_speed', 'attack_angle',
        'time_to_contact', 'vertical_bat_angle', 'on_plane_efficiency',
        'rotational_accel', 'early_connection', 'connection_at_impact',
        'power_output', 'plane_angle',
      ] },
    };
    if (source) where.source = source;
    if (uploadIds?.length) where.uploadId = { in: uploadIds };

    const metrics = await this.prisma.metric.findMany({ where: withPossible(where) });

    // Group by metricType → compute avg, max, count
    const grouped: Record<string, number[]> = {};
    for (const m of metrics) {
      if (!grouped[m.metricType]) grouped[m.metricType] = [];
      grouped[m.metricType].push(m.value);
    }

    const summary: Record<string, { avg: number; max: number; min: number; count: number }> = {};
    for (const [key, values] of Object.entries(grouped)) {
      const sum = values.reduce((a, b) => a + b, 0);
      summary[key] = {
        avg: Math.round((sum / values.length) * 100) / 100,
        max: Math.round(Math.max(...values) * 100) / 100,
        min: Math.round(Math.min(...values) * 100) / 100,
        count: values.length,
      };
    }
    return summary;
  }
}
