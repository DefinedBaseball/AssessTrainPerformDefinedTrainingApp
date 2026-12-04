import { Controller, Get, Post, Put, Delete, Body, Param, Query, Request } from '@nestjs/common';
import { AnalyticsService, ChartConfigDto } from './analytics.service';
import { ValdService } from '../lifting/vald.service';
import { BunnyService } from '../videos/bunny.service';
import { MailService } from '../mail/mail.service';
import { Roles, assertPlayerOwnership, AuthenticatedRequest, ParentAllowed } from '../auth/jwt.guard';

@Controller('analytics')
export class AnalyticsController {
  constructor(
    private analytics: AnalyticsService,
    private vald: ValdService,
    private bunny: BunnyService,
    private mail: MailService,
  ) {}

  /** Settings -> Integrations "Connections": every data source's status (coaches). */
  @Get('connections')
  @Roles('COACH')
  async connections() {
    const v = await this.vald.connectionStatus().catch(() => null);
    return this.analytics.connections(v, { bunnyConfigured: this.bunny.isConfigured(), mail: this.mail.status() });
  }

  /** Data -> Academy Percentiles: the academy's own age-group percentiles. */
  @Get('academy-percentiles')
  @Roles('COACH')
  academyPercentiles(@Query('window') window?: string) {
    return this.analytics.academyPercentiles(window);
  }

  @Get('columns')
  @Roles('COACH')
  listColumns(@Request() req: AuthenticatedRequest, @Query('for') forWhat?: string) {
    return forWhat === 'builder' ? this.analytics.builderColumns(req.user!) : this.analytics.listColumns(req.user!);
  }

  // ── Data Sets (reference tables) -- coaches only ──

  @Get('datasets')
  @Roles('COACH')
  listDataSets() {
    return this.analytics.listDataSets();
  }

  @Get('datasets/:id')
  @Roles('COACH')
  getDataSet(@Param('id') id: string) {
    return this.analytics.getDataSet(id);
  }

  @Post('datasets')
  @Roles('COACH')
  createDataSet(@Request() req: any, @Body() body: any) {
    return this.analytics.saveDataSet(body, req.user.sub);
  }

  @Put('datasets/:id')
  @Roles('COACH')
  updateDataSet(@Request() req: any, @Param('id') id: string, @Body() body: any) {
    return this.analytics.saveDataSet(body, req.user.sub, id);
  }

  @Delete('datasets/:id')
  @Roles('COACH')
  deleteDataSet(@Param('id') id: string) {
    return this.analytics.deleteDataSet(id);
  }

  @Get('configs')
  @Roles('COACH', 'PLAYER', 'PARENT')
  @ParentAllowed() // linked parents read (ownership-checked)
  listConfigs(@Request() req: any, @Query('section') section?: string) {
    return this.analytics.listConfigs(req.user, section);
  }

  @Post('configs')
  @Roles('COACH')
  create(@Request() req: any, @Body() body: ChartConfigDto) {
    return this.analytics.create(req.user.sub, body);
  }

  @Put('configs/:id')
  @Roles('COACH')
  update(@Request() req: any, @Param('id') id: string, @Body() body: Partial<ChartConfigDto>) {
    return this.analytics.update(id, req.user.sub, body);
  }

  @Delete('configs/:id')
  @Roles('COACH')
  delete(@Request() req: any, @Param('id') id: string) {
    return this.analytics.delete(id, req.user.sub);
  }

  @Get('configs/:id/evaluate/:playerId')
  @Roles('COACH', 'PLAYER', 'PARENT')
  @ParentAllowed() // linked parents read (ownership-checked)
  evaluate(@Request() req: AuthenticatedRequest, @Param('id') id: string, @Param('playerId') playerId: string) {
    // A player may only evaluate a config against their OWN data; coaches any.
    assertPlayerOwnership(req, playerId);
    return this.analytics.evaluate(id, playerId, req.user);
  }

  @Post('preview/:playerId')
  @Roles('COACH')
  preview(@Param('playerId') playerId: string, @Body() body: ChartConfigDto) {
    return this.analytics.preview(body, playerId);
  }
}
