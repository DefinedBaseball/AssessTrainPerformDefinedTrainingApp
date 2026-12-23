import { Controller, Get, Post, Patch, Delete, Param, Body, Query, Request, NotFoundException } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { ReportsService, redactForPlayer } from './reports.service';
import { Roles, assertPlayerOwnership, AuthenticatedRequest, ParentAllowed } from '../auth/jwt.guard';

class CreateReportDto {
  playerId!: string;
  createdById!: string;
  reportType!: string;
  /** User-assigned report name. The Prisma `Report` model declares
   *  this column as `String?`, and the service-layer signature
   *  already accepts it — but until this field existed on the DTO
   *  Nest's body-mapper silently dropped it from incoming payloads,
   *  so every report created through the UI lost its title on
   *  save. */
  title?: string;
  content!: string;
  notes?: string;
  videoIds?: string;
}

@ApiTags('reports')
@ApiBearerAuth()
@Controller('reports')
export class ReportsController {
  constructor(private reportsService: ReportsService) {}

  @Post()
  @Roles('COACH')
  @ApiOperation({ summary: 'Create a player report (COACH only)' })
  create(@Body() dto: CreateReportDto) {
    return this.reportsService.create(dto);
  }

  @Get('player/:playerId')
  @Roles('COACH', 'PLAYER', 'PARENT')
  @ParentAllowed() // linked parents read (ownership-checked)
  @ApiOperation({ summary: 'Get all reports for a player' })
  async findByPlayer(
    @Request() req: AuthenticatedRequest,
    @Param('playerId') playerId: string,
    @Query('type') reportType?: string,
  ) {
    assertPlayerOwnership(req, playerId);
    const reports = await this.reportsService.findByPlayer(playerId, reportType);
    /* Coach Notes are coach-only. Hiding them in the UI is not enough --
       this response is what the athlete's browser receives. */
    return req.user?.role === 'COACH' ? reports : reports.map(redactForPlayer);
  }

  @Get(':id')
  @Roles('COACH', 'PLAYER', 'PARENT')
  @ParentAllowed() // linked parents read (ownership-checked)
  @ApiOperation({ summary: 'Get a single report (ownership-checked)' })
  async findOne(@Request() req: AuthenticatedRequest, @Param('id') id: string) {
    const report = await this.reportsService.findOne(id);
    if (!report) throw new NotFoundException('Report not found');
    // Player-role callers can only fetch reports tied to their own playerId.
    // Loading the row first is unavoidable since the route is /reports/:id —
    // there's no playerId in the URL to gate on directly.
    assertPlayerOwnership(req, (report as any).playerId);
    return req.user?.role === 'COACH' ? report : redactForPlayer(report);
  }

  @Patch(':id')
  @Roles('COACH')
  @ApiOperation({ summary: 'Update report title, content, notes, or videos (COACH only)' })
  update(@Param('id') id: string, @Body() dto: { title?: string; content?: string; notes?: string; videoIds?: string }) {
    return this.reportsService.update(id, dto);
  }

  @Patch(':id/content')
  @Roles('COACH')
  @ApiOperation({ summary: 'Merge named keys into report content; null deletes a key (COACH only)' })
  mergeContent(
    @Param('id') id: string,
    @Body() dto: { set?: Record<string, unknown> | null; notes?: string | null; title?: string | null },
  ) {
    return this.reportsService.mergeContent(id, dto);
  }

  @Post(':id/manual-entries')
  @Roles('COACH')
  @ApiOperation({ summary: 'Save one dated set of typed numbers (new, or an edit when `id` is given) (COACH only)' })
  saveManualEntry(
    @Param('id') id: string,
    @Body() dto: { id?: string; kind?: string; date?: string; values?: Record<string, number | null> },
  ) {
    return this.reportsService.saveManualEntry(id, dto);
  }

  @Post(':id/videos')
  @Roles('COACH', 'PLAYER')
  @ApiOperation({ summary: 'Attach an uploaded clip to a report (athletes: their own clip, their own report)' })
  async attachVideo(
    @Request() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: { id: string; name: string; size: number; url?: string | null; section?: 'swing' | 'decision'; hittrax?: { captureId?: unknown; rows?: unknown } | null },
  ) {
    /* The athlete gets the report back too -- without the coach-only notes. */
    const report = await this.reportsService.attachVideo(id, dto, req.user);
    return req.user?.role === 'COACH' ? report : redactForPlayer(report);
  }

  @Delete(':id')
  @Roles('COACH')
  @ApiOperation({ summary: 'Delete a report (COACH only)' })
  remove(@Param('id') id: string) {
    return this.reportsService.remove(id);
  }
}
