import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { MailService } from '../mail/mail.service';

/**
 * Notification subjects that are also EMAILED, per recipient role. Must match
 * the web Settings → Notifications matrix (EMAIL_SUBJECTS there). Athletes
 * get Coach Review emails; coaches get alerts for things that need them.
 */
const EMAIL_SUBJECTS: Record<string, ReadonlySet<string>> = {
  PLAYER: new Set(['COACH_REVIEW']),
  COACH: new Set([
    'ACCOUNT_REQUEST', 'PARENT_LINK_REQUEST', 'ACCOUNT_DELETION', 'INQUIRY', 'MESSAGE', 'VIDEO', 'PROFILE_UPDATE',
    'DATA_IMPORT', 'CHECK_IN_ALERT', 'JOURNAL_ENTRY',
  ]),
};

/* Coach alerts that can come often -- their email starts OFF until the coach
   turns it on in Settings. Everything else defaults ON. */
const EMAIL_DEFAULT_OFF: ReadonlySet<string> = new Set(['MESSAGE', 'VIDEO', 'PROFILE_UPDATE', 'CHECK_IN_ALERT', 'JOURNAL_ENTRY']);

export type NotificationType =
  | 'ACCOUNT_REQUEST'
  | 'ANNOUNCEMENT'
  | 'COMMITMENT'
  | 'COACH_REVIEW'
  | 'REPORT'
  | 'VIDEO'
  | 'SCHEDULE'
  | 'INQUIRY'
  | 'MESSAGE'
  | 'PROFILE_UPDATE'
  | 'ACCOUNT_DELETION'
  | 'PARENT_LINK_REQUEST'
  /** An invited athlete finished signing up (told to the coach who invited them). */
  | 'INVITE_ACCEPTED'
  /** A VALD pull / MOVE session / emailed TrackMan report failed or couldn't be matched to an athlete. */
  | 'DATA_IMPORT'
  /** Low check-in ratings, and the evening list of athletes who missed check-in. */
  | 'CHECK_IN_ALERT'
  /** An athlete wrote a journal entry. */
  | 'JOURNAL_ENTRY';

