import { Body, Controller, Get, HttpCode, HttpException, HttpStatus, Logger, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { PrismaService } from '../../prisma/prisma.service';
import { Public } from '../auth/jwt.guard';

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

  /* ── Content-Security-Policy reports (report-only mode) ───────────────
     The web app sends a Content-Security-Policy-Report-Only header: the
     browser blocks nothing, but posts here whenever a page loads or sends
     something the policy doesn't list. Each distinct (directive, source)
     pair is logged once per server start, so the Render log shows what the
     policy still needs before it is switched to enforcing. */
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
      if (this.cspSeen.has(key) || this.cspSeen.size >= 500) continue;
      this.cspSeen.add(key);
      this.cspLog.warn(`would block ${directive}: ${blocked} (page ${page})`);
    }
  }
}
