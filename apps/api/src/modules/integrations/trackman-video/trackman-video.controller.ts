import { Controller, Get, Param, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthenticatedRequest, Roles } from '../../auth/jwt.guard';
import { TrackmanVideoService } from './trackman-video.service';

/* ─────────────────────────────────────────────────────────────────────────
   /api/integrations/trackman-videos -- the bulk TrackMan video upload page
   (/trackman-videos). The iPad reads the names; the videos upload through
   the normal video upload. These two routes give it the roster to match
   against and the report each athlete's videos go on.

   POST paths have four segments, so none can be taken for the partner
   route POST /integrations/:provider/:kind. Coaches only (not Viewers).
   ───────────────────────────────────────────────────────────────────────── */
@ApiTags('integrations')
@ApiBearerAuth()
@Controller('integrations/trackman-videos')
export class TrackmanVideoController {
  constructor(private service: TrackmanVideoService) {}

  @Get('roster')
  @Roles('COACH')
  @ApiOperation({ summary: 'Athletes + the names they may appear under on TrackMan videos' })
  roster() {
    return this.service.roster();
  }

  @Post('athletes/:playerId/report')
  @Roles('COACH')
  @ApiOperation({ summary: "The athlete's most recent Pitching report (a new TrackMan Session report if none)" })
  report(@Req() req: AuthenticatedRequest, @Param('playerId') playerId: string) {
    return this.service.pitchingReportFor(playerId, req.user!.sub);
  }
}
