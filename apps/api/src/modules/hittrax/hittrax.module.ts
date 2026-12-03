import { Module } from '@nestjs/common';
import { ReportsModule } from '../reports/reports.module';
import { UploadsModule } from '../uploads/uploads.module';
import { HitTraxController } from './hittrax.controller';
import { HitTraxService } from './hittrax.service';

@Module({
  imports: [ReportsModule, UploadsModule],
  controllers: [HitTraxController],
  providers: [HitTraxService],
})
export class HitTraxModule {}
