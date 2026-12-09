import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { MN_HIGH_SCHOOLS } from './mn-high-schools.data';

type HighSchoolInput = {
  name?: string;
  logoUrl?: string | null;
  websiteUrl?: string | null;
  conference?: string | null;
  conference2?: string | null;
  city?: string | null;
};

/** Loose key for matching spellings of one school: "Rockford High School",
 *  "Rockford HS" and "rockford" all give "rockford"; "Saint" = "St."; a
 *  trailing "Area" is ignored ("Blue Earth" = "Blue Earth Area"). */
export function schoolKey(name: string): string {
  return ` ${name.toLowerCase()} `
    .replace(/&/g, ' and ')
    .replace(/\bsaint\b/g, 'st')
    .replace(/\bst\./g, 'st ')
    .replace(/\b(senior high school|high school|senior high|sr\.? high|secondary school)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/ (hs|h s|sr hs) /g, ' ')
    .replace(/ area $/, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

const AMBIGUOUS = '\u0000';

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
    for (const k of ['conference', 'conference2', 'city'] as const) {
      if (data[k] !== undefined) out[k] = (data[k] || '').trim().slice(0, 80) || null;
    }
    if (out.conference2 && out.conference2 === (out.conference ?? undefined)) out.conference2 = null;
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

  /** Names, conferences and logos for the sign-up and inquiry pages, which
   *  load with no account. Uploaded (data:) logos are left off -- they can
   *  be large and those pages only need the list's own icons. */
  async publicList() {
    const rows = await this.prisma.highSchool.findMany({
      orderBy: { name: 'asc' },
      select: { name: true, conference: true, conference2: true, city: true, logoUrl: true },
    });
    return rows.map((r) => ({ ...r, logoUrl: r.logoUrl && !r.logoUrl.startsWith('data:') ? r.logoUrl : null }));
  }

  /** Settings -> "Add Minnesota schools": put the GoBound list (+ the MSHSL
   *  member schools it misses, without a conference) on. A school
   *  already on the list (same name, or the same school spelled another way)
   *  keeps its name and anything a coach set; only empty conference / city /
   *  logo fields are filled. Safe to run again. */
  async importMinnesota() {
    const existing = await this.prisma.highSchool.findMany();
    const byName = new Map(existing.map((e) => [e.name, e]));
    const byKey = new Map<string, (typeof existing)[number]>();
    for (const e of existing) if (!byKey.has(schoolKey(e.name))) byKey.set(schoolKey(e.name), e);
    let added = 0;
    let updated = 0;
    const matched: { list: string; yours: string }[] = [];
    for (const s of MN_HIGH_SCHOOLS) {
      const hit = byName.get(s.name) ?? byKey.get(schoolKey(s.name));
      if (hit) {
        const data: HighSchoolInput = {};
        const conf = hit.conference || s.conference;
        if (!hit.conference && s.conference) data.conference = s.conference;
        if (!hit.conference2 && s.conference2 && s.conference2 !== conf) data.conference2 = s.conference2;
        if (!hit.city && s.city) data.city = s.city;
        if (!hit.logoUrl && s.logoUrl) data.logoUrl = s.logoUrl;
        if (Object.keys(data).length) {
          await this.prisma.highSchool.update({ where: { id: hit.id }, data });
          updated++;
        }
        if (hit.name !== s.name) matched.push({ list: s.name, yours: hit.name });
        continue;
      }
      try {
        await this.prisma.highSchool.create({
          data: { name: s.name, city: s.city, conference: s.conference, conference2: s.conference2, logoUrl: s.logoUrl },
        });
        added++;
      } catch {
        /* added by someone else meanwhile */
      }
    }
    return { added, updated, matched, total: MN_HIGH_SCHOOLS.length };
  }

  /** Athletes whose school is typed differently from a list school
   *  ("Rockford High School" vs "Rockford"). Nothing changes here. */
  async athleteMatches() {
    const schools = await this.prisma.highSchool.findMany({ select: { name: true } });
    const listNames = new Set(schools.map((s) => s.name));
    const byKey = new Map<string, string>();
    for (const s of schools) {
      const k = schoolKey(s.name);
      byKey.set(k, byKey.has(k) ? AMBIGUOUS : s.name);
    }
    const rows = await this.prisma.player.groupBy({
      by: ['highSchool'],
      where: { highSchool: { not: null } },
      _count: { _all: true },
    });
    const changes: { from: string; to: string; athletes: number }[] = [];
    for (const r of rows) {
      const from = r.highSchool || '';
      if (!from.trim() || listNames.has(from)) continue;
      const to = byKey.get(schoolKey(from));
      if (to && to !== AMBIGUOUS) changes.push({ from, to, athletes: r._count._all });
    }
    changes.sort((a, b) => a.to.localeCompare(b.to));
    return { changes };
  }

  /** Switch those athletes to the list's spelling (worked out again here,
   *  not taken from the browser). */
  async applyAthleteMatches() {
    const { changes } = await this.athleteMatches();
    let athletesUpdated = 0;
    for (const c of changes) {
      const r = await this.prisma.player.updateMany({ where: { highSchool: c.from }, data: { highSchool: c.to } });
      athletesUpdated += r.count;
    }
    return { athletesUpdated, spellings: changes.length };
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
