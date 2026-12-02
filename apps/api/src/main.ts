import 'reflect-metadata';

/* Sentry init MUST happen before any other imports (per @sentry/nestjs docs)
 * so the SDK can patch http/express modules at require time. The DSN is
 * env-driven — when SENTRY_DSN is unset (dev, local), `init` is a no-op
 * and emits no traffic. tracesSampleRate is conservative for cost control;
 * bump it via SENTRY_TRACES_SAMPLE_RATE if you need richer perf data. */
import * as Sentry from '@sentry/nestjs';
import { nestIntegration } from '@sentry/nestjs';
if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV || 'development',
    tracesSampleRate: parseFloat(process.env.SENTRY_TRACES_SAMPLE_RATE || '0.1'),
    profilesSampleRate: 0,
    integrations: [nestIntegration()],
  });
}

import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import * as express from 'express';
import * as path from 'path';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { verifyJwt } from './modules/auth/jwt.util';

/**
 * Default origins used in dev when CORS_ORIGINS isn't set. Local web (3000),
 * Expo web (19006), Expo native dev tools (8081) — all loopback. Production
 * MUST set CORS_ORIGINS to its real allowlist (comma-separated).
 */
const DEV_DEFAULT_ORIGINS = [
  'http://localhost:8081',
  'http://localhost:3000',
  'http://localhost:19006',
];

/* ── Request size limits ──────────────────────────────────────────────
 * Bodies are read BEFORE the rate limiter and sign-in check run, so one
 * global 25 MB limit let anyone -- signed in or not -- push a few huge
 * bodies at login/sign-up/inquiry and run the 512 MB server out of memory.
 * Now: 1 MB everywhere by default; a bigger allowance only on the routes
 * that genuinely send big JSON, and only for a request carrying a VALID
 * sign-in token (checked by signature -- no database hit). Anything else
 * falls through to the 1 MB parser below and gets a 413.
 * Videos and CSV/PDF files are multipart uploads with their own per-route
 * limits, so none of this touches them. */
const BIG = express.json({ limit: '25mb' });
const MEDIUM = express.json({ limit: '5mb' });
const PARTNER = express.json({ limit: '3mb' });
/** Saved reports (embedded At-Bat spreadsheets) and Data page sets/studies. */
const BIG_PATHS = ['/api/reports', '/api/analytics/datasets', '/api/studies'];
/** Emailing a report PDF (sent as base64; the service allows ~15 MB of PDF). */
const BIG_PATTERNS = [/^\/api\/players\/[^/?]+\/report-email(?:[/?]|$)/];
/** Images sent as data (logos, photos, post/education images), schedule
 *  batches, live sessions and video drawings. */
const MEDIUM_PATHS = [
  '/api/academy', '/api/auth/photo', '/api/players', '/api/player-photos', '/api/user-photos',
  '/api/posts', '/api/education', '/api/colleges', '/api/club-teams', '/api/training',
  '/api/live-sessions', '/api/videos', '/api/games',
];
const underAny = (url: string, prefixes: string[]) =>
  prefixes.some((p) => url === p || url.startsWith(p + '/') || url.startsWith(p + '?'));

