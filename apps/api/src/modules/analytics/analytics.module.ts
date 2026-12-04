import { Module } from '@nestjs/common';
import { LiftingModule } from '../lifting/lifting.module';
import { VideosModule } from '../videos/videos.module';
import { AnalyticsController } from './analytics.controller';
import { AnalyticsService } from './analytics.service';

@Module({
  /* LiftingService: the VALD / Lifting results the builder can chart. */
  /* VideosModule: Bunny's status for the Connections list. */
  imports: [LiftingModule, VideosModule],
  controllers: [AnalyticsController],
  providers: [AnalyticsService],
  exports: [AnalyticsService],
})
export class AnalyticsModule {}
