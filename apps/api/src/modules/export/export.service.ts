import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

/* Settings → Academy → Export all data (admins).

   The browser pulls each table a page at a time and builds the download
   itself (.xlsx or .json), so a large academy never has to fit in the
   API's memory at once.

   Left out on purpose: passwords, sign-in / reset tokens, partner API key
   hashes, private messages and bell notifications, raw files (photos,
   uploaded PDFs / documents, emailed attachments, partner payloads) and
   app settings. Uploaded logos are listed as "(uploaded image)". */

interface TableDef {
  key: string;
  label: string;
  /** Prisma delegate name. */
  model: string;
  /** Fields never exported from this table. */
  omit?: string[];
  /** Stable order for paging (defaults to id). */
  orderBy?: Record<string, 'asc'>[];
  /** Explicit field list (tables that hold secrets next to useful data). */
  select?: Record<string, true>;
  where?: Record<string, unknown>;
}

const TASK_ORDER: Record<string, 'asc'>[] = [{ taskId: 'asc' }, { userId: 'asc' }];

export const EXPORT_TABLES: TableDef[] = [
  { key: 'athletes', label: 'Athletes', model: 'player' },
  {
    key: 'accounts', label: 'Accounts', model: 'user',
    select: {
      id: true, email: true, name: true, role: true, coachLevel: true, status: true, phone: true, position: true,
      isPrimaryAdmin: true, createdAt: true, lastLoginAt: true, invitedAt: true,
    },
  },
  { key: 'parents', label: 'Parents', model: 'parent' },
  { key: 'parentLinks', label: 'Parent links', model: 'parentLink' },
  { key: 'reports', label: 'Reports', model: 'report' },
  { key: 'metrics', label: 'Metrics', model: 'metric' },
  { key: 'videos', label: 'Videos', model: 'video' },
  { key: 'annotations', label: 'Video annotations', model: 'annotation' },
  { key: 'voiceOvers', label: 'Voice-overs', model: 'voiceOver' },
  { key: 'checkIns', label: 'Check-ins', model: 'drillCheckIn' },
  { key: 'journalEntries', label: 'Journal entries', model: 'journalEntry' },
  { key: 'journalQuestions', label: 'Journal questions', model: 'journalQuestion' },
  { key: 'weights', label: 'Weight history', model: 'weightEntry' },
  { key: 'calendar', label: 'Training calendar', model: 'scheduledDrill' },
  { key: 'workoutNotes', label: 'Workout notes', model: 'workoutNote' },
  { key: 'drills', label: 'Drill library', model: 'drill' },
  { key: 'scheduleTemplates', label: 'Schedule templates', model: 'scheduleTemplate' },
  { key: 'programs', label: 'Training programs', model: 'trainingProgram' },
  { key: 'programDays', label: 'Program days', model: 'trainingDay' },
  { key: 'programExercises', label: 'Program exercises', model: 'trainingExercise' },
  { key: 'liftingTests', label: 'Lifting tests', model: 'liftingTest' },
  { key: 'games', label: 'Game reports', model: 'gameReport' },
  { key: 'liveSessions', label: 'Live sessions', model: 'liveSession' },
  { key: 'atBats', label: 'At-bats', model: 'atBat' },
  { key: 'pitches', label: 'Live pitches', model: 'pitch' },
  { key: 'trainingClips', label: 'Training clips', model: 'trainingClip' },
  { key: 'hittraxCaptures', label: 'HitTrax captures', model: 'hitTraxCapture' },
  { key: 'hittraxCapturePitches', label: 'HitTrax capture pitches', model: 'hitTraxCapturePitch' },
  { key: 'movePaths', label: 'MOVE throw paths', model: 'movePath', orderBy: [{ catchId: 'asc' }] },
  { key: 'integrationLinks', label: 'Partner athlete links', model: 'integrationAthleteLink' },
  { key: 'integrationDeliveries', label: 'Partner deliveries', model: 'integrationDelivery', omit: ['payload'] },
  { key: 'inboundEmails', label: 'Emailed TrackMan reports', model: 'inboundEmail', omit: ['fileData'] },
  { key: 'fileUploads', label: 'Uploaded data files', model: 'csvUpload' },
  { key: 'inquiries', label: 'Inquiries', model: 'inquiry' },
  { key: 'posts', label: 'Dashboard posts', model: 'post' },
  { key: 'coachTasks', label: 'Coach to-dos', model: 'coachTask' },
  { key: 'coachTaskAssignees', label: 'Coach to-do assignees', model: 'coachTaskAssignee', orderBy: TASK_ORDER },
  { key: 'coachTaskCompletions', label: 'Coach to-do completions', model: 'coachTaskCompletion', orderBy: TASK_ORDER },
  { key: 'colleges', label: 'Colleges', model: 'college' },
  { key: 'clubTeams', label: 'Club teams', model: 'clubTeam' },
  { key: 'highSchools', label: 'High schools', model: 'highSchool' },
  { key: 'eduClasses', label: 'Education classes', model: 'eduClass' },
  { key: 'eduDocuments', label: 'Education documents', model: 'eduDocument', omit: ['data'] },
  { key: 'mlbPlayers', label: 'MLB comparison players', model: 'mlbPlayer' },
  { key: 'mlbVideos', label: 'MLB comparison videos', model: 'mlbVideo' },
  { key: 'studies', label: 'Data studies', model: 'study' },
  { key: 'dataSets', label: 'Data sets', model: 'dataSet' },
  { key: 'charts', label: 'Saved charts', model: 'chartConfig' },
  { key: 'registrationInvites', label: 'Sign-up invites', model: 'registrationInvite' },
  { key: 'parentInvites', label: 'Parent invites', model: 'parentInvite' },
  { key: 'parentLinkRequests', label: 'Parent link requests', model: 'parentLinkRequest' },
];

