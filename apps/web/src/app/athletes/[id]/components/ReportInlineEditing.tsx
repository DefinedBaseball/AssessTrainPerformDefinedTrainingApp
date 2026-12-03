'use client';

/* In-tab report editing pieces.

   A report is created empty (type + name) and then filled in place on its
   tab rather than inside the report modal:
     - ReportFilesButton      header button that opens the CSV upload window
     - ReportVideoUploadButton Video-section button -> Record video (the
                              app's 1080p recorder) or Choose files -> the
                              background upload queue
     - SaveBar                dirty / saving / saved / error + Save button
     - CoachNotesInline       the private Coach Notes block (coach-only), with
                              a Coach Notes | Personal Notes switch -- Personal
                              Notes shows the athlete's journal for this area

   Every save here goes through api.mergeReportContent, which merges on the
   server. A whole-content write from the browser could overwrite a change
   that landed after the page loaded -- most likely a video attaching while
   the coach was typing notes. */

import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as api from '@/lib/api';
import { rem } from '@/lib/rem';
import { useAuth } from '@/lib/auth-context';
import { useUploadQueue } from '@/lib/upload-queue';
import { useParams } from 'next/navigation';
import { JournalEntryList } from '@/components/journal/JournalEntryList';
import journalStyles from '@/components/journal/Journal.module.css';
import type { ReportSummary } from '@/components/assessment/ReportSelector';
import { NoteBlock } from '../tabs/SwingTab';
import VideoRecorderModal, { canRecordVideo } from '@/components/VideoRecorderModal';

/** Coaches who may write. VIEWER-level coaches are read-only (the API
 *  refuses their writes), so they get no edit controls at all. */
export function useCanEditReports(): boolean {
  const { isCoach, isViewer } = useAuth();
  return isCoach && !isViewer;
}

/** Who sees Upload Video on a report: coaches who can write, and the
 *  athlete on their own profile (the API enforces the same rule). */
export function useCanUploadReportVideo(playerId: string | null | undefined): boolean {
  const { user, isCoach, isViewer } = useAuth();
  if (isCoach) return !isViewer;
  return !!playerId && !!user?.playerId && user.playerId === playerId;
}

/* Chip-sized header control, matching the resting Live Results button and
   the report date chip it sits beside. */
/** Small chip button beside a report's date (Upload / Edit); shared with
 *  the Lifting Report's header buttons so every report header is the same
 *  height. */
export const headerChipStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  padding: '3px 10px',
  borderRadius: 6,
  border: '1px solid var(--border-light)',
  background: 'var(--bubble-chrome-bg)',
  color: 'var(--text-muted)',
  fontFamily: 'inherit',
  fontSize: rem(10),
  fontWeight: 700,
  letterSpacing: '0.10em',
  textTransform: 'uppercase',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  lineHeight: 'normal',
};

function UploadTrayIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor"
      strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 10.5V2.5" />
      <path d="M4.8 5.6L8 2.5l3.2 3.1" />
      <path d="M2.5 10v3.5h11V10" />
    </svg>
  );
}

/** Opens the CSV / PDF / XLSX upload window for the active report. */
export function ReportFilesButton({ onClick, title, iconOnly = false }: { onClick: () => void; title?: string; iconOnly?: boolean }) {
  /* `iconOnly`: just the tray icon (phone report headers, so Upload, Live
     Results and the date fit on one line with the title). */
  return (
    <button
      type="button"
      onClick={onClick}
      style={iconOnly ? { ...headerChipStyle, padding: '3px 7px' } : headerChipStyle}
      title={title ?? 'Upload data files to this report'}
      aria-label={title ?? 'Upload data files to this report'}
    >
      <UploadTrayIcon />
      {!iconOnly && 'Upload'}
    </button>
  );
}

/** Turns the report shown into its editable form, in place (Infield /
 *  Outfield / Catching). Sits beside the report date like Upload does. */
export function ReportEditButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={headerChipStyle}
      title="Edit this report"
      aria-label="Edit this report"
    >
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor"
        strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M11.5 2.5a1.6 1.6 0 0 1 2.3 2.3L5.5 13.1 2.5 14l.9-3z" />
        <path d="M10.3 3.7l2 2" />
      </svg>
      Edit
    </button>
  );
}

