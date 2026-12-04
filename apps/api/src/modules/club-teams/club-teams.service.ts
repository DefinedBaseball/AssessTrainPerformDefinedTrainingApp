import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

@Injectable()
export class ClubTeamsService {
  constructor(private prisma: PrismaService) {}

  findAll() {
    return this.prisma.clubTeam.findMany({ orderBy: { name: 'asc' } });
  }

  async findOne(id: string) {
    const team = await this.prisma.clubTeam.findUnique({ where: { id } });
    if (!team) throw new NotFoundException('Club team not found');
    return team;
  }

  create(data: { name: string; logoUrl?: string | null; websiteUrl?: string | null }) {
    return this.prisma.clubTeam.create({ data });
  }

  /* Athletes store their club team as its NAME (Player.clubTeam), so a
     rename is carried to them and a delete clears it from them. */

  async update(id: string, data: { name?: string; logoUrl?: string | null; websiteUrl?: string | null }) {
    const before = await this.findOne(id);
    const newName = typeof data.name === 'string' ? data.name.trim() : undefined;
    const clean = newName !== undefined ? { ...data, name: newName } : data;
    if (!newName || newName === before.name) {
      return { ...(await this.prisma.clubTeam.update({ where: { id }, data: clean })), athletesUpdated: 0 };
    }
    const [team, moved] = await this.prisma.$transaction([
      this.prisma.clubTeam.update({ where: { id }, data: clean }),
      this.prisma.player.updateMany({ where: { clubTeam: before.name }, data: { clubTeam: newName } }),
    ]);
    return { ...team, athletesUpdated: moved.count };
  }

  /** How many athletes are on this club team (shown before a delete). */
  async usage(id: string) {
    const t = await this.findOne(id);
    return { athletes: await this.prisma.player.count({ where: { clubTeam: t.name } }) };
  }

  async remove(id: string) {
    const t = await this.findOne(id);
    const [cleared] = await this.prisma.$transaction([
      this.prisma.player.updateMany({ where: { clubTeam: t.name }, data: { clubTeam: null } }),
      this.prisma.clubTeam.delete({ where: { id } }),
    ]);
    return { ok: true, athletesCleared: cleared.count };
  }
}
