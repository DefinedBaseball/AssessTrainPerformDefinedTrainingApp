import { Body, Controller, Get, Param, Post, Request } from '@nestjs/common';
import { AuthenticatedRequest, Roles } from '../auth/jwt.guard';
import { PlayerDataService } from './player-data.service';

/* Data -> Player Data. Coaches only. Viewer coaches can look (GETs) but the
   guard refuses them the delete / restore POSTs; Admin + Coach can do both. */
@Controller('player-data')
@Roles('COACH')
export class PlayerDataController {
  constructor(private svc: PlayerDataService) {}

  /** Every data point the athlete has, as tables per position. */
  @Get(':playerId')
  list(@Param('playerId') playerId: string) {
    return this.svc.list(playerId);
  }

  /** Delete one data point (kept 30 days in Recently deleted). */
  @Post(':playerId/delete')
  remove(@Request() req: AuthenticatedRequest, @Param('playerId') playerId: string, @Body() body: { ref?: unknown }) {
    return this.svc.remove(playerId, body?.ref, req.user!);
  }

  /** The athlete's Recently deleted list. */
  @Get(':playerId/deleted')
  deleted(@Param('playerId') playerId: string) {
    return this.svc.deleted(playerId);
  }

  /** Put a deleted data point back. */
  @Post('deleted/:id/restore')
  restore(@Param('id') id: string) {
    return this.svc.restore(id);
  }
}