export interface NotificationPayload {
  type: NotificationType;
  title: string;
  body?: string | null;
  linkUrl?: string | null;
  actorId?: string | null;
  entityId?: string | null;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private prisma: PrismaService,
    private mail: MailService,
  ) {}

  /**
   * Does this user want IN-APP notifications for `subject` (= payload type)?
   * Reads their saved channel matrix; a missing subject/channel defaults to
   * ON, so existing users keep getting in-app notifications until they opt
   * out in Settings. (Email/Phone channels are stored but not delivered yet.)
   */
  private appEnabled(prefsJson: string | null | undefined, subject: string): boolean {
    // Account requests are MANDATORY in-app — a coach can't mute them, so a
    // pending player is never silently stuck waiting for approval. The
    // Settings matrix shows this channel as a locked, always-on toggle.
    if (subject === 'ACCOUNT_REQUEST' || subject === 'PARENT_LINK_REQUEST') return true;
    if (!prefsJson) return true;
    try {
      const prefs = JSON.parse(prefsJson);
      return prefs?.[subject]?.app !== false;
    } catch {
      return true;
    }
  }

  /**
   * Does this user want EMAIL for `subject`? A saved toggle wins; otherwise
   * the default (ON, except the frequent coach alerts in EMAIL_DEFAULT_OFF),
   * matching the Settings matrix. Independent of the app channel — turning
   * the bell off must not silence the email and vice versa.
   */
  private emailEnabled(prefsJson: string | null | undefined, subject: string): boolean {
    const fallback = !EMAIL_DEFAULT_OFF.has(subject);
    if (!prefsJson) return fallback;
    try {
      const saved = JSON.parse(prefsJson)?.[subject]?.email;
      return typeof saved === 'boolean' ? saved : fallback;
    } catch {
      return fallback;
    }
  }

  /** Email this person about the notification if their role gets it by
   *  email and they haven't turned it off. Fire-and-forget. */
  private maybeEmail(
    u: { role: string; status: string; email: string; name: string | null; notificationPrefs: string | null; player?: { firstName: string } | null },
    payload: NotificationPayload,
  ) {
    if (u.status !== 'ACTIVE' || !u.email) return;
    if (!EMAIL_SUBJECTS[u.role]?.has(payload.type)) return;
    /* Athletes have no notification settings: their saved prefs are ignored. */
    const prefs = u.role === 'PLAYER' ? null : u.notificationPrefs;
    if (!this.emailEnabled(prefs, payload.type)) return;
    this.sendNotificationEmail(payload, u.email, u.name || u.player?.firstName || null);
  }

  /**
   * Create a single notification. Never throws — a notification failure must
   * not break the action that triggered it (post save, report upload, …).
   * Respects the recipient's APP channel preference for this subject.
   */
  async create(recipientId: string, payload: NotificationPayload) {
    try {
      const found = await this.prisma.user.findUnique({
        where: { id: recipientId },
        select: {
          role: true,
          status: true,
          notificationPrefs: true,
          email: true,
          name: true,
          player: { select: { firstName: true } },
        },
      });
      /* Athletes have no notification settings (the Settings tab was
         removed): everything sent to them is delivered, in-app and by
         email where wired. Any preferences saved before are ignored. */
      const u = found ? { ...found, notificationPrefs: found.role === 'PLAYER' ? null : found.notificationPrefs } : found;

      // Email + app channels are independent — a player can want the email but
      // not the bell, or vice versa. Fire the email (best-effort) before the
      // app-channel early-return so muting the bell doesn't mute the email.
      if (found) this.maybeEmail(found, payload);

      if (!this.appEnabled(u?.notificationPrefs, payload.type)) return null;
      const created = await this.prisma.notification.create({
        data: {
          recipientId,
          type: payload.type,
          title: payload.title,
          body: payload.body ?? null,
          linkUrl: payload.linkUrl ?? null,
          actorId: payload.actorId ?? null,
          entityId: payload.entityId ?? null,
        },
      });
      if (found?.role === 'PLAYER') await this.mirrorToParents([recipientId], payload);
      return created;
    } catch (err) {
      this.logger.error(`Failed to create notification for ${recipientId}`, err as Error);
      return null;
    }
  }

  /**
   * Fire the email for a notification whose subject is email-delivered.
   * Fire-and-forget: MailService.send never throws and no-ops when Resend is
   * unconfigured, so this can't affect the in-app notification path.
   */
  private sendNotificationEmail(payload: NotificationPayload, to: string, name: string | null): void {
    const link = `${this.mail.webAppUrl}${payload.linkUrl || '/'}`;
    if (payload.type === 'COACH_REVIEW') {
      void this.mail.sendTemplate('COACH_REVIEW', to, { name, url: link });
      return;
    }
    /* Coach alerts reuse the bell's own wording inside the branded layout. */
    void this.mail.sendTemplate('COACH_ALERT', to, { name, url: link }, {
      subject: payload.title,
      heading: payload.title,
      body: payload.body ? `Hi {name},\n\n${payload.body}` : 'Hi {name},',
    });
  }

  /**
   * Fan a single payload out to many recipients, skipping anyone who turned
   * the APP channel off for this subject. Never throws.
   */
  async notifyMany(recipientIds: string[], payload: NotificationPayload) {
    const ids = [...new Set(recipientIds.filter(Boolean))];
    if (ids.length === 0) return;
    try {
      const users = await this.prisma.user.findMany({
        where: { id: { in: ids } },
        select: {
          id: true, role: true, status: true, notificationPrefs: true, email: true, name: true,
          player: { select: { firstName: true } },
        },
      });
      /* Email is its own channel: sent even to someone who muted the bell. */
      for (const u of users) this.maybeEmail(u, payload);
      const allowed = users
        /* Athletes always receive (see create()). */
        .filter((u) => u.role === 'PLAYER' || this.appEnabled(u.notificationPrefs, payload.type))
        .map((u) => u.id);
      if (allowed.length === 0) return;
      await this.prisma.notification.createMany({
        data: allowed.map((recipientId) => ({
          recipientId,
          type: payload.type,
          title: payload.title,
          body: payload.body ?? null,
          linkUrl: payload.linkUrl ?? null,
          actorId: payload.actorId ?? null,
          entityId: payload.entityId ?? null,
        })),
      });
      const athleteIds = users.filter((u) => u.role === 'PLAYER').map((u) => u.id);
      if (athleteIds.length) await this.mirrorToParents(athleteIds, payload);
    } catch (err) {
      this.logger.error('Failed to fan out notifications', err as Error);
    }
  }

  /**
   * Parents get a copy of every notification their linked athletes get
   * (in-app only -- parents have no email subjects). One copy per parent per
   * batch: with one athlete involved it's prefixed with their first name and
   * opens that athlete's profile (schedule items open Schedule); a broadcast
   * that reaches several of a parent's athletes arrives once, unprefixed.
   * Never throws.
   */
  private async mirrorToParents(athleteUserIds: string[], payload: NotificationPayload) {
    try {
      const kids = await this.prisma.player.findMany({
        where: { userId: { in: athleteUserIds } },
        select: {
          id: true,
          firstName: true,
          parentLinks: { select: { parent: { select: { userId: true, user: { select: { status: true } } } } } },
        },
      });
      const byParent = new Map<string, { id: string; firstName: string }[]>();
      for (const k of kids) {
        for (const l of k.parentLinks) {
          if (l.parent.user.status !== 'ACTIVE') continue;
          const list = byParent.get(l.parent.userId) ?? [];
          list.push({ id: k.id, firstName: k.firstName });
          byParent.set(l.parent.userId, list);
        }
      }
      if (byParent.size === 0) return;
      const isSchedule = payload.type === 'SCHEDULE' || (payload.linkUrl || '').startsWith('/training');
      await this.prisma.notification.createMany({
        data: [...byParent.entries()].map(([recipientId, list]) => {
          const one = list.length === 1 ? list[0] : null;
          const linkUrl = payload.type === 'ANNOUNCEMENT'
            ? null
            : isSchedule ? '/training' : one ? `/athletes/${one.id}` : '/parent';
          return {
            recipientId,
            type: payload.type,
            title: one ? `${one.firstName}: ${payload.title}` : payload.title,
            body: payload.body ?? null,
            linkUrl,
            actorId: payload.actorId ?? null,
            entityId: payload.entityId ?? null,
          };
        }),
      });
    } catch (err) {
      this.logger.error('Failed to copy notifications to parents', err as Error);
    }
  }

  /** Notify every active coach (optionally excluding the actor). */
  async notifyAllCoaches(payload: NotificationPayload, exceptId?: string) {
    const coaches = await this.prisma.user.findMany({
      where: { role: 'COACH', status: 'ACTIVE' },
      select: { id: true },
    });
    await this.notifyMany(
      coaches.map((c) => c.id).filter((id) => id !== exceptId),
      payload,
    );
  }

  /**
   * notifyAllCoaches, but skip any coach who still has an UNREAD
   * notification of the same type about the same entity from within
   * `windowMs` -- e.g. an athlete uploading five clips to one report is one
   * bell entry, not five. Needs payload.entityId. Never throws.
   */
  async notifyAllCoachesOnce(payload: NotificationPayload, windowMs: number, exceptId?: string) {
    try {
      const coaches = await this.prisma.user.findMany({
        where: { role: 'COACH', status: 'ACTIVE' },
        select: { id: true },
      });
      let ids = coaches.map((c) => c.id).filter((id) => id !== exceptId);
      if (payload.entityId && ids.length) {
        const recent = await this.prisma.notification.findMany({
          where: {
            recipientId: { in: ids },
            type: payload.type,
            entityId: payload.entityId,
            readAt: null,
            createdAt: { gte: new Date(Date.now() - windowMs) },
          },
          select: { recipientId: true },
        });
        const already = new Set(recent.map((n) => n.recipientId));
        ids = ids.filter((id) => !already.has(id));
      }
      await this.notifyMany(ids, payload);
    } catch (err) {
      this.logger.error('Failed to notify coaches', err as Error);
    }
  }

  /**
   * create(), but skipped when this recipient still has an UNREAD
   * notification of the same type about the same entity from within
   * `windowMs` -- a back-and-forth message thread is one bell entry.
   */
  async createOnce(recipientId: string, payload: NotificationPayload, windowMs: number) {
    try {
      if (payload.entityId) {
        const recent = await this.prisma.notification.findFirst({
          where: {
            recipientId,
            type: payload.type,
            entityId: payload.entityId,
            readAt: null,
            createdAt: { gte: new Date(Date.now() - windowMs) },
          },
          select: { id: true },
        });
        if (recent) return null;
      }
      return this.create(recipientId, payload);
    } catch (err) {
      this.logger.error(`Failed to create notification for ${recipientId}`, err as Error);
      return null;
    }
  }

  /** Notify only ADMIN-level coaches (e.g. account-approval requests, which
   *  only admins can action). Legacy coaches with a null level count as ADMIN. */
  async notifyAdmins(payload: NotificationPayload, exceptId?: string) {
    const admins = await this.prisma.user.findMany({
      where: {
        role: 'COACH',
        status: 'ACTIVE',
        OR: [{ coachLevel: 'ADMIN' }, { coachLevel: null }],
      },
      select: { id: true },
    });
    await this.notifyMany(
      admins.map((c) => c.id).filter((id) => id !== exceptId),
      payload,
    );
  }

  /** Notify every active player (optionally excluding the actor). */
  async notifyActivePlayers(payload: NotificationPayload, exceptId?: string) {
    const players = await this.prisma.user.findMany({
      where: { role: 'PLAYER', status: 'ACTIVE' },
      select: { id: true },
    });
    await this.notifyMany(
      players.map((p) => p.id).filter((id) => id !== exceptId),
      payload,
    );
  }

  /** The current user's recent notifications, newest first. */
  list(meId: string, limit = 50) {
    return this.prisma.notification.findMany({
      where: { recipientId: meId },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
  }

  async unreadCount(meId: string): Promise<{ count: number }> {
    const count = await this.prisma.notification.count({
      where: { recipientId: meId, readAt: null },
    });
    return { count };
  }

  /** Mark one notification read (scoped to the owner). Account requests are
   *  exempt — they stay unread until the player is accepted/declined. */
  async markRead(meId: string, id: string) {
    await this.prisma.notification.updateMany({
      where: { id, recipientId: meId, readAt: null, NOT: { type: { in: ['ACCOUNT_REQUEST', 'PARENT_LINK_REQUEST'] } } },
      data: { readAt: new Date() },
    });
    return { ok: true };
  }

  async markAllRead(meId: string) {
    await this.prisma.notification.updateMany({
      where: { recipientId: meId, readAt: null, NOT: { type: { in: ['ACCOUNT_REQUEST', 'PARENT_LINK_REQUEST'] } } },
      data: { readAt: new Date() },
    });
    return { ok: true };
  }

  /** Remove a parent-link request from EVERY admin's bell once it has been
   *  allowed or denied (it stays there until then, like account requests). */
  async clearParentLinkRequest(requestId: string) {
    try {
      await this.prisma.notification.deleteMany({
        where: { type: 'PARENT_LINK_REQUEST', entityId: requestId },
      });
    } catch (err) {
      this.logger.error('Failed to clear parent-link-request notifications', err as Error);
    }
  }

  /** Remove the account-request notification from EVERY coach's bell once the
   *  pending player has been accepted or declined (it lives there until then). */
  async clearAccountRequest(pendingUserId: string) {
    try {
      await this.prisma.notification.deleteMany({
        where: { type: 'ACCOUNT_REQUEST', entityId: pendingUserId },
      });
    } catch (err) {
      this.logger.error('Failed to clear account-request notifications', err as Error);
    }
  }
}
