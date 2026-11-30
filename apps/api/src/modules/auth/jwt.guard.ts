import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { verifyJwt, JwtPayload, CoachLevel } from './jwt.util';
import { PrismaService } from '../../prisma/prisma.service';

export const IS_PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

export const ROLES_KEY = 'roles';
export const Roles = (...roles: ('COACH' | 'PLAYER' | 'PARENT')[]) => SetMetadata(ROLES_KEY, roles);

/** Marks an endpoint as requiring an ADMIN-level coach (e.g. coach-account
 *  management, account approvals). */
export const ADMIN_ONLY_KEY = 'adminOnly';
export const AdminOnly = () => SetMetadata(ADMIN_ONLY_KEY, true);

/** Marks a mutating endpoint that VIEWER-level coaches may still call —
 *  i.e. self-service writes (own profile/password/notification prefs/read
 *  state). Without this, the guard blocks all non-GET requests for viewers. */
export const VIEWER_ALLOWED_KEY = 'viewerAllowed';
export const ViewerAllowed = () => SetMetadata(VIEWER_ALLOWED_KEY, true);

/** Marks an endpoint a PARENT login may call. Parents are DEFAULT-DENY: every
 *  route without this is refused for them, so no existing coach/athlete route
 *  can ever treat a parent as either. (403, not 401 -- a 401 makes the web app
 *  sign the parent out.) */
export const PARENT_ALLOWED_KEY = 'parentAllowed';
export const ParentAllowed = () => SetMetadata(PARENT_ALLOWED_KEY, true);

export interface AuthenticatedRequest extends Request {
  user?: JwtPayload;
}

/** Effective access level for a token. Players → null. Coaches → their level,
 *  defaulting to ADMIN for legacy tokens minted before RBAC existed. */
export function coachLevelOf(payload: JwtPayload | undefined): CoachLevel | null {
  if (!payload || payload.role !== 'COACH') return null;
  return (payload.coachLevel as CoachLevel) || 'ADMIN';
}

/**
 * Ownership guard for "/:playerId/..." style routes. Coaches see everything;
 * players may only access data tied to their own linked playerId. Throws
 * ForbiddenException if a player tries to peek at another athlete.
 *
 * Centralised here so every controller routes through the same check —
 * adding a new player-scoped read endpoint is a one-liner instead of a
 * handwritten conditional that's easy to forget.
 */
