import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AcademyService } from '../academy/academy.service';
import { NotificationsService } from '../notifications/notifications.service';

/* Settings → Notifications → Check-In Alerts, the evening half: at 8 PM in
   the academy's time zone, coaches get one bell entry listing the athletes
   who had training scheduled today but never checked in. (Low ratings are
   sent the moment the athlete checks in -- see TrainingService.)

   Runs inside the API (one instance on Render): a check every 15 minutes,
   and the day it last sent is saved so a restart doesn't send it twice.
   Needs the academy time zone (Settings → Academy); without one it stays
   quiet rather than guess what "today" is. */

const SEND_HOUR = 20;
const LAST_DAY_KEY = 'checkInAlertsLastDay';

/** "YYYY-MM-DD" and the hour (0-23) right now in `timeZone`. */
export function localDayAndHour(timeZone: string, at = new Date()): { day: string; hour: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit',
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return { day: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')) % 24 };
}

@Injectable()
export class CheckInAlertsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(CheckInAlertsService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private prisma: PrismaService,
    private academy: AcademyService,
    private notifications: NotificationsService,
  ) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    const tick = () => void this.tick().catch((e) => this.logger.warn(`Missed check-in alert: ${e?.message || e}`));
    setTimeout(tick, 3 * 60_000).unref?.();
    this.timer = setInterval(tick, 15 * 60_000);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(now = new Date()) {
    const tz = (await this.academy.get()).timeZone;
    if (!tz) return;
    const { day, hour } = localDayAndHour(tz, now);
    if (hour < SEND_HOUR) return;
    const last = await this.prisma.appSetting.findUnique({ where: { key: LAST_DAY_KEY } });
    if (last?.value === day) return;
    /* Mark the day first: a slow query must not let the next tick send it again. */
    await this.prisma.appSetting.upsert({
      where: { key: LAST_DAY_KEY },
      create: { key: LAST_DAY_KEY, value: day },
      update: { value: day },
    });
    await this.sendFor(day);
  }

  /** Who had something scheduled on `day` and didn't check in; one alert to
   *  every coach. Exported for tests. */
  async sendFor(day: string) {
    const scheduled = await this.prisma.scheduledDrill.findMany({
      where: { date: day, player: { is: { user: { is: { status: 'ACTIVE' } } } } },
      select: { playerId: true },
      distinct: ['playerId'],
    });
    const ids = scheduled.map((s) => s.playerId);
    if (!ids.length) return 0;
    const checked = await this.prisma.drillCheckIn.findMany({
      where: { date: day, playerId: { in: ids } },
      select: { playerId: true },
    });
    const done = new Set(checked.map((c) => c.playerId));
    const missing = ids.filter((id) => !done.has(id));
    if (!missing.length) return 0;
    const players = await this.prisma.player.findMany({
      where: { id: { in: missing } },
      select: { firstName: true, lastName: true },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    });
    const names = players.map((p) => `${p.firstName} ${p.lastName}`);
    const n = names.length;
    await this.notifications.notifyAllCoaches({
      type: 'CHECK_IN_ALERT',
      title: `${n} athlete${n === 1 ? '' : 's'} missed check-in today`,
      body: `${names.slice(0, 12).join(', ')}${n > 12 ? ` and ${n - 12} more` : ''}.`,
      linkUrl: '/program',
      entityId: `checkin-missed:${day}`,
    });
    return n;
  }
}
