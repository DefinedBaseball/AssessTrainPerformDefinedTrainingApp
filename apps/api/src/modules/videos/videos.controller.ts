import {
  Controller, Get, Post, Patch, Delete, Param, Body, Query,
  UploadedFile, UseInterceptors, BadRequestException, ServiceUnavailableException, Request,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiOperation, ApiConsumes, ApiBearerAuth } from '@nestjs/swagger';
import { VideosService } from './videos.service';
import { S3Service } from './s3.service';
import { BunnyService } from './bunny.service';
import { Roles, assertPlayerOwnership, AuthenticatedRequest, ParentAllowed, AdminOnly } from '../auth/jwt.guard';
import { VideoRenditionsService } from './video-renditions.service';
import { takePresignSlot } from './presign-cap';
import * as fs from 'fs';
import * as path from 'path';
import { v4 as uuid } from 'uuid';

// Local upload directory (dev only — production uses S3)
const UPLOAD_DIR = path.join(process.cwd(), 'uploads', 'videos');

/* Athletes may upload clips to their OWN profile (the Upload Video button
   in their report's Video section). Ownership is checked on every route an
   athlete can reach, and an athlete's upload is always recorded as theirs
   -- the uploadedById the client sends is ignored for them. */
function uploaderFor(req: AuthenticatedRequest, playerId: string, claimed?: string): string | undefined {
  assertPlayerOwnership(req, playerId);
  if (req.user?.role === 'PLAYER') return req.user.playerId || undefined;
  return claimed || undefined;
}

const BUNNY_GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* Shared multer config for the standalone /upload-file route: 500 MB
   cap; accept video/* mimetypes OR a known video extension (some
   MediaRecorder blobs arrive with a generic octet-stream mimetype). */
const VIDEO_UPLOAD_LIMITS = { fileSize: 500 * 1024 * 1024 };
function videoFileFilter(
  _req: any,
  file: any,
  cb: (err: Error | null, accept: boolean) => void,
) {
  const VIDEO_EXTS = ['.mp4', '.webm', '.mov', '.mkv', '.avi', '.m4v', '.ogv'];
  const mime = (file.mimetype || '').toLowerCase();
  const name = (file.originalname || '').toLowerCase();
  if (!mime.startsWith('video/') && !VIDEO_EXTS.some((ext) => name.endsWith(ext))) {
    return cb(
      new BadRequestException(
        `Only video files are allowed (got mimetype="${file.mimetype || '(none)'}", filename="${file.originalname || '(none)'}")`,
      ),
      false,
    );
  }
  cb(null, true);
}

class CreateVideoDto {
  playerId!: string;
  uploadedById?: string;
  title!: string;
  category!: string;
  originalUrl?: string;
}

class AddAnnotationDto {
  createdById!: string;
  frameTimestamp!: number;
  strokeData!: string;
  color!: string;
  strokeWidth!: number;
}

class AddVoiceOverDto {
  createdById!: string;
  audioUrl!: string;
  startTimestamp!: number;
  durationSec!: number;
}

class PresignUploadDto {
  playerId!: string;
  title!: string;
  category!: string;
  contentType!: string;
  uploadedById?: string;
}

class CompleteUploadDto {
  hlsUrl?: string;
}

@ApiTags('videos')
@ApiBearerAuth()
@Controller('videos')
export class VideosController {
  constructor(
    private videosService: VideosService,
    private s3: S3Service,
    private bunny: BunnyService,
    private renditions: VideoRenditionsService,
  ) {}

  /**
   * GET /api/videos/renditions (Admin) -- how many clips play Bunny's 1080p
   * MP4 vs 720p, and the latest checks with the size / frame rate Bunny
   * received from the phone. POST runs a pass now instead of waiting.
   */
  @Get('renditions')
  @Roles('COACH')
  @AdminOnly()
  @ApiOperation({ summary: 'Clip quality status: 1080p vs 720p + latest sources (admin)' })
  renditionStatus() {
    return this.renditions.status();
  }

  @Post('renditions/check')
  @Roles('COACH')
  @AdminOnly()
  @ApiOperation({ summary: 'Run the 1080p rendition check now (admin)' })
  async renditionCheck() {
    const run = await this.renditions.sweep();
    return { ...run, ...(await this.renditions.status()) };
  }