export function assertPlayerOwnership(
  req: AuthenticatedRequest,
  requestedPlayerId: string,
) {
  const user = req.user;
  if (!user) throw new UnauthorizedException();
  if (user.role === 'COACH') return;
  if (user.role === 'PLAYER' && user.playerId && user.playerId === requestedPlayerId) return;
  // A parent reads the athletes linked to them (the guard loaded the list;
  // only routes marked @ParentAllowed -- all reads -- ever get this far).
  if (user.role === 'PARENT' && user.parentPlayerIds?.includes(requestedPlayerId)) return;
  if (user.role === 'PARENT') throw new ForbiddenException('You can only see athletes linked to your account.');
  throw new ForbiddenException('You can only access your own data.');
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    private prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const authHeader = req.headers['authorization'];
    if (!authHeader || typeof authHeader !== 'string') {
      throw new UnauthorizedException('Missing Authorization header');
    }
    const [scheme, token] = authHeader.split(' ');
    if (scheme !== 'Bearer' || !token) {
      throw new UnauthorizedException('Invalid Authorization header');
    }

    const payload = verifyJwt(token);
    if (!payload) {
      throw new UnauthorizedException('Invalid or expired token');
    }

    // ── Live account re-check (revocation) ─────────────────────────────
    // The token snapshots role/level/existence at login and its signature
    // stays valid for 7 days. Re-read the account on every request so a
    // demotion, a declined/pending status, or an account deletion takes
    // effect immediately instead of lingering until the token expires.
    // One indexed lookup per authenticated request (public routes returned
    // above, so they never pay for it).
    const dbUser = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: { role: true, coachLevel: true, status: true, sessionsValidAfter: true },
    });
    if (!dbUser) {
      // Account was deleted (declined registrations delete the row entirely).
      throw new UnauthorizedException('Account no longer exists');
    }
    if (dbUser.status !== 'ACTIVE') {
      // LOCKED is a coach pausing an existing athlete; PENDING (awaiting
      // approval) and DECLINED never had access. Separate messages so a
      // locked athlete is not told their account is awaiting approval.
      throw new UnauthorizedException(
        dbUser.status === 'LOCKED'
          ? (dbUser.role === 'COACH'
            ? 'Your account is paused. Contact your admin.'
            : 'Your account is paused. Contact your coach.')
          : 'Account is not active',
      );
    }
    // "Sign out of all devices": a token issued before the cut-off is dead.
    // (iat is whole seconds, so compare at second resolution.)
    if (
      dbUser.sessionsValidAfter
      && typeof payload.iat === 'number'
      && payload.iat < Math.floor(dbUser.sessionsValidAfter.getTime() / 1000)
    ) {
      throw new UnauthorizedException('You were signed out. Please sign in again.');
    }
    // Overwrite the stale token snapshot with the live role/level so every
    // check below (role gate, admin-only, viewer read-only) uses current
    // data — a coach just demoted to VIEWER is restricted on this request.
    payload.role = dbUser.role as JwtPayload['role'];
    payload.coachLevel = dbUser.coachLevel as CoachLevel | null;

    // Parent logins only reach routes explicitly opened to them -- checked
    // BEFORE the role gate so a parent gets the parent-specific message.
    if (payload.role === 'PARENT') {
      const parentAllowed = this.reflector.getAllAndOverride<boolean>(PARENT_ALLOWED_KEY, [
        context.getHandler(),
        context.getClass(),
      ]);
      if (!parentAllowed) throw new ForbiddenException('Parent accounts can’t use this.');
      // Which athletes this parent may read -- live, so an unlink applies on
      // the very next request.
      const parent = await this.prisma.parent.findUnique({
        where: { userId: payload.sub },
        select: { links: { select: { playerId: true } } },
      });
      payload.parentPlayerIds = (parent?.links ?? []).map((l) => l.playerId);
    }

    // Role check
    const requiredRoles = this.reflector.getAllAndOverride<('COACH' | 'PLAYER' | 'PARENT')[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    /* Signed in, but the wrong kind of account: 403 "Access blocked", not
       401 -- 401 means "signed out" and is reserved for a missing, expired
       or revoked sign-in. */
    if (requiredRoles && requiredRoles.length > 0 && !requiredRoles.includes(payload.role)) {
      throw new ForbiddenException(
        requiredRoles.length === 1 && requiredRoles[0] === 'COACH'
          ? 'Access blocked — coaches only.'
          : 'Access blocked — your account can’t use this.',
      );
    }

    // ── Coach access-level (RBAC) enforcement ──────────────────────────
    const level = coachLevelOf(payload);

    // Admin-only endpoints: coach-account management + account approvals.
    const adminOnly = this.reflector.getAllAndOverride<boolean>(ADMIN_ONLY_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (adminOnly && level !== 'ADMIN') {
      throw new ForbiddenException('Admin access required.');
    }

    // Viewer accounts are read-only: block any mutating method unless the
    // endpoint is explicitly self-service (own profile/password/prefs/bell).
    if (level === 'VIEWER') {
      const method = req.method.toUpperCase();
      const isMutating = method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
      const viewerAllowed = this.reflector.getAllAndOverride<boolean>(VIEWER_ALLOWED_KEY, [
        context.getHandler(),
        context.getClass(),
      ]);
      if (isMutating && !viewerAllowed) {
        throw new ForbiddenException('Viewer accounts have read-only access.');
      }
    }

    req.user = payload;
    return true;
  }
}
