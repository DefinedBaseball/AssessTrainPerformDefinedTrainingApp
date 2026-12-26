import {
  BadRequestException, Body, Controller, ForbiddenException, Get, Param, Post, Query, Req, UploadedFile, UseGuards, UseInterceptors,
  CanActivate, ExecutionContext, Injectable,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthenticatedRequest, coachLevelOf, Roles } from '../auth/jwt.guard';
import { CageService } from './cage.service';
import { HitTraxService } from './hittrax.service';

/** Admins and Coaches only -- Viewer accounts can't even look (the capture
 *  list shows which athletes hit, and Viewers are read-only elsewhere). */
@Injectable()
export class NoViewerGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    if (coachLevelOf(req.user) === 'VIEWER') throw new ForbiddenException('HitTrax capture is for Admin and Coach accounts.');
    return true;
  }
}

/* ─────────────────────────────────────────────────────────────────────────
   /api/hittrax/captures -- HitTrax screen capture (see hittrax.service.ts).
   ───────────────────────────────────────────────────────────────────────── */
@ApiTags('hittrax')
@ApiBearerAuth()
@Roles('COACH')
@UseGuards(NoViewerGuard)
@Controller('hittrax/captures')
export class HitTraxController {
  constructor(private hittrax: HitTraxService, private cage: CageService) {}

  @Get()
  @ApiOperation({ summary: 'HitTrax captures, newest first (?before=<last capture id> for older ones)' })
  list(@Query('before') before?: string) {
    return this.hittrax.list(typeof before === 'string' && before ? before : undefined);
  }

  @Post()
  @ApiOperation({ summary: 'Start a capture on the HitTrax PC' })
  start(@Req() req: AuthenticatedRequest, @Body() dto: { tzOffsetMin?: number; timeZone?: string; playerId?: string | null; clientNow?: number }) {
    return this.hittrax.start(req.user!.sub, dto);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One capture with its pitches' })
  get(@Param('id') id: string) {
    return this.hittrax.get(id);
  }

  @Post(':id/pitches')
  @ApiOperation({ summary: 'Pitches seen on the screen (new or changed)' })
  pitches(@Param('id') id: string, @Body() dto: { pitches?: unknown[]; lastP?: number | null; block?: number }) {
    return this.hittrax.savePitches(id, dto);
  }

  @Post(':id/select')
  @ApiOperation({ summary: 'The athlete now hitting (null = nobody)' })
  select(@Param('id') id: string, @Body() dto: { playerId?: string | null; at?: number }) {
    return this.hittrax.select(id, dto);
  }

  @Post(':id/sync')
  @ApiOperation({ summary: 'The capture page checking in: picks made on the cage tablet, and the session athletes' })
  sync(@Param('id') id: string, @Body() dto: { since?: number; clientNow?: number; sharing?: boolean; paused?: boolean }) {
    return this.cage.sync(id, dto);
  }

  @Post(':id/lineup')
  @ApiOperation({ summary: "Add / remove the session's athletes (the picker buttons)" })
  lineup(@Param('id') id: string, @Body() dto: { add?: string[]; remove?: string[] }) {
    return this.cage.setLineup(id, dto);
  }

  @Post(':id/assign')
  @ApiOperation({ summary: 'Move pitches to another athlete, or remove / restore them' })
  assign(@Param('id') id: string, @Body() dto: { localIds?: number[]; playerId?: string | null; removed?: boolean }) {
    return this.hittrax.assign(id, dto);
  }

  @Post(':id/finish')
  @ApiOperation({ summary: 'Stop reading; wait for the session CSV' })
  finish(@Param('id') id: string) {
    return this.hittrax.finish(id);
  }

  @Post(':id/resume')
  @ApiOperation({ summary: 'Keep reading a finished capture' })
  resume(@Param('id') id: string) {
    return this.hittrax.resume(id);
  }

  @Post(':id/discard')
  @ApiOperation({ summary: 'Throw a capture away (not once saved)' })
  discard(@Param('id') id: string) {
    return this.hittrax.discard(id);
  }

  @Post(':id/csv')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024, files: 1 } }))
  @ApiOperation({ summary: 'The HitTrax session CSV: returns the review' })
  csv(@Param('id') id: string, @UploadedFile() file?: { buffer: Buffer; originalname?: string; size?: number }) {
    if (!file) throw new BadRequestException('Choose the HitTrax CSV file.');
    return this.hittrax.uploadCsv(id, file);
  }

  @Get(':id/review')
  @ApiOperation({ summary: 'CSV rows matched to athletes' })
  review(@Param('id') id: string) {
    return this.hittrax.review(id);
  }

  @Post(':id/save')
  @ApiOperation({ summary: "Save each athlete's rows onto their most recent Hitting report (dataPlayers = Data ticked: these athletes' numbers; videoRows = the swings in the videos -- anyone else with one is saved video only)" })
  save(
    @Req() req: AuthenticatedRequest, @Param('id') id: string,
    @Body() dto: { rows?: { n: number; playerId: string | null }[]; withData?: boolean; videoRows?: number[]; dataPlayers?: string[] },
  ) {
    return this.hittrax.save(id, req.user!.sub, dto);
  }

  @Post(':id/add-numbers')
  @ApiOperation({ summary: "Saved capture: add a video-only athlete's swing numbers to their stats after all" })
  addNumbers(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() dto: { playerId?: string }) {
    return this.hittrax.addNumbers(id, req.user!.sub, dto);
  }
}
