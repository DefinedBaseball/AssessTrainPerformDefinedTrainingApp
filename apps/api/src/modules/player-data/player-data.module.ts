import { Module } from '@nestjs/common';
import { ReportsModule } from '../reports/reports.module';
import { PlayerDataController } from './player-data.controller';
import { PlayerDataService } from './player-data.service';

@Module({
  imports: [ReportsModule],
  controllers: [PlayerDataController],
  providers: [PlayerDataService],
})
export class PlayerDataModule {}
