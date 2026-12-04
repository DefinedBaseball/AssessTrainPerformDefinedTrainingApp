import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AdminOnly, Roles } from '../auth/jwt.guard';
import { ExportService } from './export.service';

/* Settings → Academy → Export all data. Admins only. */
@ApiTags('export')
@ApiBearerAuth()
@Controller('export')
export class ExportController {
  constructor(private svc: ExportService) {}

  @Get('tables')
  @Roles('COACH')
  @AdminOnly()
  @ApiOperation({ summary: 'Every exportable table with its row count (admin)' })
  tables() {
    return this.svc.tables();
  }

  @Get('tables/:key')
  @Roles('COACH')
  @AdminOnly()
  @Throttle({ short: { limit: 600, ttl: 60_000 } })
  @ApiOperation({ summary: 'One page of one table (admin)' })
  page(@Param('key') key: string, @Query('skip') skip?: string, @Query('take') take?: string) {
    return this.svc.page(key, skip, take);
  }
}