/**
 * Video upload for one report: opens the OS file picker and hands every
 * chosen clip to the background upload queue, which uploads them one at a
 * time and attaches each to the report as it lands. The page doesn't wait;
 * the Video section's pending cards show progress.
 */
export function ReportVideoUploadButton({
  report, playerId, category, section = 'swing',
}: {
  report: ReportSummary;
  playerId: string;
  /** Video category -- the report type, as the report modal used. */
  category: string;
  section?: 'swing' | 'decision';
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const { enqueue } = useUploadQueue();
  /* Record video = the app's own 1080p recorder. The file picker's "Take
     Video" on iPhone / iPad is Safari's camera, which records at 480x360. */
  const [canRecord, setCanRecord] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [recording, setRecording] = useState(false);
  useEffect(() => { setCanRecord(canRecordVideo()); }, []);

  /* pointerdown, not mousedown: iPad Safari doesn't send mousedown for a
     tap on a non-clickable area. */
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpen(false); };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const add = (files: File[], title?: string) => {
    enqueue(files.map((file) => ({
      file,
      playerId,
      /* A single upload keeps its filename as the title -- the report
         modal's single-clip behaviour. A recording gets "Recording <when>". */
      title: title ?? file.name.replace(/\.[^.]+$/, ''),
      category,
      section,
      reportId: report.id,
    })));
  };

  const onPick = (list: FileList | null) => {
    if (!list || list.length === 0) return;
    const files = Array.from(list).filter((f) => f.type.startsWith('video/') || /\.(mp4|mov|m4v|webm|avi|mkv)$/i.test(f.name));
    if (files.length === 0) return;
    add(files);
  };

  const menuItem: React.CSSProperties = {
    display: 'flex', alignItems: 'center', gap: 8, width: '100%',
    padding: '9px 12px', border: 'none', borderRadius: 8,
    background: 'transparent', color: 'var(--text)', cursor: 'pointer',
    fontFamily: 'inherit', fontSize: rem(13), fontWeight: 600, textAlign: 'left', whiteSpace: 'nowrap',
  };

  return (
    <span ref={wrapRef} style={{ position: 'relative', display: 'inline-flex' }}>
      <button
        type="button"
        onClick={() => (canRecord ? setMenuOpen((o) => !o) : inputRef.current?.click())}
        style={headerChipStyle}
        title="Upload videos to this report"
        aria-label="Upload videos to this report"
        aria-haspopup={canRecord ? 'menu' : undefined}
        aria-expanded={canRecord ? menuOpen : undefined}
      >
        <UploadTrayIcon />
        Upload Video
      </button>
      {menuOpen && (
        <div
          role="menu"
          style={{
            position: 'absolute', top: 'calc(100% + 6px)', right: 0, zIndex: 60,
            minWidth: 190, padding: 4, borderRadius: 10,
            border: '1px solid var(--border-light)',
            background: 'var(--surface), var(--surface2)',
            boxShadow: '0 12px 30px rgba(0,0,0,0.4)',
          }}
        >
          <button
            type="button" role="menuitem" style={menuItem}
            onClick={() => { setMenuOpen(false); setRecording(true); }}
          >
            <span aria-hidden="true" style={{ width: 9, height: 9, borderRadius: '50%', background: '#ef4444', flexShrink: 0 }} />
            Record video
          </button>
          <button
            type="button" role="menuitem" style={menuItem}
            onClick={() => { setMenuOpen(false); inputRef.current?.click(); }}
          >
            <UploadTrayIcon />
            Choose files
          </button>
        </div>
      )}
      <input
        ref={inputRef}
        type="file"
        accept="video/*"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => { onPick(e.target.files); e.target.value = ''; }}
      />
      {recording && (
        <VideoRecorderModal
          onSave={(file, title) => add([file], title)}
          onClose={() => setRecording(false)}
        />
      )}
    </span>
  );
}

/** Save control for an inline-edited field. Disabled until there is
 *  something to save; reports failures inline instead of only logging. */
