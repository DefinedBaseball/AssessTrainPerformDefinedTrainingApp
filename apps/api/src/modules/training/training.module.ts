import { Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { TrainingService } from './training.service';
import { CheckInAlertsService } from './check-in-alerts.service';
import { TrainingController } from './training.controller';
import { VideosModule } from '../videos/videos.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { FacilityProgramsModule } from '../facility-programs/facility-programs.module';

@Module({
  imports: [
    NotificationsModule,
    FacilityProgramsModule,
    MulterModule.register({ limits: { fileSize: 500 * 1024 * 1024 } }), // 500 MB
    /* Pull in S3Service so drill demo uploads can write to the same
     * bucket as athlete videos when STORAGE_DRIVER=s3. Falls back to
     * local disk in dev. */
    VideosModule,
  ],
  controllers: [TrainingController],
  /* CheckInAlertsService: the 8 PM "missed check-in" alert to coaches. */
  providers: [TrainingService, CheckInAlertsService],
  exports: [TrainingService],
})
export class TrainingModule {}
