import { Body, Controller, Get, HttpCode, HttpException, HttpStatus, Logger, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { PrismaService } from '../../prisma/prisma.service';
import { AdminOnly, Public, Roles } from '../auth/jwt.guard';

@Controller('health')
export class HealthController {
  constructor(private prisma: PrismaService) {}

  /**
   * Liveness + readiness probe. Returns 200 only when the DB responds —
   * that's what ECS / Fargate / k8s need to take an unhealthy task out of
   * rotation. The previous version returned 200 on a degraded DB which
   * silently kept broken containers in the load balancer pool.
   */
  @Public()
  @Get()
  @HttpCode(200)
  async check() {
    try {
      await this.prisma.$queryRawUnsafe('SELECT 1');
      return {
        status: 'ok',
        database: 'connected',
        uptimeSec: Math.round(process.uptime()),
        timestamp: new Date().toISOString(),
      };
    } catch {
      throw new HttpException(
        {
          status: 'degraded',
          database: 'disconnected',
          timestamp: new Date().toISOString(),
        },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  }

  /* ── Content-Security-Policy reports ───────────────────────────────────
     The web app's Content-Security-Policy makes the browser block anything
     it doesn't list and post a report here. Each distinct (directive,
     source) pair is logged once per server start and kept (with a count)
     for Settings -> Integrations, so a legitimate source that needs adding
     shows up without digging through the Render log. */
  private readonly cspList = new Map<string, { directive: string; blocked: string; page: string; count: number; lastAt: string }>();
  private readonly cspLog = new Logger('CSP');
  private readonly cspSeen = new Set<string>();

  @Public()
  @Post('csp-report')
  @HttpCode(204)
  @Throttle({ short: { limit: 30, ttl: 60_000 } })
  cspReport(@Body() body: unknown) {
    const items: any[] = Array.isArray(body) ? body : [body];
    for (const item of items.slice(0, 20)) {
      const r = item?.['csp-report'] ?? item?.body ?? item ?? {};
      const directive = String(r['effective-directive'] ?? r.effectiveDirective ?? r['violated-directive'] ?? '?').slice(0, 60);
      const blocked = String(r['blocked-uri'] ?? r.blockedURL ?? '?').slice(0, 200);
      const page = String(r['document-uri'] ?? r.documentURL ?? '').replace(/[?#].*$/, '').slice(0, 200);
      const key = `${directive} ${blocked}`;
      const seen = this.cspList.get(key);
      if (seen) {
        seen.count++;
        seen.lastAt = new Date().toISOString();
      } else if (this.cspList.size < 200) {
        this.cspList.set(key, { directive, blocked, page, count: 1, lastAt: new Date().toISOString() });
      }
      if (this.cspSeen.has(key) || this.cspSeen.size >= 500) continue;
      this.cspSeen.add(key);
      this.cspLog.warn(`blocked ${directive}: ${blocked} (page ${page})`);
    }
  }

  /** What the browser has blocked since the API last started (admins). */
  @Get('csp-reports')
  @Roles('COACH')
  @AdminOnly()
  cspReports() {
    return [...this.cspList.values()].sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  }
}