export function SaveBar({
  dirty, saving, savedAt, error, onSave, label = 'Save Notes', leading,
}: {
  dirty: boolean;
  saving: boolean;
  savedAt: number | null;
  error: string | null;
  onSave: () => void;
  label?: string;
  /** Optional content on the left of the row (e.g. a privacy note). */
  leading?: React.ReactNode;
}) {
  const active = dirty && !saving;
  return (
    <div style={{
      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      gap: 10, flexWrap: 'wrap', marginTop: 8,
    }}>
      <div style={{ minWidth: 0 }}>{leading}</div>
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
        {error && <span role="alert" style={{ color: '#fda4af', fontSize: rem(11) }}>{error}</span>}
        {!error && savedAt && !dirty && <span style={{ color: '#86efac', fontSize: rem(11) }}>Saved.</span>}
        <button
          type="button"
          onClick={onSave}
          disabled={!active}
          style={{
            padding: '6px 14px',
            borderRadius: 7,
            background: dirty
              ? 'linear-gradient(135deg, rgba(74,222,128,0.30), rgba(74,222,128,0.18))'
              : 'rgba(255,255,255,0.04)',
            border: dirty ? '1px solid rgba(74,222,128,0.55)' : '1px solid var(--border)',
            color: dirty ? 'var(--text-bright)' : 'var(--text-muted)',
            fontSize: rem(11), fontWeight: 700, letterSpacing: '0.04em',
            cursor: active ? 'pointer' : 'not-allowed',
            opacity: saving ? 0.6 : 1,
            fontFamily: 'inherit',
          }}
        >
          {saving ? 'Saving…' : `💾 ${label}`}
        </button>
      </div>
    </div>
  );
}

/**
 * Save state for one inline field. `persisted` is what the report holds;
 * `save` writes the draft and calls `onSaved` so the page refetches. The
 * draft resets whenever `persisted` changes (another report selected, or
 * the refetch after a save).
 */
export function useInlineField(persisted: string, save: (value: string) => Promise<unknown>, onSaved?: () => void) {
  const [draft, setDraft] = useState(persisted);
  useEffect(() => { setDraft(persisted); }, [persisted]);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const run = async () => {
    setSaving(true);
    setError(null);
    /* A rich-text box the coach cleared often still holds a stray <br>;
       that is empty, not a change. Saving it as '' (stored as null) and
       resetting the draft keeps the box from reading as unsaved forever. */
    const value = isBlankNote(draft) ? '' : draft;
    try {
      await save(value);
      setDraft(value);
      setSavedAt(Date.now());
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setSavedAt(null), 2200);
      onSaved?.();
    } catch (err: any) {
      setError(err?.message || 'Save failed — try again.');
    } finally {
      setSaving(false);
    }
  };

  return { draft, setDraft, dirty: draft !== persisted, saving, savedAt, error, save: run };
}

/** True for notes with no visible text (empty, or only tags / whitespace). */
export function isBlankNote(value: string | null | undefined): boolean {
  if (!value) return true;
  return value.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim() === '';
}

/** Read one string key out of a report's content JSON. */
export function contentString(report: ReportSummary | null | undefined, key: string): string {
  if (!report?.content) return '';
  try {
    const c = JSON.parse(report.content);
    return typeof c?.[key] === 'string' ? c[key] : '';
  } catch {
    return '';
  }
}

/**
 * Private Coach Notes for one report, editable in place.
 *
 * Coach-only twice over: this renders nothing for players, and the API
 * strips `content.coachNotes` from every report a player receives -- hiding
 * it here alone would still ship the text to the athlete's browser.
 */