  /**
   * POST /api/videos/presign
   *
   * Issue a presigned PUT URL so the client can upload the video file
   * directly to S3, bypassing the API server. Creates a pending DB record
   * with status=UPLOADING; client must call POST /api/videos/:id/complete
   * after the upload finishes.
   *
   * Returns 503 if S3 is not configured (dev mode → use POST /upload instead).
   */
  @Post('presign')
  @Roles('COACH')
  @ApiOperation({ summary: 'Get a presigned S3 PUT URL for direct upload (COACH only)' })
  async presignUpload(@Body() dto: PresignUploadDto) {
    if (!dto.playerId) throw new BadRequestException('playerId is required');
    if (!dto.contentType) throw new BadRequestException('contentType is required');

    // Build the S3 key. Layout: uploads/<yyyy-mm>/<uuid>.<ext>
    // The MediaConvert pipeline will read from `uploads/` and write to `processed/`.
    const ext = dto.contentType.split('/')[1] || 'mp4';
    const ym = new Date().toISOString().slice(0, 7);
    const key = `uploads/${ym}/${uuid()}.${ext}`;

    const uploadUrl = await this.s3.presignPutUrl(key, dto.contentType);

    // Create DB record so we have an ID to track. originalUrl is the S3 key —
    // it gets rewritten to a CloudFront / HLS URL by /complete.
    const video = await this.videosService.create({
      playerId: dto.playerId,
      uploadedById: dto.uploadedById,
      title: dto.title || 'Untitled',
      category: dto.category || 'HITTING',
      originalUrl: `s3://${this.s3.bucket}/${key}`,
    });

    return {
      videoId: video.id,
      uploadUrl,
      key,
      bucket: this.s3.bucket,
      expiresInSec: 900,
    };
  }

  /**
   * POST /api/videos/:id/complete
   *
   * Mark a presigned upload as complete. For now this just flips the status
   * to PROCESSING (or READY if no transcoding pipeline is wired up yet).
   * Once MediaConvert is in place, an EventBridge rule will call this with
   * the resulting HLS manifest URL.
   */
  @Post(':id/complete')
  @Roles('COACH')
  @ApiOperation({ summary: 'Mark a presigned upload as complete (COACH only)' })
  async completeUpload(@Param('id') id: string, @Body() dto: CompleteUploadDto) {
    // If client provided an HLS URL, mark READY immediately. Otherwise leave
    // it in PROCESSING for the transcoding job to flip later.
    const status = dto.hlsUrl ? 'READY' : 'PROCESSING';
    return this.videosService.updateStatus(id, status, dto.hlsUrl);
  }

  /**
   * POST /api/videos/bunny-presign
   *
   * Browser-direct upload (Bunny TUS). Creates an empty Bunny video object
   * server-side (needs the secret AccessKey) and returns a short-lived signed
   * token the browser uses to push bytes STRAIGHT to Bunny — the file never
   * touches this API's memory, so there's no 500MB/RAM ceiling and the upload
   * is resumable. The client then calls /bunny-complete to create the DB row.
   *
   * Returns 503 when Bunny isn't configured (e.g. local dev) so the client can
   * cleanly fall back to the buffered POST /upload path.
   */
  @Post('bunny-presign')
  @Roles('COACH', 'PLAYER')
  @ApiOperation({ summary: 'Create a Bunny video + signed TUS token for direct browser upload' })
  async bunnyPresign(@Request() req: AuthenticatedRequest, @Body() dto: { title?: string }) {
    /* Checked before Bunny is touched, so an athlete over the daily limit
       can't create (or upload into) Bunny video objects. */
    if (req.user?.role === 'PLAYER') {
      if (!req.user.playerId) throw new BadRequestException('No athlete profile on this account');
      await this.videosService.assertAthleteDailyLimit(req.user.playerId);
    }
    if (!this.bunny.isConfigured()) {
      throw new ServiceUnavailableException(
        'Bunny Stream not configured — use POST /api/videos/upload instead.',
      );
    }
    /* Per-account cap on upload links (see presign-cap.ts). */
    takePresignSlot(req.user?.sub, req.user?.role);
    const guid = await this.bunny.createVideoObject(String(dto.title || 'Untitled').slice(0, 200));
    const tus = this.bunny.makeTusUpload(guid);
    return { guid, ...tus };
  }

