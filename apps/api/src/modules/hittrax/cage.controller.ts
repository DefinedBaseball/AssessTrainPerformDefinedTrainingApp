import { Body, CanActivate, Controller, Delete, ExecutionContext, Get, Injectable, Param, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { AuthenticatedRequest, Public, Roles } from '../auth/jwt.guard';
import { CageScreenAuth, CageService } from './cage.service';
import { NoViewerGuard } from './hittrax.controller';

type CageRequest = Request & { cageScreen?: CageScreenAuth };

/** The tablet's own key (x-cage-key), checked on every request so a
 *  disconnected tablet stops working straight away. */
@Injectable()
export class CageKeyGuard implements CanActivate {
  constructor(private cage: CageService) {}
  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<CageRequest>();
    req.cageScreen = await this.cage.authenticate(req.headers['x-cage-key']);
    return true;
  }
}

/* ── /api/cage: the tablet in the cage. @Public = no user login; everything
   but `pair` needs the tablet's key. ── */
@ApiTags('hittrax')
@Public()
@Controller('cage')
export class CageController {
  constructor(private cage: CageService) {}

  @Post('pair')
  @Throttle({ short: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Connect a tablet with the 6-digit code from the HitTrax page' })
  pair(@Body() dto: { code?: string }) {
    return this.cage.pair(dto?.code);
  }

  @Get('state')
  @UseGuards(CageKeyGuard)
  @ApiOperation({ summary: "Who's hitting and the session's athletes (names only)" })
  state(@Req() req: CageRequest) {
    return this.cage.state(req.cageScreen!);
  }

  @Post('pick')
  @UseGuards(CageKeyGuard)
  @ApiOperation({ summary: 'A name was tapped (null = nobody)' })
  pick(@Req() req: CageRequest, @Body() dto: { session?: string; playerId?: string | null; ageMs?: number }) {
    return this.cage.pick(req.cageScreen!, dto);
  }

  /* POST so the typed name stays out of web addresses and server logs. */
  @Post('search')
  @UseGuards(CageKeyGuard)
  @ApiOperation({ summary: 'Look up an athlete by name (first few matches)' })
  search(@Body() dto: { q?: string }) {
    return this.cage.search(dto?.q);
  }
}

/* ── /api/hittrax/screens: coaches add and disconnect tablets ── */
@ApiTags('hittrax')
@ApiBearerAuth()
@Roles('COACH')
@UseGuards(NoViewerGuard)
@Controller('hittrax/screens')
export class CageScreensController {
  constructor(private cage: CageService) {}

  @Get()
  @ApiOperation({ summary: 'Connected cage tablets' })
  list() {
    return this.cage.screens();
  }

  @Post()
  @ApiOperation({ summary: 'A new 6-digit code to connect a tablet (10 minutes)' })
  add(@Req() req: AuthenticatedRequest) {
    return this.cage.addScreen(req.user!.sub);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Disconnect a tablet' })
  remove(@Param('id') id: string) {
    return this.cage.removeScreen(id);
  }
}
