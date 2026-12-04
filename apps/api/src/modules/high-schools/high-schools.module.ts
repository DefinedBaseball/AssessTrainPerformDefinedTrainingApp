import { Module } from '@nestjs/common';
import { HighSchoolsController } from './high-schools.controller';
import { HighSchoolsService } from './high-schools.service';

@Module({
  controllers: [HighSchoolsController],
  providers: [HighSchoolsService],
  exports: [HighSchoolsService],
})
export class HighSchoolsModule {}
