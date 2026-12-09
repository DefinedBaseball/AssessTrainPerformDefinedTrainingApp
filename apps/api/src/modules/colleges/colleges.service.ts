import { Injectable, NotFoundException } from '@nestjs/common';
import type { College } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { NCAA_COLLEGES, type NcaaCollege } from './ncaa-colleges.data';

type CollegeInput = {
  name?: string;
  logoUrl?: string | null;
  websiteUrl?: string | null;
  division?: string | null;
  conference?: string | null;
  city?: string | null;
  state?: string | null;
  shortName?: string | null;
  baseball?: boolean | null;
};

/** Loose key for one college spelled two ways: case, "Saint" = "St.", "&" =
 *  "and", punctuation, a leading "The" and a "(Minnesota)"-style note are
 *  ignored. "University of Northwestern-St. Paul" = "University of
 *  Northwestern - St. Paul"; "Concordia College" != "Concordia University". */
export function collegeKey(name: string): string {
  return ` ${name.toLowerCase()} `
    .replace(/&/g, ' and ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\bsaint\b/g, 'st')
    .replace(/\bst\./g, 'st ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/^ the /, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export interface NcaaImportPlan {
  /** National schools not on the list yet. */
  add: number;
  /** Schools already on the list that get the national division / conference. */
  update: number;
  /** Ones whose name changes to the national spelling (athletes follow). */
  renamed: { from: string; to: string; athletes: number }[];
  /** Yours that look like a national school but couldn't be matched safely. */
  unsure: { name: string; why: string }[];
  /** Yours that aren't NCAA schools (JUCO, NAIA...): left exactly as they are. */
  kept: number;
  total: number;
}

/* A logo uploaded in Settings is stored on the record as a base64 data URL.
   Sent inline, every logo rode along in the college list that loads with
   every athlete profile (~60 KB each, so 40 logos = ~2.4 MB a profile).
   The list now carries a short versioned link instead, and the image is
   served (and cached by the browser) from GET /colleges/:id/logo. Logos
   given as a plain web address are passed through unchanged. */
const DATA_URL = /^data:(image\/(?:png|jpe?g|webp|gif|svg\+xml));base64,([A-Za-z0-9+/=\s]+)$/i;

@Injectable()
export class CollegesService {
  constructor(private prisma: PrismaService) {}

  /** Path the app uses for a stored logo (version = last edit, so a new
   *  logo is a new URL and the long browser cache never goes stale). */
  private logoPath(c: Pick<College, 'id' | 'updatedAt'>): string {
    return `/api/colleges/${c.id}/logo?v=${c.updatedAt.getTime()}`;
  }

  private present(c: College): College {
    return c.logoUrl && DATA_URL.test(c.logoUrl) ? { ...c, logoUrl: this.logoPath(c) } : c;
  }

  /** Settings' edit form sends the logo field back as it received it -- our
   *  own link -- when the coach didn't change it: keep the stored image. */
  private withoutEchoedLogo<T extends { logoUrl?: string | null }>(data: T): T {
    if (typeof data.logoUrl === 'string' && data.logoUrl.startsWith('/api/colleges/')) {
      const rest = { ...data };
      delete rest.logoUrl;
      return rest;
    }
    return data;
  }

  async findAll() {
    const rows = await this.prisma.college.findMany({ orderBy: { name: 'asc' } });
    return rows.map((c) => this.present(c));
  }

  async findOne(id: string) {
    const college = await this.prisma.college.findUnique({ where: { id } });
    if (!college) throw new NotFoundException('College not found');
    return this.present(college);
  }

  /** The stored logo image itself, for GET /colleges/:id/logo. */
  async getLogo(id: string): Promise<{ mime: string; data: Buffer }> {
    const college = await this.prisma.college.findUnique({ where: { id }, select: { logoUrl: true } });
    const m = college?.logoUrl?.match(DATA_URL);
    if (!m) throw new NotFoundException('No logo');
    return { mime: m[1].toLowerCase().replace('image/jpg', 'image/jpeg'), data: Buffer.from(m[2].replace(/\s+/g, ''), 'base64') };
  }

  /** Only the columns a college has, trimmed (the DTOs are not whitelisted). */
  private clean(data: CollegeInput): CollegeInput {
    const out: CollegeInput = {};
    if (typeof data.name === 'string') out.name = data.name.trim().slice(0, 150);
    if (data.logoUrl !== undefined) out.logoUrl = data.logoUrl || null;
    if (data.websiteUrl !== undefined) out.websiteUrl = (data.websiteUrl || '').trim().slice(0, 500) || null;
    for (const k of ['division', 'conference', 'city', 'shortName'] as const) {
      if (data[k] !== undefined) out[k] = (data[k] || '').trim().slice(0, 100) || null;
    }
    if (data.state !== undefined) out.state = (data.state || '').trim().toUpperCase().slice(0, 2) || null;
    if (data.baseball !== undefined) out.baseball = typeof data.baseball === 'boolean' ? data.baseball : null;
    return out;
  }

  async create(data: CollegeInput & { name: string }) {
    const clean = this.withoutEchoedLogo(this.clean(data));
    return this.present(await this.prisma.college.create({ data: { ...clean, name: clean.name || data.name } }));
  }

  /** Names, divisions, conferences and logos for the sign-up page, which
   *  loads with no account. An uploaded logo goes out as its (public,
   *  cached) /logo link, never the image itself. */
  async publicList() {
    const rows = await this.prisma.college.findMany({
      orderBy: { name: 'asc' },
      select: {
        id: true, updatedAt: true, name: true, division: true, conference: true, city: true, state: true,
        shortName: true, logoUrl: true,
      },
    });
    return rows.map(({ id, updatedAt, ...r }) => ({
      ...r,
      logoUrl: !r.logoUrl?.startsWith('data:') ? r.logoUrl
        : DATA_URL.test(r.logoUrl) ? this.logoPath({ id, updatedAt }) : null,
    }));
  }

  /* Settings -> Colleges -> "Add NCAA colleges": every NCAA Division I, II
     and III school with its conference, city and logo. It replaces the
     hand-made list: a school already on it is matched (same name, or the
     same school spelled another way), renamed to the national spelling --
     athletes committed to it or playing there follow -- and given the
     national division / conference. Its logo and website are kept if a
     coach set them. Schools that aren't NCAA (JUCO, NAIA) are left alone,
     and nothing is deleted. Safe to run again. */

  private async planNcaa() {
    const existing = await this.prisma.college.findMany({ select: { id: true, name: true, logoUrl: true, websiteUrl: true } });
    const byKey = new Map<string, NcaaCollege[]>();
    const keyAdd = (k: string, s: NcaaCollege) => {
      const list = byKey.get(k);
      if (!list) byKey.set(k, [s]);
      else if (!list.includes(s)) list.push(s);
    };
    for (const s of NCAA_COLLEGES) {
      keyAdd(collegeKey(s.name), s);
      if (s.official) keyAdd(collegeKey(s.official), s);
      for (const a of s.aka ?? []) keyAdd(collegeKey(a), s);
    }
    const byName = new Map(NCAA_COLLEGES.map((s) => [s.name, s]));
    const taken = new Map<NcaaCollege, (typeof existing)[number]>();
    const unsure: NcaaImportPlan['unsure'] = [];
    /* Exact names first, so "Bethel University (Minnesota)" already on the
       list claims its school before a looser "Bethel University" could. */
    const ordered = [...existing].sort((a, b) => Number(!byName.has(a.name)) - Number(!byName.has(b.name)));
    for (const e of ordered) {
      let hit = byName.get(e.name);
      if (!hit) {
        const cands = byKey.get(collegeKey(e.name)) ?? [];
        /* Same spelling in two states: the academy's own state decides,
           otherwise leave it for a coach. */
        const mn = cands.filter((c) => c.state === 'MN');
        hit = cands.length === 1 ? cands[0] : mn.length === 1 ? mn[0] : undefined;
        if (!hit && cands.length > 1) unsure.push({ name: e.name, why: `could be ${cands.map((c) => c.name).join(' or ')}` });
      }
      if (!hit) continue;
      if (taken.has(hit)) {
        unsure.push({ name: e.name, why: `"${taken.get(hit)!.name}" is already matched to ${hit.name}` });
        continue;
      }
      taken.set(hit, e);
    }
    const names = new Set(existing.map((e) => e.name));
    const renames: { id: string; from: string; to: string }[] = [];
    for (const [s, e] of taken) {
      if (e.name === s.name) continue;
      if (names.has(s.name)) {
        unsure.push({ name: e.name, why: `"${s.name}" is also on the list` });
        taken.delete(s);
        continue;
      }
      renames.push({ id: e.id, from: e.name, to: s.name });
    }
    return { existing, taken, renames, unsure };
  }

  private async athletesAt(names: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (!names.length) return out;
    const rows = await this.prisma.player.findMany({
      where: { OR: [{ collegeCommit: { in: names } }, { college: { in: names } }] },
      select: { collegeCommit: true, college: true },
    });
    for (const r of rows) {
      for (const n of new Set([r.collegeCommit, r.college])) if (n && names.includes(n)) out.set(n, (out.get(n) ?? 0) + 1);
    }
    return out;
  }

  /** What "Add NCAA colleges" would do (nothing changes). */
  async previewNcaa(plan?: Awaited<ReturnType<CollegesService['planNcaa']>>): Promise<NcaaImportPlan> {
    const { existing, taken, renames, unsure } = plan ?? (await this.planNcaa());
    const counts = await this.athletesAt(renames.map((r) => r.from));
    return {
      add: NCAA_COLLEGES.length - taken.size,
      update: taken.size,
      renamed: renames.map((r) => ({ from: r.from, to: r.to, athletes: counts.get(r.from) ?? 0 })),
      unsure,
      kept: existing.length - taken.size,
      total: NCAA_COLLEGES.length,
    };
  }

  async importNcaa(): Promise<NcaaImportPlan & { added: number; updated: number }> {
    const p = await this.planNcaa();
    const plan = await this.previewNcaa(p);
    const { taken, renames } = p;
    const renameOf = new Map(renames.map((r) => [r.id, r.to]));
    let updated = 0;
    for (const [s, e] of taken) {
      const data: CollegeInput = {
        division: s.division, conference: s.conference, city: s.city, state: s.state,
        shortName: s.shortName, baseball: s.baseball,
      };
      if (!e.logoUrl && s.logoUrl) data.logoUrl = s.logoUrl;
      if (!e.websiteUrl && s.websiteUrl) data.websiteUrl = s.websiteUrl;
      const to = renameOf.get(e.id);
      if (to) {
        data.name = to;
        await this.prisma.$transaction([
          this.prisma.college.update({ where: { id: e.id }, data }),
          this.prisma.player.updateMany({ where: { collegeCommit: e.name }, data: { collegeCommit: to } }),
          this.prisma.player.updateMany({ where: { college: e.name }, data: { college: to } }),
        ]);
      } else {
        await this.prisma.college.update({ where: { id: e.id }, data });
      }
      updated++;
    }
    let added = 0;
    for (const s of NCAA_COLLEGES) {
      if (taken.has(s)) continue;
      try {
        await this.prisma.college.create({
          data: {
            name: s.name, division: s.division, conference: s.conference, city: s.city, state: s.state,
            shortName: s.shortName, baseball: s.baseball, logoUrl: s.logoUrl, websiteUrl: s.websiteUrl,
          },
        });
        added++;
      } catch {
        /* added by someone else meanwhile */
      }
    }
    return { ...plan, added, updated };
  }

  /* Athletes store their commitment as the college's NAME (Player.collegeCommit),
     so a rename is carried to every athlete committed to it, and a delete
     clears it from them -- otherwise profiles keep a name that is no longer
     on the list (and lose the logo / leaderboard label). */

  async update(id: string, data: CollegeInput) {
    const before = await this.prisma.college.findUnique({ where: { id }, select: { name: true } });
    if (!before) throw new NotFoundException('College not found');
    const clean = this.withoutEchoedLogo(this.clean(data));
    const newName = typeof clean.name === 'string' ? clean.name.trim() : undefined;
    if (newName !== undefined) clean.name = newName;
    if (!newName || newName === before.name) {
      return { ...this.present(await this.prisma.college.update({ where: { id }, data: clean })), athletesUpdated: 0 };
    }
    /* The College box (where they play now) picks from this list too, so
       it follows a rename the same way. */
    const athletes = await this.prisma.player.count({ where: { OR: [{ collegeCommit: before.name }, { college: before.name }] } });
    const [college] = await this.prisma.$transaction([
      this.prisma.college.update({ where: { id }, data: clean }),
      this.prisma.player.updateMany({ where: { collegeCommit: before.name }, data: { collegeCommit: newName } }),
      this.prisma.player.updateMany({ where: { college: before.name }, data: { college: newName } }),
    ]);
    return { ...this.present(college), athletesUpdated: athletes };
  }

  /** How many athletes list this college as their commitment (the delete
   *  confirm says so before anything is removed). */
  async usage(id: string) {
    const c = await this.prisma.college.findUnique({ where: { id }, select: { name: true } });
    if (!c) throw new NotFoundException('College not found');
    return { athletes: await this.prisma.player.count({ where: { collegeCommit: c.name } }) };
  }

  async remove(id: string) {
    const c = await this.prisma.college.findUnique({ where: { id }, select: { name: true } });
    if (!c) throw new NotFoundException('College not found');
    const [cleared] = await this.prisma.$transaction([
      this.prisma.player.updateMany({ where: { collegeCommit: c.name }, data: { collegeCommit: null } }),
      this.prisma.college.delete({ where: { id } }),
    ]);
    return { ok: true, athletesCleared: cleared.count };
  }
}
