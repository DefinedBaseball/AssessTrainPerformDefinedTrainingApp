import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { HighSchoolsService } from './high-schools.service';
import { Roles } from '../auth/jwt.guard';

class HighSchoolUpsertDto {
  name!: string;
  logoUrl?: string | null;
  websiteUrl?: string | null;
}

class HighSchoolPatchDto {
  name?: string;
  logoUrl?: string | null;
  websiteUrl?: string | null;
}

@ApiTags('high-schools')
@ApiBearerAuth()
@Controller('high-schools')
export class HighSchoolsController {
  constructor(private svc: HighSchoolsService) {}

  @Get()
  @ApiOperation({ summary: 'List all high schools' })
  findAll() {
    return this.svc.findAll();
  }

  @Post()
  @Roles('COACH')
  @ApiOperation({ summary: 'Add a high school (COACH only)' })
  create(@Body() dto: HighSchoolUpsertDto) {
    return this.svc.create(dto);
  }

  @Post('from-athletes')
  @Roles('COACH')
  @ApiOperation({ summary: "Add every school already on athletes' profiles (COACH only)" })
  addFromAthletes() {
    return this.svc.addFromAthletes();
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.svc.findOne(id);
  }

  @Patch(':id')
  @Roles('COACH')
  @ApiOperation({ summary: 'Update a high school (COACH only); a rename carries to athletes' })
  update(@Param('id') id: string, @Body() dto: HighSchoolPatchDto) {
    return this.svc.update(id, dto);
  }

  @Get(':id/usage')
  @Roles('COACH')
  @ApiOperation({ summary: 'How many athletes list this high school (COACH only)' })
  usage(@Param('id') id: string) {
    return this.svc.usage(id);
  }

  @Delete(':id')
  @Roles('COACH')
  @ApiOperation({ summary: 'Delete a high school (COACH only); clears it from athletes' })
  remove(@Param('id') id: string) {
    return this.svc.remove(id);
  }
}