  /**
   * POST /api/videos/bunny-complete
   *
   * Finalize a browser-direct Bunny upload: create the Video DB row pointing at
   * the (now-uploaded) Bunny guid and mark it READY. Mirrors the finalize step
   * of the buffered /upload path. No DB row is created until here, so a failed
   * TUS upload never leaves an orphan row.
   */
  @Post('bunny-complete')
  @Roles('COACH', 'PLAYER')
  @ApiOperation({ summary: 'Finalize a direct Bunny upload into a READY Video row (athletes: own profile only)' })
  async bunnyComplete(
    @Request() req: AuthenticatedRequest,
    @Body()
    dto: { guid: string; playerId: string; title?: string; category?: string; uploadedById?: string },
  ) {
    if (!dto.guid || !BUNNY_GUID.test(dto.guid)) throw new BadRequestException('A valid guid is required');
    if (!dto.playerId) throw new BadRequestException('playerId is required');
    const uploadedById = uploaderFor(req, dto.playerId, dto.uploadedById);
    if (req.user?.role === 'PLAYER' && uploadedById) await this.videosService.assertAthleteDailyLimit(uploadedById);

    const mp4Url = this.bunny.mp4Url(dto.guid);
    const hlsUrl = this.bunny.hlsUrl(dto.guid);
    const video = await this.videosService.create({
      playerId: dto.playerId,
      uploadedById,
      title: dto.title || 'Untitled',
      category: dto.category || 'HITTING',
      originalUrl: mp4Url,
    });
    await this.videosService.updateStatus(video.id, 'READY', hlsUrl);
    return { ...video, status: 'READY', originalUrl: mp4Url, hlsUrl };
  }

  /**
   * POST /api/videos/upload
   *
   * Upload a video file + create the DB record in one step.
   * For dev: saves to local disk.
   * For production: will generate S3 presigned URL instead.
   */
  @Post('upload')
  @Roles('COACH', 'PLAYER')
  @UseInterceptors(FileInterceptor('file', {
    /* 500 MB cap — enough for typical training-day clips at 1080p, small
     * enough to avoid OOMing the container on a runaway upload. The
     * presigned-PUT path (above) is the recommended route for anything
     * larger; that streams direct to S3 and never lands in API memory. */
    limits: { fileSize: 500 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
      /* Accept any of:
       *   1. mimetype starts with `video/` (the happy path — most
       *      browsers attach the right Content-Type on the multipart
       *      part directly).
       *   2. filename ends in a known video extension (`.mp4`,
       *      `.webm`, `.mov`, `.mkv`, `.avi`, `.m4v`, `.ogv`). This
       *      handles the Live-tracker MediaRecorder path: some
       *      browsers strip codec parameters from the blob's MIME
       *      during the File→multipart conversion and the server
       *      receives an empty / generic mimetype (e.g.
       *      `application/octet-stream`), even though the file is a
       *      legitimate `.webm` clip the recorder just produced.
       *
       * Anything that fails BOTH checks is rejected — still blocks
       * the original threat model (executables or images smuggled
       * into the video upload endpoint). The error message echoes
       * the received mimetype so the client can debug malformed
       * uploads quickly. */
      const VIDEO_EXTS = ['.mp4', '.webm', '.mov', '.mkv', '.avi', '.m4v', '.ogv'];
      const mime = (file.mimetype || '').toLowerCase();
      const name = (file.originalname || '').toLowerCase();
      const mimeOk = mime.startsWith('video/');
      const extOk = VIDEO_EXTS.some(ext => name.endsWith(ext));
      if (!mimeOk && !extOk) {
        return cb(
          new BadRequestException(
            `Only video files are allowed (got mimetype="${file.mimetype || '(none)'}", filename="${file.originalname || '(none)'}")`,
          ),
          false,
        );
      }
      cb(null, true);
    },
  }))
  @ApiOperation({ summary: 'Upload a video file (athletes: own profile only; 500MB max, video/* only)' })
  @ApiConsumes('multipart/form-data')
  async uploadVideo(
    @Request() req: AuthenticatedRequest,
    @UploadedFile() file: any,
    @Query('playerId') playerId: string,
    @Query('title') title: string,
    @Query('category') category?: string,
    @Query('uploadedById') uploadedById?: string,
  ) {
    if (!file) throw new BadRequestException('No video file provided');
    if (!playerId) throw new BadRequestException('playerId is required');
    const uploader = uploaderFor(req, playerId, uploadedById);
    if (req.user?.role === 'PLAYER' && uploader) await this.videosService.assertAthleteDailyLimit(uploader);

    const ext = path.extname(file.originalname) || '.mp4';
    const filename = `${uuid()}${ext}`;

    /* Storage routing — same pattern as the drill upload. STORAGE_DRIVER=s3
     * uploads to the configured bucket (and the URL points at CloudFront
     * via CDN_BASE_URL); otherwise writes to local disk for dev. The
     * presigned-PUT path on this controller is still the recommended
     * route for large client-side uploads — this server-side path is
     * here for legacy clients and small files. */
    const driver = process.env.STORAGE_DRIVER || 'local';
    const videoTitle = title || file.originalname.replace(/\.[^.]+$/, '');
    let originalUrl: string;
    let hlsUrl: string | undefined;

    if (driver === 'bunny' && this.bunny.isConfigured()) {
      /* Bunny Stream — auto-transcodes to MP4/HLS on its side. We store the
         progressive MP4 (for the custom player) as originalUrl and the HLS
         manifest as hlsUrl. Transcode is async; the URLs resolve once Bunny
         finishes (fast for short clips), so we still mark READY below. */
      const res = await this.bunny.uploadBuffer(file.buffer, videoTitle);
      originalUrl = res.mp4Url;
      hlsUrl = res.hlsUrl;
    } else if (driver === 's3' && this.s3.isConfigured()) {
      const ym = new Date().toISOString().slice(0, 7);
      const key = `uploads/${ym}/${filename}`;
      await this.s3.putObjectFromBuffer(key, file.buffer, file.mimetype || 'video/mp4');
      originalUrl = this.s3.publicUrlFor(key);
    } else {
      if (!fs.existsSync(UPLOAD_DIR)) {
        fs.mkdirSync(UPLOAD_DIR, { recursive: true });
      }
      const filePath = path.join(UPLOAD_DIR, filename);
      /* Async file write — was `fs.writeFileSync` which blocks the
         Node event loop for the duration of the write. With the new
         adaptive 4K-up-to-240 fps capture giving ~50–60 Mbps bitrates,
         individual clips can be 100–500 MB; a sync write on a clip
         that big stalls EVERY other API call (auth, status pings,
         the parallel video uploads from the same save) for seconds.
         `fs.promises.writeFile` releases the event loop on the I/O
         wait so the other parallel uploads + their auth checks can
         interleave normally. */
      await fs.promises.writeFile(filePath, file.buffer);
      originalUrl = `/api/videos/file/${filename}`;
    }

    const video = await this.videosService.create({
      playerId,
      uploadedById: uploader,
      title: videoTitle,
      category: category || 'HITTING',
      originalUrl,
    });

    // Mark READY (Bunny path also records the HLS manifest URL).
    await this.videosService.updateStatus(video.id, 'READY', hlsUrl);

    return {
      ...video,
      status: 'READY',
      originalUrl,
      hlsUrl,
      fileSize: file.size,
    };
  }