export function CoachNotesInline({
  report, onSaved, largeLabel = true, style,
}: {
  report: ReportSummary;
  onSaved?: () => void;
  largeLabel?: boolean;
  /** Overrides for the outer wrapper (default: 14px top margin). */
  style?: React.CSSProperties;
}) {
  const { isCoach } = useAuth();
  const canEdit = useCanEditReports();
  /* Coach Notes | Personal Notes -- switching only swaps this box; the rest
     of the tab stays where it is. Personal Notes = the athlete's journal
     entries for this report's area (Hitting report -> Hitting Journal). */
  const [view, setView] = useState<'coach' | 'personal'>('coach');
  const params = useParams<{ id?: string }>();
  const playerId = typeof params?.id === 'string' ? params.id : '';
  const area = REPORT_TYPE_TO_AREA[report.reportType?.toUpperCase?.() ?? ''] ?? null;
  const persisted = useMemo(() => contentString(report, 'coachNotes'), [report]);
  const field = useInlineField(
    persisted,
    (value) => api.mergeReportContent(report.id, { set: { coachNotes: value ? value : null } }),
    onSaved,
  );

  if (!isCoach) return null;

  const switcher = (
    <span className={journalStyles.switch} role="tablist" aria-label="Notes">
      <button
        type="button"
        role="tab"
        aria-selected={view === 'coach'}
        className={`${journalStyles.switchBtn} ${view === 'coach' ? journalStyles.switchActive : ''}`}
        onClick={() => setView('coach')}
      >
        Coach Notes
      </button>
      {area && playerId && (
        <button
          type="button"
          role="tab"
          aria-selected={view === 'personal'}
          className={`${journalStyles.switchBtn} ${view === 'personal' ? journalStyles.switchActive : ''}`}
          onClick={() => setView('personal')}
        >
          Personal Notes
        </button>
      )}
    </span>
  );

  if (view === 'personal' && area && playerId) {
    return (
      <div data-pdf-hide="" style={{ marginTop: 14, ...style }}>
        <PersonalNotes playerId={playerId} area={area} header={switcher} />
      </div>
    );
  }

  return (
    /* data-pdf-hide: the Player Summary PDF screenshots this section and
       the PDF goes to athletes and parents, so these never print. */
    <div data-pdf-hide="" style={{ marginTop: 14, ...style }}>
      <NoteBlock
        label={switcher}
        value={field.draft}
        onChange={field.setDraft}
        placeholder="Private coaching notes — strategy, reminders, things to work on. The athlete never sees this."
        editable={canEdit}
        rows={4}
        largeLabel={largeLabel}
      />
      {canEdit ? (
        <SaveBar
          dirty={field.dirty}
          saving={field.saving}
          savedAt={field.savedAt}
          error={field.error}
          onSave={() => void field.save()}
          label="Save Coach Notes"
          leading={<PrivateTag />}
        />
      ) : (
        <div style={{ marginTop: 8 }}><PrivateTag /></div>
      )}
    </div>
  );
}

/** Report type -> journal area (Personal Notes reads that area's journal). */
const REPORT_TYPE_TO_AREA: Record<string, api.JournalArea> = {
  HITTING: 'hitting', PITCHING: 'pitching', CATCHING: 'catching', INFIELD: 'infield', OUTFIELD: 'outfield',
};
const AREA_LABEL: Record<api.JournalArea, string> = {
  hitting: 'Hitting', pitching: 'Pitching', catching: 'Catching', infield: 'Infield', outfield: 'Outfield',
};

/** The athlete's journal entries for one area, read-only, newest first. */
function PersonalNotes({ playerId, area, header }: { playerId: string; area: api.JournalArea; header: React.ReactNode }) {
  const [entries, setEntries] = useState<api.JournalEntry[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    setEntries(null);
    setError('');
    api.getJournalEntries(playerId, area)
      .then((e) => { if (!cancelled) setEntries(e); })
      .catch((e) => { if (!cancelled) { setEntries([]); setError(e?.message || 'Could not load the journal'); } });
    return () => { cancelled = true; };
  }, [playerId, area]);

  return (
    <div className={journalStyles.personalBox}>
      <div className={journalStyles.personalHead}>
        {header}
        <span className={journalStyles.personalNote}>
          {AREA_LABEL[area]} Journal{entries ? ` · ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}` : ''}
        </span>
      </div>
      <div className={journalStyles.personalBody}>
        {error && <div className={journalStyles.error}>{error}</div>}
        {entries === null
          ? <div className={journalStyles.empty}>Loading…</div>
          : <JournalEntryList entries={entries} emptyText={`No ${AREA_LABEL[area]} journal entries yet.`} />}
      </div>
    </div>
  );
}

function PrivateTag() {
  return (
    <span style={{ fontSize: rem(11), fontWeight: 600, color: 'var(--text-muted)' }}>
      🔒 Private · coaches only, not shown to the athlete
    </span>
  );
}