function bodyLimits(): express.RequestHandler {
  return (req, res, next) => {
    const url = req.originalUrl || req.url;
    /* Partner deliveries (MOVE etc.) sign in with an API key, checked later by
       IntegrationKeyGuard; the service itself caps a delivery at ~2 MB. */
    if (url.startsWith('/api/integrations/') && (req.headers.authorization || req.headers['x-api-key']))
      return PARTNER(req, res, next);
    const tier = underAny(url, BIG_PATHS) || BIG_PATTERNS.some((re) => re.test(url)) ? BIG
      : underAny(url, MEDIUM_PATHS) ? MEDIUM
      : null;
    if (!tier) return next();
    const auth = String(req.headers.authorization || '');
    const signedIn = auth.toLowerCase().startsWith('bearer ') && !!verifyJwt(auth.slice(7).trim());
    return signedIn ? tier(req, res, next) : next();
  };
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    // Disable the built-in body parser so we can raise the JSON/urlencoded
    // limit below. The default ~100 KB cap was too small for reports whose
    // `content` embeds a parsed At-Bat XLSX (the at-bats + every pitch can
    // run to hundreds of KB). An oversized body made Express throw a raw
    // PayloadTooLargeError that NestJS surfaced to the client as a generic
    // 500 "Internal server error" on save. Multipart video/CSV uploads go
    // through multer (FileInterceptor) and are bounded separately per-route,
    // so they're unaffected by these JSON limits.
    bodyParser: false,
  });
  /* Resend's inbox webhook is verified against the RAW body (re-serialised
     JSON wouldn't match the signature), so keep the bytes. Small: it only
     carries the email's metadata, never the attachments. */
  app.use('/api/integrations/inbox/webhook', express.json({
    limit: '256kb',
    verify: (req: any, _res, buf) => { req.rawBody = buf; },
  }));
  app.use(bodyLimits());
  app.use(express.json({ type: ['application/csp-report', 'application/reports+json'], limit: '64kb' }));
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ limit: '1mb', extended: true }));
  /* An oversized body used to surface as a generic 500. Say what happened. */
  app.use((err: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err?.type === 'entity.too.large') {
      res.status(413).json({ statusCode: 413, message: 'That’s too large to save in one go. Try a smaller file or fewer items.' });
      return;
    }
    next(err);
  });

  /* Sentry's @sentry/nestjs auto-instruments Express + the Node http
   * module via nestIntegration (registered in Sentry.init above), so
   * unhandled exceptions and slow requests are captured automatically.
   * No additional Nest-specific wiring is required for v10 of the SDK. */

  // ── Security headers ────────────────────────────────────────────────
  // helmet sets a sane default set: HSTS, no-sniff, X-Frame-Options, etc.
  // contentSecurityPolicy is left disabled because the API serves no HTML
  // and Swagger UI inlines styles/scripts that would trip a strict CSP.
  app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));

  // ── CORS — env-driven allowlist ─────────────────────────────────────
  // Production reads CORS_ORIGINS as a comma-separated list of exact
  // origins. If a request's Origin header isn't on the list, the browser
  // blocks the response. No wildcard — tokens go in Authorization headers
  // and we explicitly opt into credentials below.
  const envOrigins = (process.env.CORS_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const corsOrigins = envOrigins.length > 0 ? envOrigins : DEV_DEFAULT_ORIGINS;
  app.enableCors({
    origin: corsOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  });

  // ── Global validation ───────────────────────────────────────────────
  // class-validator was already a dependency but no global pipe was
  // registered. Existing DTOs are plain TypeScript classes with no
  // decorators yet (e.g. `class LoginDto { email!: string }`), so we can
  // ONLY enable `transform` here — turning on `whitelist` /
  // `forbidNonWhitelisted` would reject every legitimate request because
  // class-validator sees zero whitelisted properties. Once DTOs are
  // migrated to use @IsString / @IsEmail / etc. those flags can be
  // flipped on per-DTO via individual ValidationPipe instances.
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
    }),
  );

  // ── Global prefix ───────────────────────────────────────────────────
  app.setGlobalPrefix('api');

  // ── Static uploads (dev only) ───────────────────────────────────────
  // In production the storage abstraction (StorageService) writes to S3
  // and the URLs point at CloudFront. These routes only exist for local
  // file storage — they no-op when STORAGE_DRIVER=s3 because uploads
  // never land on disk in that mode.
  const storageDriver = (process.env.STORAGE_DRIVER || 'local').toLowerCase();
  // Fail-fast: in production the local-disk driver serves videos via the
  // UNAUTHENTICATED express.static routes below — minors' footage would be
  // readable by anyone with the URL. Refuse to boot rather than silently
  // expose it; production MUST set STORAGE_DRIVER to a real object store.
  if (process.env.NODE_ENV === 'production' && storageDriver === 'local') {
    throw new Error(
      'STORAGE_DRIVER is "local" in production — videos would be served off local disk WITHOUT authentication. ' +
        'Set STORAGE_DRIVER=bunny (or s3) in the environment.',
    );
  }
  if (storageDriver === 'local') {
    app.use('/api/videos/file', express.static(path.join(process.cwd(), 'uploads', 'videos')));
    app.use('/api/training/drills/video', express.static(path.join(process.cwd(), 'uploads', 'drills')));
  }

  // ── Swagger API docs (non-production only) ──────────────────────────
  // The interactive docs at /api/docs enumerate every endpoint + DTO. Handy
  // in dev, but in production they'd hand an attacker a full map of the API,
  // so they're only mounted when NODE_ENV !== 'production'.
  if (process.env.NODE_ENV !== 'production') {
    const config = new DocumentBuilder()
      .setTitle('Player Development API')
      .setDescription('Baseball player development platform API')
      .setVersion('1.0')
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api/docs', app, document);
  }

  const port = process.env.PORT || 3001;
  await app.listen(port);
  console.log(`API running on http://localhost:${port}`);
  if (process.env.NODE_ENV !== 'production') {
    console.log(`Swagger docs at http://localhost:${port}/api/docs`);
  }
  console.log(`CORS origins: ${corsOrigins.join(', ')}`);
}

bootstrap();
