import { Module } from '@nestjs/common';
import { IntegrationsController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';
import { IntegrationKeyGuard } from './integration-key.guard';
import { MoveProcessor } from './move/move.processor';
import { ReportsModule } from '../reports/reports.module';
import { UploadsModule } from '../uploads/uploads.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { VideosModule } from '../videos/videos.module';
import { InboxController } from './inbox/inbox.controller';
import { InboxService } from './inbox/inbox.service';
import { TrackmanVideoController } from './trackman-video/trackman-video.controller';
import { TrackmanVideoService } from './trackman-video/trackman-video.service';

@Module({
  imports: [ReportsModule, UploadsModule, NotificationsModule, VideosModule],
  /* InboxController + TrackmanVideoController first: their routes are
     registered before the partner catch-all POST /integrations/:provider/:kind. */
  controllers: [InboxController, TrackmanVideoController, IntegrationsController],
  providers: [IntegrationsService, IntegrationKeyGuard, MoveProcessor, InboxService, TrackmanVideoService],
})
export class IntegrationsModule {}