/** Never exported, whichever table they turn up in. */
const ALWAYS_OMIT = new Set(['password', 'tokenHash', 'keyHash', 'secret', 'sessionsValidAfter']);

const MAX_TAKE = 2000;

@Injectable()
export class ExportService {
  constructor(private prisma: PrismaService) {}

  private delegate(def: TableDef): any {
    const d = (this.prisma as unknown as Record<string, unknown>)[def.model];
    if (!d) throw new NotFoundException(`Unknown table ${def.key}`);
    return d;
  }

  async tables() {
    const out: { key: string; label: string; count: number }[] = [];
    for (const def of EXPORT_TABLES) {
      try {
        out.push({ key: def.key, label: def.label, count: await this.delegate(def).count({ where: def.where }) });
      } catch {
        /* A table this database doesn't have yet: skip it. */
      }
    }
    return out;
  }

  async page(key: string, skipRaw: unknown, takeRaw: unknown) {
    const def = EXPORT_TABLES.find((t) => t.key === key);
    if (!def) throw new NotFoundException('Unknown table');
    const skip = Math.max(0, Math.floor(Number(skipRaw) || 0));
    const take = Math.min(MAX_TAKE, Math.max(1, Math.floor(Number(takeRaw) || MAX_TAKE)));
    if (!Number.isFinite(skip)) throw new BadRequestException('Bad page');
    const omit = new Set([...(def.omit ?? []), ...ALWAYS_OMIT]);
    const rows: Record<string, unknown>[] = await this.delegate(def).findMany({
      where: def.where,
      ...(def.select ? { select: def.select } : {}),
      orderBy: def.orderBy ?? [{ id: 'asc' }],
      skip,
      take,
    });
    const clean = rows.map((r) => {
      const o: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(r)) {
        if (omit.has(k)) continue;
        if (typeof v === 'string' && v.startsWith('data:')) o[k] = '(uploaded image)';
        else if (typeof v === 'bigint') o[k] = v.toString();
        else if (v && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v) && 'byteLength' in (v as object)) continue; // bytes
        else o[k] = v;
      }
      return o;
    });
    return { key: def.key, label: def.label, skip, rows: clean, done: rows.length < take };
  }
}
