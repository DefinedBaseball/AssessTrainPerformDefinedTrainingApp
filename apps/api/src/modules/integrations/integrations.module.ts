import { Module } from '@nestjs/common';
import { IntegrationsController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';
import { IntegrationKeyGuard } from './integration-key.guard';
import { MoveProcessor } from './move/move.processor';
import { ReportsModule } from '../reports/reports.module';
import { UploadsModule } from '../uploads/uploads.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { InboxController } from './inbox/inbox.controller';
import { InboxService } from './inbox/inbox.service';

@Module({
  imports: [ReportsModule, UploadsModule, NotificationsModule],
  /* InboxController first: its routes are registered before the partner
     catch-all POST /integrations/:provider/:kind. */
  controllers: [InboxController, IntegrationsController],
  providers: [IntegrationsService, IntegrationKeyGuard, MoveProcessor, InboxService],
})
export class IntegrationsModule {}
