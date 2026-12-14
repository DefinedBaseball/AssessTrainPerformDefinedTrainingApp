import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import { ClientIpThrottlerGuard } from './common/client-ip-throttler.guard';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './modules/auth/auth.module';
import { PlayersModule } from './modules/players/players.module';
import { ParentsModule } from './modules/parents/parents.module';
import { MetricsModule } from './modules/metrics/metrics.module';
import { VideosModule } from './modules/videos/videos.module';
import { ReportsModule } from './modules/reports/reports.module';
import { TrainingModule } from './modules/training/training.module';
import { LiveSessionsModule } from './modules/live-sessions/live-sessions.module';
import { LeaderboardsModule } from './modules/leaderboards/leaderboards.module';
import { GamesModule } from './modules/games/games.module';
import { UploadsModule } from './modules/uploads/uploads.module';
import { HealthModule } from './modules/health/health.module';
import { EducationModule } from './modules/education/education.module';
import { PostsModule } from './modules/posts/posts.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { ClubTeamsModule } from './modules/club-teams/club-teams.module';
import { HighSchoolsModule } from './modules/high-schools/high-schools.module';
import { CollegesModule } from './modules/colleges/colleges.module';
import { MessagesModule } from './modules/messages/messages.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { MailModule } from './modules/mail/mail.module';
import { InquiriesModule } from './modules/inquiries/inquiries.module';
import { VendorContactsModule } from './modules/vendor-contacts/vendor-contacts.module';
import { FacilityProgramsModule } from './modules/facility-programs/facility-programs.module';
import { DrillOptionsModule } from './modules/drill-options/drill-options.module';
import { AcademyModule } from './modules/academy/academy.module';
import { CoachTasksModule } from './modules/coach-tasks/coach-tasks.module';
import { JournalModule } from './modules/journal/journal.module';
import { ExportModule } from './modules/export/export.module';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { HitTraxModule } from './modules/hittrax/hittrax.module';
import { LiftingModule } from './modules/lifting/lifting.module';
import { StudiesModule } from './modules/studies/studies.module';
import { PlayerDataModule } from './modules/player-data/player-data.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    /* Two throttler buckets, sized for the app's real fan-out:
     *   - "short" : 120 req / 10 s   — a single profile page load fans
     *                                  out to ~30 parallel requests
     *                                  (top metrics + videos + reports
     *                                  + 27 progress series). Coaches
     *                                  routinely click between athletes
     *                                  inside the 10-second window, so
     *                                  the cap needs headroom for at
     *                                  least 3-4 page loads back-to-
     *                                  back. The previous 20-req cap
     *                                  silently 429'd the second half
     *                                  of every profile load.
     *   - "long"  : 600 req / 60 s   — sustained-abuse ceiling.
     *
     * /auth/login + /auth/register override `short` locally with a
     * strict 5/min cap via @Throttle on the controller, so brute-force
     * protection stays tight where it matters. */
    ThrottlerModule.forRoot([
      { name: 'short', ttl: 10_000, limit: 120 },
      { name: 'long', ttl: 60_000, limit: 600 },
    ]),
    PrismaModule,
    AcademyModule,
    MailModule,
    HealthModule,
    AuthModule,
    PlayersModule,
    ParentsModule,
    MetricsModule,
    VideosModule,
    ReportsModule,
    TrainingModule,
    LiveSessionsModule,
    LeaderboardsModule,
    GamesModule,
    UploadsModule,
    EducationModule,
    PostsModule,
    AnalyticsModule,
    ClubTeamsModule,
    HighSchoolsModule,
    CollegesModule,
    MessagesModule,
    NotificationsModule,
    InquiriesModule,
    VendorContactsModule,
    FacilityProgramsModule,
    DrillOptionsModule,
    CoachTasksModule,
    JournalModule,
    ExportModule,
    IntegrationsModule,
    HitTraxModule,
    LiftingModule,
    StudiesModule,
    PlayerDataModule,
  ],
  providers: [
    /* Keyed on the real visitor -- see ClientIpThrottlerGuard. */
    { provide: APP_GUARD, useClass: ClientIpThrottlerGuard },
  ],
})
export class AppModule {}
