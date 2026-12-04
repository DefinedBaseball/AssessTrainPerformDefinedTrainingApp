import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

type HighSchoolInput = { name?: string; logoUrl?: string | null; websiteUrl?: string | null };

/* Settings -> Teams & Colleges -> High Schools. Athletes keep their school
   as its NAME (Player.highSchool) -- the same as club teams -- so a rename
   is carried to them and a delete clears it from them. The profile's High
   School box suggests from this list but still takes any text. */
@Injectable()
export class HighSchoolsService {
  constructor(private prisma: PrismaService) {}

  findAll() {
    return this.prisma.highSchool.findMany({ orderBy: { name: 'asc' } });
  }

  async findOne(id: string) {
    const school = await this.prisma.highSchool.findUnique({ where: { id } });
    if (!school) throw new NotFoundException('High school not found');
    return school;
  }

  private clean(data: HighSchoolInput) {
    const out: HighSchoolInput = {};
    if (typeof data.name === 'string') out.name = data.name.trim().slice(0, 120);
    if (data.logoUrl !== undefined) out.logoUrl = data.logoUrl || null;
    if (data.websiteUrl !== undefined) out.websiteUrl = (data.websiteUrl || '').trim().slice(0, 500) || null;
    return out;
  }

  async create(data: HighSchoolInput) {
    const clean = this.clean(data);
    if (!clean.name) throw new BadRequestException('Name is required');
    const exists = await this.prisma.highSchool.findUnique({ where: { name: clean.name } });
    if (exists) throw new ConflictException(`"${clean.name}" is already on the list`);
    return this.prisma.highSchool.create({ data: { ...clean, name: clean.name } });
  }

  async update(id: string, data: HighSchoolInput) {
    const before = await this.findOne(id);
    const clean = this.clean(data);
    if (clean.name === '') throw new BadRequestException('Name is required');
    if (!clean.name || clean.name === before.name) {
      return { ...(await this.prisma.highSchool.update({ where: { id }, data: clean })), athletesUpdated: 0 };
    }
    const clash = await this.prisma.highSchool.findUnique({ where: { name: clean.name } });
    if (clash) throw new ConflictException(`"${clean.name}" is already on the list`);
    const [school, moved] = await this.prisma.$transaction([
      this.prisma.highSchool.update({ where: { id }, data: clean }),
      this.prisma.player.updateMany({ where: { highSchool: before.name }, data: { highSchool: clean.name } }),
    ]);
    return { ...school, athletesUpdated: moved.count };
  }

  /** How many athletes list this school (shown before a delete). */
  async usage(id: string) {
    const s = await this.findOne(id);
    return { athletes: await this.prisma.player.count({ where: { highSchool: s.name } }) };
  }

  async remove(id: string) {
    const s = await this.findOne(id);
    const [cleared] = await this.prisma.$transaction([
      this.prisma.player.updateMany({ where: { highSchool: s.name }, data: { highSchool: null } }),
      this.prisma.highSchool.delete({ where: { id } }),
    ]);
    return { ok: true, athletesCleared: cleared.count };
  }

  /** Put every school athletes already have on their profiles onto the
   *  list (exact names; nothing on a profile changes). */
  async addFromAthletes() {
    const rows = await this.prisma.player.findMany({
      where: { highSchool: { not: null } },
      select: { highSchool: true },
      distinct: ['highSchool'],
    });
    const have = new Set((await this.prisma.highSchool.findMany({ select: { name: true } })).map((h) => h.name));
    const names = [...new Set(rows.map((r) => (r.highSchool || '').trim()).filter((n) => n && n.length <= 120))]
      .filter((n) => !have.has(n));
    let added = 0;
    for (const name of names) {
      /* Only add names stored exactly (an untrimmed profile value would not
         match the list entry, so a later rename couldn't carry to it). */
      if (!rows.some((r) => r.highSchool === name)) continue;
      try {
        await this.prisma.highSchool.create({ data: { name } });
        added++;
      } catch {
        /* added by someone else meanwhile */
      }
    }
    return { added };
  }
}
