import { Module } from '@nestjs/common';
import { ReportsModule } from '../reports/reports.module';
import { UploadsModule } from '../uploads/uploads.module';
import { CageController, CageScreensController } from './cage.controller';
import { CageService } from './cage.service';
import { HitTraxController } from './hittrax.controller';
import { HitTraxService } from './hittrax.service';

@Module({
  imports: [ReportsModule, UploadsModule],
  controllers: [HitTraxController, CageScreensController, CageController],
  providers: [HitTraxService, CageService],
})
export class HitTraxModule {}