  /**
   * POST /api/videos/upload-file
   *
   * Store a video file and return its URL — WITHOUT creating a Video DB
   * record. Used by the Education → Major League Video library, whose
   * clips live in their own MlbVideo table and just need a playable URL.
   * Same storage routing as /upload (S3 in prod, local disk in dev).
   */
  @Post('upload-file')
  @Roles('COACH')
  @UseInterceptors(FileInterceptor('file', { limits: VIDEO_UPLOAD_LIMITS, fileFilter: videoFileFilter }))
  @ApiOperation({ summary: 'Upload a video file and return its URL only (COACH only, 500MB max)' })
  @ApiConsumes('multipart/form-data')
  async uploadFileOnly(@UploadedFile() file: any) {
    if (!file) throw new BadRequestException('No video file provided');

    const ext = path.extname(file.originalname) || '.mp4';
    const filename = `${uuid()}${ext}`;
    const driver = process.env.STORAGE_DRIVER || 'local';

    if (driver === 'bunny' && this.bunny.isConfigured()) {
      const res = await this.bunny.uploadBuffer(file.buffer, file.originalname || 'Video');
      return { url: res.mp4Url };
    }

    if (driver === 's3' && this.s3.isConfigured()) {
      const ym = new Date().toISOString().slice(0, 7);
      const key = `uploads/${ym}/${filename}`;
      await this.s3.putObjectFromBuffer(key, file.buffer, file.mimetype || 'video/mp4');
      return { url: this.s3.publicUrlFor(key) };
    }

    if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    await fs.promises.writeFile(path.join(UPLOAD_DIR, filename), file.buffer);
    return { url: `/api/videos/file/${filename}` };
  }

  // Video file serving is handled by express.static middleware in main.ts
  // at path /api/videos/file — no controller route needed.

