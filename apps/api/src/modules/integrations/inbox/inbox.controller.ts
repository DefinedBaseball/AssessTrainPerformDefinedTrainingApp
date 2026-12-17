import {
  BadRequestException, Body, Controller, Get, Headers, HttpCode, Param, Post, Req, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AdminOnly, AuthenticatedRequest, Public, Roles } from '../../auth/jwt.guard';
import { InboxService } from './inbox.service';

/* ─────────────────────────────────────────────────────────────────────────
   /api/integrations/inbox -- emailed TrackMan reports (see inbox.service.ts).

   Every path has three segments after /integrations, so none can be taken
   for the partner route POST /integrations/:provider/:kind.
   ───────────────────────────────────────────────────────────────────────── */
@ApiTags('integrations')
@Controller('integrations/inbox')
export class InboxController {
  constructor(private inbox: InboxService) {}

  /** Resend → us. No login: the Svix signature (RESEND_INBOUND_SECRET) is checked on the raw body. */
  @Post('webhook/resend')
  @Public()
  @HttpCode(200)
  @Throttle({ short: { limit: 60, ttl: 60_000 } })
  @ApiOperation({ summary: 'Resend "email.received" webhook (signed)' })
  webhook(@Req() req: { rawBody?: Buffer }, @Headers() headers: Record<string, string | undefined>) {
    return this.inbox.receiveWebhook(req.rawBody, headers);
  }

  @Get()
  @ApiBearerAuth()
  @Roles('COACH')
  @AdminOnly()
  @ApiOperation({ summary: 'Inbox set-up, allowed senders and recent emails (admin)' })
  overview() {
    return this.inbox.overview();
  }

  @Post(':id/link')
  @ApiBearerAuth()
  @Roles('COACH')
  @AdminOnly()
  @ApiOperation({ summary: 'This name on TrackMan reports = this athlete (a video: this video is theirs); retries waiting emails (admin)' })
  link(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() dto: { playerId?: string }) {
    if (!dto?.playerId) throw new BadRequestException('Pick an athlete');
    return this.inbox.link(id, dto.playerId, req.user!.sub);
  }

  @Post(':id/allow-sender')
  @ApiBearerAuth()
  @Roles('COACH')
  @AdminOnly()
  @ApiOperation({ summary: "Allow this email's sender from now on, and place it (admin)" })
  allowSender(@Param('id') id: string) {
    return this.inbox.allowSender(id);
  }

  @Post(':id/process')
  @ApiBearerAuth()
  @Roles('COACH')
  @AdminOnly()
  @ApiOperation({ summary: 'Process an email again (admin)' })
  processAgain(@Param('id') id: string) {
    return this.inbox.processAgain(id);
  }

  @Post('senders/remove')
  @ApiBearerAuth()
  @Roles('COACH')
  @AdminOnly()
  @ApiOperation({ summary: 'Stop allowing an extra sender (admin)' })
  removeSender(@Body() dto: { email?: string }) {
    if (!dto?.email) throw new BadRequestException('Which sender?');
    return this.inbox.removeSender(dto.email);
  }

  @Post('test/upload')
  @ApiBearerAuth()
  @Roles('COACH')
  @AdminOnly()
  @Throttle({ short: { limit: 20, ttl: 600_000 } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 50 * 1024 * 1024 } }))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Try the inbox with a PDF or a TrackMan video, as if this admin emailed it (admin)' })
  testUpload(@Req() req: AuthenticatedRequest, @UploadedFile() file: any) {
    return this.inbox.testUpload({ sub: req.user!.sub, email: req.user!.email }, file);
  }
}
