import { Controller, Get, Post, Put, Patch, Delete, Param, Body, Query, Request, UseInterceptors, UploadedFile, BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { TrainingService } from './training.service';
import { S3Service } from '../videos/s3.service';
import { BunnyService } from '../videos/bunny.service';
import { takePresignSlot } from '../videos/presign-cap';
import { Roles, assertPlayerOwnership, AuthenticatedRequest, ParentAllowed } from '../auth/jwt.guard';
import * as fs from 'fs';
import * as path from 'path';

/** A Bunny Stream video id (UUID). */
const BUNNY_GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ─── DTOs ────────────────────────────────────────────────────────

class CreateDrillDto {
  name!: string;
  tab!: string;
  category!: string;
  description?: string;
  videoUrl?: string;
}

class UpdateDrillDto {
  name?: string;
  tab?: string;
  category?: string;
  description?: string;
  videoUrl?: string;
}

class CreateScheduledDrillDto {
  playerId!: string;
  drillId?: string;
  tab!: string;
  category!: string;
  name!: string;
  date!: string;
  time!: string;
  duration!: number;
  notes?: string;
  // Optional drag-reorder positions — used when applying a saved template so
  // the created day reproduces the template's curated ordering. Default 0.
  order?: number;
  sectionOrder?: number;
  /** Modular super-set block number; null/absent = Structured. */
  block?: number | null;
  /** Modular drill environment (JSON string); null = none. */
  environment?: string | null;
}

class UpdateScheduledDrillDto {
  // playerId enables drag-drop reassignment on /program — moving a drill
  // from one athlete's column to another's is a single PATCH instead of
  // delete + recreate.
  playerId?: string;
  drillId?: string;
  tab?: string;
  category?: string;
  name?: string;
  date?: string;
  time?: string;
  duration?: number;
  notes?: string | null;
  order?: number;
  sectionOrder?: number;
  block?: number | null;
  environment?: string | null;
}

// Coach drag-to-reorder payload. One PATCH carries new positions (and an
// optional reassign) for many drills at once. See reorderScheduledDrills.
class ReorderScheduledDrillsDto {
  items!: {
    id: string;
    order?: number;
    sectionOrder?: number;
    playerId?: string;
    category?: string;
  }[];
}

// Legacy DTOs
class CreateProgramDto {
  playerId!: string;
  name!: string;
  startDate!: string;
  endDate!: string;
}

class AddExerciseDto {
  category!: string;
  name!: string;
  description?: string;
  demoVideoUrl?: string;
  sortOrder?: number;
}

@ApiTags('training')
@ApiBearerAuth()
@Controller('training')
export class TrainingController {
  constructor(
    private trainingService: TrainingService,
    private s3: S3Service,
    private bunny: BunnyService,
  ) {}

  // ─── Drill Library ─────────────────────────────────────────────

  @Get('drills')
  @Roles('COACH', 'PLAYER', 'PARENT')
  @ParentAllowed() // parents read the drill library
  @ApiOperation({ summary: 'Get all drills, optionally filtered by tab' })
  getDrills(@Query('tab') tab?: string) {
    return this.trainingService.getAllDrills(tab);
  }

  @Get('drills/search')
  @Roles('COACH', 'PLAYER')
  @ApiOperation({ summary: 'Search drills by name' })
  searchDrills(@Query('q') query: string, @Query('tab') tab?: string) {
    return this.trainingService.searchDrills(query || '', tab);
  }

  @Get('drills/:id')
  @Roles('COACH', 'PLAYER')
  @ApiOperation({ summary: 'Get a single drill by ID' })
  getDrill(@Param('id') id: string) {
    return this.trainingService.getDrill(id);
  }

  @Post('drills')
  @Roles('COACH')
  @ApiOperation({ summary: 'Create a new drill (COACH only)' })
  createDrill(@Body() dto: CreateDrillDto) {
    return this.trainingService.createDrill(dto);
  }

  @Put('drills/:id')
  @Roles('COACH')
  @ApiOperation({ summary: 'Update a drill (COACH only)' })
  updateDrill(@Param('id') id: string, @Body() dto: UpdateDrillDto) {
    return this.trainingService.updateDrill(id, dto);
  }

  @Delete('drills/:id')
  @Roles('COACH')
  @ApiOperation({ summary: 'Delete a drill (COACH only)' })
  deleteDrill(@Param('id') id: string) {
    return this.trainingService.deleteDrill(id);
  }

  /* Browser-direct drill video upload, same as athlete videos (videos
   * controller bunny-presign / bunny-complete). The buffered upload below
   * runs through the web app's /api proxy, which only passes ~10MB of a
   * request body and gives up after 30s -- a phone clip blew past both and
   * Edit Drill sat on "Uploading..." forever (2026-10-30). Going straight to
   * Bunny skips the proxy and this API's memory entirely. */
  @Post('drills/:id/bunny-presign')
  @Roles('COACH')
  @ApiOperation({ summary: 'Create a Bunny video + signed TUS token for a drill video (COACH only)' })
  async drillBunnyPresign(@Request() req: AuthenticatedRequest, @Param('id') id: string) {
    /* 503 = use the buffered route instead (dev, or another storage driver). */
    if ((process.env.STORAGE_DRIVER || 'local') !== 'bunny' || !this.bunny.isConfigured()) {
      throw new ServiceUnavailableException('Direct upload unavailable -- use upload-video');
    }
    takePresignSlot(req.user?.sub, req.user?.role);
    const drill = await this.trainingService.getDrill(id);
    const guid = await this.bunny.createVideoObject(`drill-${drill.id}-${Date.now()}`);
    return { guid, ...this.bunny.makeTusUpload(guid) };
  }

  @Post('drills/:id/bunny-complete')
  @Roles('COACH')
  @ApiOperation({ summary: 'Point a drill at its finished direct Bunny upload (COACH only)' })
  async drillBunnyComplete(@Param('id') id: string, @Body() dto: { guid?: string }) {
    if (!dto?.guid || !BUNNY_GUID.test(dto.guid)) throw new BadRequestException('A valid guid is required');
    return this.trainingService.updateDrill(id, { videoUrl: this.bunny.mp4Url(dto.guid) });
  }

  @Post('drills/:id/upload-video')
  @Roles('COACH')
  @UseInterceptors(FileInterceptor('file', {
    /* Drill demo clips are short — 100MB is well above what a 30-second
     * 1080p iPhone clip produces. Anything larger is almost certainly a
     * mis-clicked file. */
    limits: { fileSize: 100 * 1024 * 1024 },
    /* Compare the BASE type so a legitimately parameterised header
     * (e.g. `video/mp4; charset=binary`) is not rejected outright.
     *
     * NOTE this does NOT rescue a MediaRecorder mime like
     * `video/mp4;codecs=avc1,mp4a.40.2`: the unquoted comma makes that
     * header unparseable, so busboy discards it and reports the
     * multipart default of `text/plain` -- verified by logging
     * `file.mimetype` against a live request. Clients must send a bare
     * `video/...` type; the drill recorder strips codec parameters
     * before upload for exactly this reason. */
    fileFilter: (_req, file, cb) => {
      const base = (file.mimetype || '').split(';')[0].trim().toLowerCase();
      if (!base.startsWith('video/')) {
        return cb(new BadRequestException('Only video files are allowed'), false);
      }
      cb(null, true);
    },
  }))
  @ApiOperation({ summary: 'Upload a video file for a drill (COACH only, 100MB max, video/* only)' })
  async uploadDrillVideo(
    @Param('id') id: string,
    @UploadedFile() file: any,
  ) {
    if (!file) throw new BadRequestException('No file uploaded');

    const ext = path.extname(file.originalname) || '.mp4';
    const filename = `${id}-${Date.now()}${ext}`;

    /* Storage routing — STORAGE_DRIVER=s3 sends bytes straight to the
     * configured bucket; anything else (default local) writes to disk in
     * uploads/drills/ and serves via express.static. The S3 path is what
     * production uses; local is for dev convenience and the docker-compose
     * single-container deploy where a volume mount works fine. */
    const driver = process.env.STORAGE_DRIVER || 'local';
    let videoUrl: string;

    if (driver === 'bunny' && this.bunny.isConfigured()) {
      const res = await this.bunny.uploadBuffer(file.buffer, filename);
      videoUrl = res.mp4Url;
    } else if (driver === 's3' && this.s3.isConfigured()) {
      const key = `drills/${filename}`;
      await this.s3.putObjectFromBuffer(key, file.buffer, file.mimetype || 'video/mp4');
      // Use CloudFront if CDN_BASE_URL is set, fall back to direct S3 URL.
      videoUrl = this.s3.publicUrlFor(key);
    } else {
      const uploadsDir = path.join(process.cwd(), 'uploads', 'drills');
      if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });
      const filePath = path.join(uploadsDir, filename);
      fs.writeFileSync(filePath, file.buffer);
      videoUrl = `/api/training/drills/video/${filename}`;
    }

    return this.trainingService.updateDrill(id, { videoUrl });
  }

  // ─── Check-Ins ─────────────────────────────────────────────────

  @Get('check-in/status')
  @Roles('COACH', 'PLAYER')
  @ApiOperation({ summary: "Whether today's session should prompt a check-in (ownership-checked)" })
  getCheckInStatus(
    @Request() req: AuthenticatedRequest,
    @Query('playerId') playerId: string,
    @Query('date') date: string,
  ) {
    assertPlayerOwnership(req, playerId);
    return this.trainingService.getCheckInStatus(playerId, date);
  }

  @Post('check-in')
  @Roles('COACH', 'PLAYER')
  @ApiOperation({ summary: 'Record a check-in for a training day (ownership-checked)' })
  checkIn(
    @Request() req: AuthenticatedRequest,
    @Body() dto: { playerId: string; date: string; focus: string; feelRating?: number; sleepRating?: number; eatRating?: number },
  ) {
    assertPlayerOwnership(req, dto?.playerId);
    return this.trainingService.checkIn(dto.playerId, dto.date, dto.focus, {
      feelRating: dto.feelRating, sleepRating: dto.sleepRating, eatRating: dto.eatRating,
    });
  }

  @Post('check-in/finish')
  @Roles('COACH', 'PLAYER')
  @ApiOperation({ summary: 'Close out a session with the reflection answers (ownership-checked)' })
  finishCheckIn(
    @Request() req: AuthenticatedRequest,
    @Body() dto: { playerId: string; date: string; executedGoal: string; learned: string },
  ) {
    assertPlayerOwnership(req, dto?.playerId);
    return this.trainingService.finishCheckIn(dto.playerId, dto.date, dto.executedGoal, dto.learned);
  }

  @Get('check-ins/player/:playerId')
  @Roles('COACH', 'PLAYER', 'PARENT')
  @ParentAllowed() // linked parents read (ownership-checked)
  @ApiOperation({ summary: "An athlete's check-in history (ownership-checked)" })
  listPlayerCheckIns(@Request() req: AuthenticatedRequest, @Param('playerId') playerId: string) {
    assertPlayerOwnership(req, playerId);
    return this.trainingService.listCheckInsForPlayer(playerId);
  }

  @Get('check-ins/day')
  @Roles('COACH')
  @ApiOperation({ summary: 'Every athlete scheduled on a date, with check-in state (COACH only)' })
  listDayCheckIns(@Query('date') date: string) {
    return this.trainingService.listDayCheckIns(date);
  }

  @Get('check-ins/search')
  @Roles('COACH')
  @ApiOperation({ summary: 'Search every athlete\'s check-in history by name (COACH only)' })
  searchCheckIns(@Query('q') q: string) {
    return this.trainingService.searchCheckIns(q);
  }

  // ─── Scheduled Drills (Calendar) ───────────────────────────────

  // ─── Workout notes (calendar day + Program board share one row) ────

  @Get('workout-notes/player/:playerId')
  @Roles('COACH', 'PLAYER', 'PARENT')
  @ParentAllowed() // linked parents read (ownership-checked)
  @ApiOperation({ summary: "An athlete's workout notes over a date range (ownership-checked)" })
  getWorkoutNotes(
    @Request() req: AuthenticatedRequest,
    @Param('playerId') playerId: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    assertPlayerOwnership(req, playerId);
    return this.trainingService.getWorkoutNotes(playerId, startDate, endDate);
  }

  @Get('workout-notes/day')
  @Roles('COACH')
  @ApiOperation({ summary: "Several athletes' notes for one day + workout type (COACH only)" })
  getWorkoutNotesForDay(
    @Query('date') date: string,
    @Query('tab') tab: string,
    @Query('playerIds') playerIds?: string,
  ) {
    return this.trainingService.getWorkoutNotesForDay((playerIds || '').split(','), date, tab);
  }

  @Get('workout-notes/report/:playerId')
  @Roles('COACH')
  @ApiOperation({ summary: 'Notes from the latest report matching a workout type (COACH only)' })
  latestReportNotes(@Param('playerId') playerId: string, @Query('tab') tab: string) {
    return this.trainingService.latestReportNotes(playerId, tab);
  }

  @Put('workout-notes')
  @Roles('COACH')
  @ApiOperation({ summary: "Save one athlete's note for a day's workout (COACH only)" })
  saveWorkoutNote(
    @Request() req: AuthenticatedRequest,
    @Body() dto: { playerId: string; date: string; tab: string; html: string },
  ) {
    return this.trainingService.saveWorkoutNote(
      { playerId: dto?.playerId, date: dto?.date, tab: dto?.tab, html: dto?.html },
      req.user?.sub,
    );
  }

  /* Declared BEFORE schedule/:playerId so "changes" is never read as a player id. */
  @Get('schedule/changes')
  @Roles('COACH')
  @ApiOperation({ summary: 'Recent Apply Calendar / Clear changes, newest first (COACH only)' })
  listCalendarChanges(@Query('limit') limit?: string) {
    return this.trainingService.listCalendarChanges(limit ? Number(limit) : 10);
  }

  @Get('schedule/:playerId')
  @Roles('COACH', 'PLAYER', 'PARENT')
  @ParentAllowed() // linked parents read (ownership-checked)
  @ApiOperation({ summary: 'Get scheduled drills for a player (ownership-checked)' })
  getScheduledDrills(
    @Request() req: AuthenticatedRequest,
    @Param('playerId') playerId: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('date') date?: string,
    @Query('tab') tab?: string,
  ) {
    assertPlayerOwnership(req, playerId);
    if (startDate && endDate) {
      return this.trainingService.getScheduledDrillsForRange(playerId, startDate, endDate, tab);
    }
    return this.trainingService.getScheduledDrills(playerId, date, tab);
  }

  @Post('schedule')
  @Roles('COACH')
  @ApiOperation({ summary: 'Schedule a drill for a player (COACH only)' })
  createScheduledDrill(@Body() dto: CreateScheduledDrillDto) {
    return this.trainingService.createScheduledDrill(dto);
  }

  @Post('schedule/batch')
  @Roles('COACH')
  @ApiOperation({ summary: 'Schedule multiple drills at once (COACH only)' })
  createScheduledDrillsBatch(@Body() dto: { items: CreateScheduledDrillDto[] }) {
    return this.trainingService.createScheduledDrillsBatch(dto.items);
  }

  // PATCH (not /:id) so it never collides with the PUT schedule/:id route.
  @Patch('schedule/reorder')
  @Roles('COACH')
  @ApiOperation({ summary: 'Drag-reorder scheduled drills / sections (COACH only)' })
  reorderScheduledDrills(@Body() dto: ReorderScheduledDrillsDto) {
    return this.trainingService.reorderScheduledDrills(dto.items);
  }

  @Post('schedule/apply-calendar')
  @Roles('COACH')
  @ApiOperation({ summary: "Copy one athlete's forward calendar onto other athletes (COACH only)" })
  applyCalendar(
    @Request() req: AuthenticatedRequest,
    @Body() dto: {
      sourcePlayerId: string; targetPlayerIds: string[]; fromDate: string; tabs?: string[];
      scope?: string; anchorDate?: string; programs?: string[];
      replaceForward?: boolean; dryRun?: boolean;
    },
  ) {
    return this.trainingService.applyCalendarToPlayers(
      dto.sourcePlayerId,
      Array.isArray(dto.targetPlayerIds) ? dto.targetPlayerIds : [],
      dto.fromDate,
      req.user?.sub,
      Array.isArray(dto.tabs) ? dto.tabs.filter((t) => typeof t === 'string') : undefined,
      {
        scope: typeof dto.scope === 'string' ? dto.scope : undefined,
        anchorDate: typeof dto.anchorDate === 'string' ? dto.anchorDate : undefined,
        programs: Array.isArray(dto.programs) ? dto.programs.filter((k) => typeof k === 'string') : undefined,
        replaceForward: dto.replaceForward === true,
        dryRun: dto.dryRun === true,
      },
    );
  }

  @Post('schedule/clear-group')
  @Roles('COACH')
  @ApiOperation({ summary: 'Clear chosen workout types from several athletes over a date range (COACH only)' })
  clearScheduleGroup(
    @Request() req: AuthenticatedRequest,
    @Body() dto: { playerIds: string[]; tabs: string[]; startDate: string; endDate?: string; dryRun?: boolean },
  ) {
    return this.trainingService.clearScheduleGroup(
      {
        playerIds: Array.isArray(dto.playerIds) ? dto.playerIds : [],
        tabs: Array.isArray(dto.tabs) ? dto.tabs : [],
        startDate: dto.startDate,
        endDate: typeof dto.endDate === 'string' && dto.endDate ? dto.endDate : undefined,
        dryRun: dto.dryRun === true,
      },
      req.user?.sub,
    );
  }

  @Post('schedule/clear')
  @Roles('COACH')
  @ApiOperation({ summary: "Clear an athlete's schedule over a date range (COACH only)" })
  clearSchedule(
    @Request() req: AuthenticatedRequest,
    @Body() dto: { playerId: string; startDate?: string; endDate?: string },
  ) {
    return this.trainingService.clearSchedule(
      dto.playerId,
      dto.startDate,
      dto.endDate,
      req.user?.sub,
    );
  }

  @Post('schedule/undo/:logId')
  @Roles('COACH')
  @ApiOperation({ summary: 'Roll back a logged Apply Calendar or Clear (COACH only)' })
  undoCalendarChange(@Param('logId') logId: string) {
    return this.trainingService.undoCalendarChange(logId);
  }

  // ─── Schedule Templates (named, reusable day plans) ────────────
  // Facility-wide: any coach can list/apply/delete any template. Applying
  // a template reuses POST schedule/batch — no dedicated apply endpoint.

  @Get('templates')
  @Roles('COACH')
  @ApiOperation({ summary: 'List schedule templates, optionally by sport tab (COACH only)' })
  listScheduleTemplates(@Query('tab') tab?: string) {
    return this.trainingService.listScheduleTemplates(tab);
  }

  @Post('templates')
  @Roles('COACH')
  @ApiOperation({ summary: 'Save a day plan as a named template (COACH only)' })
  createScheduleTemplate(
    @Request() req: AuthenticatedRequest,
    @Body() dto: { name: string; tab: string; items: string },
  ) {
    return this.trainingService.createScheduleTemplate({
      name: dto.name,
      tab: dto.tab,
      items: dto.items,
      createdById: req.user?.sub,
    });
  }

  @Put('templates/:id')
  @Roles('COACH')
  @ApiOperation({ summary: 'Rename / overwrite a schedule template (COACH only)' })
  updateScheduleTemplate(@Param('id') id: string, @Body() dto: { name?: string; items?: string }) {
    return this.trainingService.updateScheduleTemplate(id, dto);
  }

  @Delete('templates/:id')
  @Roles('COACH')
  @ApiOperation({ summary: 'Delete a schedule template (COACH only)' })
  deleteScheduleTemplate(@Param('id') id: string) {
    return this.trainingService.deleteScheduleTemplate(id);
  }

  @Put('schedule/:id')
  @Roles('COACH')
  @ApiOperation({ summary: 'Update a scheduled drill (COACH only)' })
  updateScheduledDrill(@Param('id') id: string, @Body() dto: UpdateScheduledDrillDto) {
    return this.trainingService.updateScheduledDrill(id, dto);
  }

  @Delete('schedule/:id')
  @Roles('COACH')
  @ApiOperation({ summary: 'Delete a scheduled drill (COACH only)' })
  deleteScheduledDrill(@Param('id') id: string) {
    return this.trainingService.deleteScheduledDrill(id);
  }

  // ─── Legacy Training Programs ──────────────────────────────────

  @Post('programs')
  @Roles('COACH')
  @ApiOperation({ summary: 'Create a training program (COACH only)' })
  createProgram(@Body() dto: CreateProgramDto) {
    return this.trainingService.createProgram({
      ...dto,
      startDate: new Date(dto.startDate),
      endDate: new Date(dto.endDate),
    });
  }

  @Get('programs/:id')
  @Roles('COACH', 'PLAYER')
  @ApiOperation({ summary: 'Get a training program with all days and exercises (own program for players)' })
  async getProgram(@Request() req: AuthenticatedRequest, @Param('id') id: string) {
    const program = await this.trainingService.getProgram(id);
    // A player may only open their own program; coaches may open any.
    assertPlayerOwnership(req, program.playerId);
    return program;
  }

  @Get('player/:playerId')
  @Roles('COACH', 'PLAYER')
  @ApiOperation({ summary: 'Get all training programs for a player (ownership-checked)' })
  getPlayerPrograms(@Request() req: AuthenticatedRequest, @Param('playerId') playerId: string) {
    assertPlayerOwnership(req, playerId);
    return this.trainingService.getPlayerPrograms(playerId);
  }

  @Post('programs/:programId/days')
  @Roles('COACH')
  @ApiOperation({ summary: 'Add a training day to a program (COACH only)' })
  addDay(@Param('programId') programId: string, @Body() body: { date: string }) {
    return this.trainingService.addDay(programId, new Date(body.date));
  }

  @Post('days/:dayId/exercises')
  @Roles('COACH')
  @ApiOperation({ summary: 'Add an exercise to a training day (COACH only)' })
  addExercise(@Param('dayId') dayId: string, @Body() dto: AddExerciseDto) {
    return this.trainingService.addExercise(dayId, dto);
  }
}