  @Post()
  @Roles('COACH')
  @ApiOperation({ summary: 'Create a video record (metadata only, COACH only)' })
  create(@Body() dto: CreateVideoDto) {
    return this.videosService.create(dto);
  }

  /**
   * GET /api/videos/browse
   *
   * Browse ALL videos with optional filters:
   *   ?playerId=...      — filter to a specific player
   *   &category=HITTING  — filter by category
   *   &gradYears=2026,2027 — filter by player grad year (multi-select)
   *   &from=2026-01-01   — videos uploaded on or after this date
   *   &to=2026-12-31     — videos uploaded on or before this date
   *
   * Returns videos with embedded player info.
   */
  /* Read endpoints require an authenticated user (coach OR player) AND are
     ownership-scoped: coaches see the whole roster, a player may only read
     THEIR OWN videos. assertPlayerOwnership (and browse's self-scoping below)
     enforce this so a player can't pull a peer's clips by guessing ids. */
  @Get('browse')
  @Roles('COACH', 'PLAYER')
  @ApiOperation({ summary: 'Browse videos with filters (own clips for players, roster-wide for coaches)' })
  async browse(
    @Request() req: AuthenticatedRequest,
    @Query('playerId') playerId?: string,
    @Query('category') category?: string,
    @Query('gradYears') gradYears?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    // Players may only browse their OWN clips; coaches see the whole roster.
    // (Without this, a player could pass any ?playerId= to read a peer's
    // videos, or omit it to list the entire academy.)
    let scopedPlayerId = playerId || undefined;
    if (req.user?.role === 'PLAYER') {
      if (!req.user.playerId) return [];
      scopedPlayerId = req.user.playerId;
    }
    const parsedGradYears = gradYears
      ? gradYears.split(',').map(s => parseInt(s.trim(), 10)).filter(n => !isNaN(n))
      : undefined;
    return this.videosService.findAll({
      playerId: scopedPlayerId,
      category: category || undefined,
      gradYears: parsedGradYears?.length ? parsedGradYears : undefined,
      from: from || undefined,
      to: to || undefined,
    });
  }

  @Get('player/:playerId')
  @Roles('COACH', 'PLAYER', 'PARENT')
  @ParentAllowed() // linked parents read (ownership-checked)
  @ApiOperation({ summary: 'Get all videos for a player (auth required)' })
  findByPlayer(
    @Request() req: AuthenticatedRequest,
    @Param('playerId') playerId: string,
    @Query('category') category?: string,
  ) {
    assertPlayerOwnership(req, playerId);
    return this.videosService.findByPlayer(playerId, category);
  }

  @Get(':id')
  @Roles('COACH', 'PLAYER', 'PARENT')
  @ParentAllowed() // linked parents read (ownership-checked)
  @ApiOperation({ summary: 'Get a video with annotations and voice-overs (own video for players)' })
  async findOne(@Request() req: AuthenticatedRequest, @Param('id') id: string) {
    const video = await this.videosService.findOne(id);
    // A player may only open their own video; coaches may open any.
    assertPlayerOwnership(req, video.playerId);
    return video;
  }

  @Delete(':id')
  @Roles('COACH')
  @ApiOperation({ summary: 'Delete a video (COACH only) — annotations + voice-overs cascade' })
  remove(@Param('id') id: string) {
    return this.videosService.remove(id);
  }

  @Patch(':id/status')
  @Roles('COACH')
  @ApiOperation({ summary: 'Update video processing status (COACH only)' })
  updateStatus(
    @Param('id') id: string,
    @Body() body: { status: 'PROCESSING' | 'READY' | 'FAILED'; hlsUrl?: string },
  ) {
    return this.videosService.updateStatus(id, body.status, body.hlsUrl);
  }

  @Post(':id/annotations')
  @Roles('COACH')
  @ApiOperation({ summary: 'Add a drawing annotation to a video (COACH only)' })
  addAnnotation(@Param('id') id: string, @Body() dto: AddAnnotationDto) {
    return this.videosService.addAnnotation({ videoId: id, ...dto });
  }

  @Post(':id/voice-overs')
  @Roles('COACH')
  @ApiOperation({ summary: 'Add a voice-over recording to a video (COACH only)' })
  addVoiceOver(@Param('id') id: string, @Body() dto: AddVoiceOverDto) {
    return this.videosService.addVoiceOver({ videoId: id, ...dto });
  }
}
