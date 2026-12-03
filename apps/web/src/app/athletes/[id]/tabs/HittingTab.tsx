'use client';

import { rem } from '@/lib/rem';
import { PendingVideoCards, useUploadQueue } from '@/lib/upload-queue';
import { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import { SwingTab, NoteBlock, SwingDecisionResultsRow, movementPlotBubbleStyle, HITTING_VENDOR_METRICS_ID, SWING_METRIC_KEYS, type SharedHittingState, HitTraxLogo, FullSwingLogo, BlastLogo } from './SwingTab';
import { TabBarActions, Section, SectionHeader, ReportSelector, DownloadPdfButton, VideoPlaceholder, VideoBundleCard, type ReportSession } from '@/components/assessment';
import { existingFilesOf } from '../report-uploads';
import { tzOpt } from '@/lib/academy';
import {
  ReportFilesButton, ReportVideoUploadButton, SaveBar, CoachNotesInline,
  useCanEditReports, useCanUploadReportVideo, isBlankNote,
} from '../components/ReportInlineEditing';
import { ReportUploadsDialog } from '../ReportUploadsDialog';
import { bundleVideos } from '@/lib/video-titles';
import aStyles from '@/components/assessment/assessment.module.css';
import styles from '../page.module.css';
import { SprayChartView } from '../components/SprayChartView';
import { StrikeZoneDamageView } from '../components/StrikeZoneDamageView';
import { PointOfImpactView } from '../components/PointOfImpactView';
import { LiveAtBatsList } from '@/components/LiveAtBatsList';
import { usePdfExport } from '@/components/PdfExportDialog';
import {
  TabProps,
  getLatestReport, getReportUploadIds, getReportUploadIdsForKeys,
  getManualSwingMetrics, getManualBattedBall, getManualHitTrax,
  getReportVideoIds, getReportContentVideos,
  metricToGrade, aggregateReportMetrics, applyManualMax,
  type ReportSummary,
} from '../helpers';
import * as api from '@/lib/api';

import { useAuth } from '@/lib/auth-context';
import { useTheme } from '@/lib/theme-context';

/* Sub-views of the Hitting tab: "swing" (the snapshot) and "decision"
   (shown as "Live Results" -- its toggle sits in the action bar next to
   the ReportSelector). */
type SubTabKey = 'swing' | 'decision';

/* ── Swing-decision metrics from LIVE at-bats ──
   Computes the Fastballs / Offspeed / Overall / Decision grade-group
   inputs straight from the live AtBat/Pitch tracker records (the same
   data the "Live Results" bubble lists), so these rows populate from
   captured at-bats even when no At-Bat XLSX has been uploaded. Each
   pitch carries `pitchType` (family), `callBallStrike` (zone proxy:
   STRIKE = in zone), and `result` (the action). Returns only metrics
   whose denominator is non-zero so empty splits read "—" rather than
   a misleading 0%. */
const FB_PITCH_TYPES = new Set(['FASTBALL', 'SINKER', 'CUTTER']);
const SWING_RESULTS_AB = new Set([
  'STRIKE_SWINGING', 'STRIKE_OUT_SWINGING', 'FOUL',
  'FLY_BALL', 'GROUND_BALL', 'LINE_DRIVE', 'BARREL',
]);
const INPLAY_RESULTS_AB = new Set(['FLY_BALL', 'GROUND_BALL', 'LINE_DRIVE', 'BARREL']);

function computeLiveAtBatSwingMetrics(
  rows: api.AtBatDetail[],
): Record<string, { value: number; unit: string; recordedAt: string }> {
  type Split = { swings: number; whiffs: number; bip: number; barrels: number; inZone: number; inZoneSw: number; outZone: number; outZoneSw: number };
  const blank = (): Split => ({ swings: 0, whiffs: 0, bip: 0, barrels: 0, inZone: 0, inZoneSw: 0, outZone: 0, outZoneSw: 0 });
  const fb = blank(), os = blank(), all = blank();
  let completed = 0, k = 0, bb = 0, gb = 0, fly = 0, ld = 0, barrelOuts = 0;
  let recordedAt = '';

  for (const r of rows) {
    if (r.startedAt && r.startedAt > recordedAt) recordedAt = r.startedAt;
    if (r.outcome) {
      completed++;
      switch (r.outcome) {
        case 'STRIKE_OUT_LOOKING': case 'STRIKE_OUT_SWINGING': k++; break;
        case 'WALK':        bb++;        break;
        case 'GROUND_BALL': gb++;        break;
        case 'FLY_BALL':    fly++;       break;
        case 'LINE_DRIVE':  ld++;        break;
        case 'BARREL':      barrelOuts++; break;
      }
    }
    for (const p of (r.pitches ?? [])) {
      const fam = FB_PITCH_TYPES.has(p.pitchType) ? fb : os;
      const swung = !!p.result && SWING_RESULTS_AB.has(p.result);
      const whiff = p.result === 'STRIKE_SWINGING' || p.result === 'STRIKE_OUT_SWINGING';
      const inPlay = !!p.result && INPLAY_RESULTS_AB.has(p.result);
      /* Barrel is now the at-bat's quality of contact (separate from the
         batted-ball type), attributed to the terminal in-play pitch's
         family. Legacy at-bats that recorded a BARREL pitch/outcome still
         count via the `p.result === 'BARREL'` fallback. */
      const barrel = inPlay && (r.qualityOfContact === 'BARREL' || p.result === 'BARREL');
      const inZone = p.callBallStrike === 'STRIKE';
      const outZone = p.callBallStrike === 'BALL';
      for (const s of [fam, all]) {
        if (swung) s.swings++;
        if (whiff) s.whiffs++;
        if (inPlay) s.bip++;
        if (barrel) s.barrels++;
        if (inZone) { s.inZone++; if (swung) s.inZoneSw++; }
        if (outZone) { s.outZone++; if (swung) s.outZoneSw++; }
      }
    }
  }

  const out: Record<string, { value: number; unit: string; recordedAt: string }> = {};
  const at = recordedAt || new Date().toISOString();
  const put = (key: string, num: number, den: number) => {
    if (den > 0) out[key] = { value: (num / den) * 100, unit: '%', recordedAt: at };
  };
  put('fb_barrel_pct',      fb.barrels,  fb.bip);
  put('fb_whiff_pct',       fb.whiffs,   fb.swings);
  put('fb_chase_pct',       fb.outZoneSw, fb.outZone);
  put('fb_in_zone_swing_pct', fb.inZoneSw, fb.inZone);
  put('os_barrel_pct',      os.barrels,  os.bip);
  put('os_whiff_pct',       os.whiffs,   os.swings);
  put('os_chase_pct',       os.outZoneSw, os.outZone);
  put('os_in_zone_swing_pct', os.inZoneSw, os.inZone);
  put('overall_barrel_pct', all.barrels, all.bip);
  put('overall_whiff_pct',  all.whiffs,  all.swings);
  put('overall_chase_pct',  all.outZoneSw, all.outZone);
  put('overall_in_zone_swing_pct', all.inZoneSw, all.inZone);
  put('overall_k_pct',  k,  completed);
  put('overall_bb_pct', bb, completed);
  const bipOutcomes = gb + fly + ld + barrelOuts;
  put('ground_ball_pct', gb,  bipOutcomes);
  put('fly_ball_pct',    fly, bipOutcomes);
  put('line_drive_pct',  ld,  bipOutcomes);
  return out;
}

/** True at phone width (<= 768px). Starts false so the server and first
 *  client render agree, then corrects in the effect. */
function useIsPhone(breakpoint = 768): boolean {
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(`(max-width: ${breakpoint}px)`);
    const update = () => setPhone(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, [breakpoint]);
  return phone;
}

export function HittingTab(props: TabProps) {
  const uploadQueue = useUploadQueue();
  const { player, reports, isCoach, onRefresh, refreshKey, videos: playerVideos } = props;
  const { user } = useAuth();
  const pdfExport = usePdfExport({ player, reports, isCoach });
  const isLight = useTheme().theme === 'light';
  /* Phone: the report header squeezes onto one line (see the header row). */
  const isPhone = useIsPhone();
  const [subTab, setSubTab] = useState<SubTabKey>('swing');

  // Spray-chart data-date-range label — lifted out of SprayChartView
  // so it can render in the Hitting Snapshot header's top-right
  // corner instead of inside the chart's legend strip. SprayChartView
  // fires `onDataRangeChange` whenever the resolved range changes
  // (or becomes null when no data is loaded). `null` hides the chip.
  const [, setSprayDateLabel] = useState<string | null>(null);

  // ── Shared state lifted from SwingTab so the grade bubble at the top of the
  //    Hitting tab stays visible (and live) regardless of which sub-tab is on. ──
  // The "active" HITTING report drives EVERY data derivation on this tab —
  // manual scores, diagnosis notes, miss%, spray-chart filtering. Defaults to
  // the latest report; ReportSelector's onSelect can swap it for any other.
  const [selectedHittingReport, setSelectedHittingReport] = useState<ReportSummary | null>(null);
  const latestHitting = useMemo(() => getLatestReport(reports, ['HITTING']), [reports]);
  /* When the parent re-fetches `reports` (e.g. after the report modal
     saves a CSV removal), the local `selectedHittingReport` still
     points at the STALE pre-save object — its `content.csvUploads`
     doesn't reflect the just-removed slot. Re-sync from the fresh
     array by id so every derivation below (manual scores, upload-id
     scoping, spray-chart filters) picks up the change immediately.
     If the report was deleted entirely, drop the selection to fall
     back to `latestHitting`. */
  useEffect(() => {
    setSelectedHittingReport((prev) => {
      if (!prev) return prev;
      const fresh = reports.find((r) => r.id === prev.id);
      return fresh ?? null;
    });
  }, [reports]);
  const activeHittingReport = selectedHittingReport ?? latestHitting;
  /** Coaches who can write (not VIEWER level) get the in-tab edit controls. */
  const canEdit = useCanEditReports();
  const canUploadVideo = useCanUploadReportVideo(player.id);
  const [uploadsOpen, setUploadsOpen] = useState(false);

  /* Select a report just created from "+ Report" once the refetch brings
     it in. Applied once per id, so a later manual pick isn't undone the
     next time `reports` refreshes. */
  const appliedFocusRef = useRef<string | null>(null);
  useEffect(() => {
    const id = props.focusReportId;
    if (!id || appliedFocusRef.current === id) return;
    const target = reports.find((r) => r.id === id && r.reportType === 'HITTING');
    if (!target) return;
    appliedFocusRef.current = id;
    setSelectedHittingReport(target);
  }, [props.focusReportId, reports]);

  /* Video IDs the coach has attached to the active HITTING report
     via the bundle modal's Save-with-attach flow. These clips:
       • surface in the per-report "Coach Reviews" panel directly
         under Coach Grades (new section below the snapshot bubble);
       • are EXCLUDED from the main Video gallery for this report
         so they don't double-show. Unattached Coach Reviews
         continue to surface in the main gallery as before. */
  /* Does the right column have anything to show? Mirrors the Coach
     Reviews render gate below so the grid can collapse when it doesn't. */
  const attachedReviewIds = useMemo(() => {
    if (!activeHittingReport?.content) return [] as string[];
    try {
      const parsed = JSON.parse(activeHittingReport.content);
      if (parsed && Array.isArray(parsed.coachReviewVideoIds)) {
        return parsed.coachReviewVideoIds.filter((s: any) => typeof s === 'string') as string[];
      }
    } catch { /* ignore */ }
    return [] as string[];
  }, [activeHittingReport]);

  // Multi-select option tags ("Drift" / "+Stack" / "Tall"...) saved with each
  // manual score on the active HITTING report — edited inline in the Coach
  // Grades section so coaches can pick descriptive labels alongside the bars.
  const reportUploadIdsAll = useMemo(() => getReportUploadIds(activeHittingReport), [activeHittingReport]);
  /* Two sub-tab-scoped slices of the same `csvUploads` map:
       - swingUploadIds    → Blast Motion + Full Swing + HitTrax
                             (the assessment uploads driving the Swing tab).
       - decisionUploadIds → the new at-bat Full Swing CSV
                             (live at-bat results driving the Swing
                             Decision tab's Spray Chart). */
  const swingUploadIdsAll = useMemo(
    () => getReportUploadIdsForKeys(activeHittingReport, ['blast', 'fullswing', 'hittrax']),
    [activeHittingReport],
  );

  /* ── Big One: time-range aggregation (spray chart) ──
     combine → the spray chart loads EVERY window report's swing uploads
     average → same merged data, rendered as five-slice landing percentages */
  const [aggInfo, setAggInfo] = useState<{
    mode: 'single' | 'combine' | 'average';
    rangeLabel: string;
    reports: ReportSummary[];
  } | null>(null);
  const handleRangeChange = useCallback(
    (info: { mode: 'single' | 'combine' | 'average'; rangeLabel: string; reports: ReportSummary[] }) =>
      setAggInfo(prev =>
        prev &&
        prev.mode === info.mode &&
        prev.rangeLabel === info.rangeLabel &&
        prev.reports.length === info.reports.length &&
        prev.reports.every((r, i) => r.id === info.reports[i]?.id)
          ? prev
          : info,
      ),
    [],
  );
  const aggregating = !!aggInfo && aggInfo.mode !== 'single';

  /* ── Session filter (the report dropdown's "Session" tab) ──
     Each HitTrax file on the report -- an uploaded CSV, or a capture saved
     from Videos → HitTrax -- is a session. Picking one shows only that
     file's swings; null = the whole report. Cleared whenever another
     report is shown, and ignored while a date range is combining reports. */
  const [sessionId, setSessionId] = useState<string | null>(null);
  useEffect(() => { setSessionId(null); }, [activeHittingReport?.id]);
  const sessionFiles = useMemo(() => {
    if (!activeHittingReport?.content) return [] as { uploadId: string; name?: string; rows?: number; capture: boolean }[];
    try {
      const up = JSON.parse(activeHittingReport.content)?.csvUploads ?? {};
      return existingFilesOf(up.hittrax || null)
        .filter((f) => f.uploadId)
        .map((f) => ({ uploadId: f.uploadId, name: f.name, rows: f.rows, capture: (f as { via?: string }).via === 'capture' }));
    } catch {
      return [];
    }
  }, [activeHittingReport]);
  /* When each file's swings happened + when it was uploaded (one call). */
  const [sessionDates, setSessionDates] = useState<Record<string, api.UploadSessionInfo>>({});
  const sessionKey = sessionFiles.map((f) => f.uploadId).join(',');
  useEffect(() => {
    if (!player?.id || !sessionKey) { setSessionDates({}); return; }
    let cancelled = false;
    api.getUploadSessions(player.id, sessionKey.split(','))
      .then((rows) => { if (!cancelled) setSessionDates(Object.fromEntries(rows.map((r) => [r.uploadId, r]))); })
      .catch(() => { if (!cancelled) setSessionDates({}); });
    return () => { cancelled = true; };
  }, [player?.id, sessionKey]);
  const sessionOptions = useMemo<ReportSession[]>(() => {
    const day = (iso: string | null | undefined, short = false) => (iso
      ? new Date(iso).toLocaleDateString('en-US', short
        ? { ...tzOpt(), month: 'short', day: 'numeric' }
        : { ...tzOpt(), month: 'short', day: 'numeric', year: 'numeric' })
      : null);
    return sessionFiles.map((f) => {
      const info = sessionDates[f.uploadId];
      const played = day(info?.firstAt);
      const uploaded = day(info?.uploadedAt);
      const kind = f.capture ? 'HitTrax capture' : 'HitTrax CSV';
      const bits = [
        kind,
        played,
        f.rows != null ? `${f.rows} swing${f.rows === 1 ? '' : 's'}` : null,
        uploaded && uploaded !== played ? `uploaded ${uploaded}` : null,
      ].filter(Boolean);
      return {
        id: f.uploadId,
        label: f.name || kind,
        meta: bits.join(' · '),
        chip: `Session · ${day(info?.firstAt, true) ?? 'HitTrax'}`,
      };
    });
  }, [sessionFiles, sessionDates]);
  const activeSession = !aggregating && sessionId && reportUploadIdsAll.includes(sessionId) ? sessionId : null;
  /* Everything on this tab reads these: one session's file, or the whole report. */
  const reportUploadIds = useMemo(
    () => (activeSession ? [activeSession] : reportUploadIdsAll),
    [activeSession, reportUploadIdsAll],
  );
  const swingUploadIds = useMemo(
    () => (activeSession ? [activeSession] : swingUploadIdsAll),
    [activeSession, swingUploadIdsAll],
  );
  /* The Strike Zone map self-reports when the active report carries no
     `strike_zone` metrics (every HitTrax CSV parsed before that column was
     read). When empty its bubble collapses and the spray chart takes the
     full snapshot width, rather than leaving a framed hole beside it. */
  const [zoneEmpty, setZoneEmpty] = useState(false);
  /* Second column is live only when there is a Strike Zone map to put in it:
     the Swing sub-tab, with zone data present. Governs BOTH the column count
     and the column's visibility so the two can never disagree. */
  const showStrikeZone = subTab === 'swing' && !zoneEmpty;
  /* Point of Impact reads the report's HitTrax uploads (which save POI
     since 2026-11) plus any older "HitTrax POI" card uploads -- every window
     report's when the range selector is combining / averaging. */
  const poiIdsFor = useCallback((slot: 'hittrax' | 'hittrax_poi') => {
    if (activeSession) return slot === 'hittrax' ? [activeSession] : [];
    if (!aggregating || !aggInfo) return getReportUploadIdsForKeys(activeHittingReport, [slot]);
    const set = new Set<string>();
    for (const r of aggInfo.reports) {
      for (const id of getReportUploadIdsForKeys(r, [slot])) set.add(id);
    }
    return [...set];
  }, [aggregating, aggInfo, activeHittingReport, activeSession]);
  const poiFromHitTraxIds = useMemo(() => poiIdsFor('hittrax'), [poiIdsFor]);
  const poiFromPoiCardIds = useMemo(() => poiIdsFor('hittrax_poi'), [poiIdsFor]);
  /* Starts "empty": the column only appears once there is a chart to show,
     so a report whose HitTrax file predates POI never flashes an empty one. */
  const [poiEmpty, setPoiEmpty] = useState(true);
  const showPoi = subTab === 'swing' && (poiFromHitTraxIds.length + poiFromPoiCardIds.length) > 0 && !poiEmpty;
  const effectiveSwingUploadIds = useMemo(() => {
    if (!aggregating || !aggInfo) return swingUploadIds;
    const set = new Set<string>();
    for (const r of aggInfo.reports) {
      for (const id of getReportUploadIdsForKeys(r, ['blast', 'fullswing', 'hittrax'])) set.add(id);
    }
    return [...set];
  }, [aggregating, aggInfo, swingUploadIds]);
  const decisionUploadIds = useMemo(
    /* Phase 6 — `atbat_fullswing` + `atbat_hittrax` CSV slots
       retired. At-bat batted-ball data is now captured live via
       /live tools. The Decision Spray Chart's data source moved to
       the new Live At-Bats section below it (see PhaseSixLiveAtBats);
       an empty `decisionUploadIds` array tells SprayChartView to
       short-circuit instead of falling back to the player's full
       metric history. */
    () => [] as string[],
    [],
  );

  /* The Hitting Snapshot's notes box is now backed by the report's
     top-level `notes` field — whatever the coach types in the report
     modal's Notes section flows directly into the snapshot. The legacy
     content.diagnosisNotes is kept as a fallback so older reports that
     only saved into the JSON body still display their text. */
  const persistedDiagnosisNotes = useMemo(() => {
    if (activeHittingReport?.notes && activeHittingReport.notes.trim()) {
      return activeHittingReport.notes;
    }
    if (!activeHittingReport?.content) return '';
    try {
      const c = JSON.parse(activeHittingReport.content);
      return typeof c.diagnosisNotes === 'string' ? c.diagnosisNotes : '';
    } catch { return ''; }
  }, [activeHittingReport]);
  const [diagnosisNotes, setDiagnosisNotes] = useState(persistedDiagnosisNotes);
  useEffect(() => { setDiagnosisNotes(persistedDiagnosisNotes); }, [persistedDiagnosisNotes]);

  /* Parallel notes field for the Swing Decision sub-tab. Stored under
     a separate key (`content.swingDecisionNotes`) so a player can have
     independent Swing-mechanics notes vs. Swing-Decision notes on the
     same HITTING report. The snapshot's NoteBlock binds to whichever
     pair is active based on `subTab`. */
  const persistedSwingDecisionNotes = useMemo(() => {
    if (!activeHittingReport?.content) return '';
    try {
      const c = JSON.parse(activeHittingReport.content);
      return typeof c.swingDecisionNotes === 'string' ? c.swingDecisionNotes : '';
    } catch { return ''; }
  }, [activeHittingReport]);
  const [swingDecisionNotes, setSwingDecisionNotes] = useState(persistedSwingDecisionNotes);
  useEffect(() => { setSwingDecisionNotes(persistedSwingDecisionNotes); }, [persistedSwingDecisionNotes]);

  /* Saving the Hitting Notes box. It was editable but had no Save, so
     anything typed there was lost on reload. Saves whichever notes the
     snapshot is showing: Swing -> the report's notes field (and drops the
     legacy content.diagnosisNotes, which would otherwise resurface as the
     fallback once the notes are cleared); Live Results ->
     content.swingDecisionNotes. */
  const [notesSaving, setNotesSaving] = useState(false);
  const [notesSavedAt, setNotesSavedAt] = useState<number | null>(null);
  const [notesError, setNotesError] = useState<string | null>(null);
  const notesOnDecision = subTab === 'decision';
  const notesDirty = notesOnDecision
    ? swingDecisionNotes !== persistedSwingDecisionNotes
    : diagnosisNotes !== persistedDiagnosisNotes;
  const saveHittingNotes = async () => {
    if (!activeHittingReport) return;
    const raw = notesOnDecision ? swingDecisionNotes : diagnosisNotes;
    const value = isBlankNote(raw) ? '' : raw;
    setNotesSaving(true);
    setNotesError(null);
    try {
      if (notesOnDecision) {
        await api.mergeReportContent(activeHittingReport.id, { set: { swingDecisionNotes: value || null } });
        setSwingDecisionNotes(value);
      } else {
        await api.mergeReportContent(activeHittingReport.id, { notes: value || null, set: { diagnosisNotes: null } });
        setDiagnosisNotes(value);
      }
      setNotesSavedAt(Date.now());
      setTimeout(() => setNotesSavedAt(null), 2200);
      onRefresh?.();
    } catch (err: any) {
      setNotesError(err?.message || 'Save failed — try again.');
    } finally {
      setNotesSaving(false);
    }
  };

  // Miss% from Full Swing CSV (column Q SquaredUp = null → miss).
  // Strict per-active-report: if this report has no upload IDs, Miss%
  // is null — no fallback to the player's all-time Full Swing data.
  const [fullSwingMissPct, setFullSwingMissPct] = useState<number | null>(null);
  useEffect(() => {
    if (!player?.id) return;
    if (reportUploadIds.length === 0) {
      setFullSwingMissPct(null);
      return;
    }
    api.getSessionData(player.id, 'FULL_SWING', ['bat_speed', 'squared_up_pct'], { uploadIds: reportUploadIds })
      .then((rows: any[]) => {
        const byTs = new Map<string, { bat: boolean; sq: boolean }>();
        for (const r of rows) {
          const cur = byTs.get(r.recordedAt) ?? { bat: false, sq: false };
          if (r.metricType === 'bat_speed')      cur.bat = true;
          if (r.metricType === 'squared_up_pct') cur.sq  = true;
          byTs.set(r.recordedAt, cur);
        }
        const swings = Array.from(byTs.values()).filter(s => s.bat);
        if (swings.length === 0) { setFullSwingMissPct(null); return; }
        const misses = swings.filter(s => !s.sq).length;
        setFullSwingMissPct((misses / swings.length) * 100);
      })
      .catch(() => setFullSwingMissPct(null));
  }, [player?.id, refreshKey, reportUploadIds]);

  // ── Per-HITTING-report metrics index ──
  // Fetch the metrics associated with EACH HITTING report's CSV uploads, keyed
  // by report id. We use this for carry-forward fallback: when the active
  // report is missing a metric, we walk back through older reports until we
  // find a value (rather than filling with the player's all-time max).
  const hittingReports = useMemo(
    () => reports.filter(r => r.reportType === 'HITTING')
                 .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    [reports],
  );
  const [perReportMetrics, setPerReportMetrics] = useState<Map<string, Record<string, { value: number; unit: string; recordedAt: string }>>>(new Map());
  useEffect(() => {
    if (!player?.id || hittingReports.length === 0) {
      setPerReportMetrics(new Map());
      return;
    }
    /* One value per metric for each report -- aggregateReportMetrics
       (helpers) holds the max / avg / min / latest rules, shared with the
       PDFs. */
    let cancelled = false;
    Promise.all(hittingReports.map(async (r) => {
      const ids = getReportUploadIds(r);
      if (ids.length === 0) return [r.id, null] as const;
      try {
        const metrics = await api.getPlayerMetrics(player.id, { uploadIds: ids });
        const top = aggregateReportMetrics(metrics);
        return [r.id, top] as const;
      } catch { return [r.id, null] as const; }
    })).then((entries) => {
      if (cancelled) return;
      const next = new Map<string, Record<string, { value: number; unit: string; recordedAt: string }>>();
      for (const [id, m] of entries) {
        if (m) next.set(id, m);
      }
      setPerReportMetrics(next);
    });
    return () => { cancelled = true; };
  }, [player?.id, refreshKey, hittingReports]);

  // ── Live at-bat swing-decision metrics ──
  // Pull the hitter's live AtBat/Pitch tracker records (all-time) and derive
  // the Fastballs / Offspeed / Overall / Decision grade inputs from them, so
  // those rows populate from captured at-bats even with no At-Bat XLSX.
  const [liveAtBats, setLiveAtBats] = useState<api.AtBatDetail[]>([]);
  useEffect(() => {
    if (!player?.id) { setLiveAtBats([]); return; }
    let cancelled = false;
    api.listAtBats({ hitterId: player.id, limit: 1000 })
      .then((list) => { if (!cancelled) setLiveAtBats(Array.isArray(list) ? list : []); })
      .catch(() => { if (!cancelled) setLiveAtBats([]); });
    return () => { cancelled = true; };
  }, [player?.id, refreshKey]);
  const liveAtBatMetrics = useMemo(() => computeLiveAtBatSwingMetrics(liveAtBats), [liveAtBats]);

  // ── At-Bat Results data extraction ──
  // The At-Bat XLSX is parsed on the frontend and stored as JSON inside a
  // report's content.atBatAssessment (NOT as individual metric records). The
  // consolidated HITTING report now bundles this — but we still fall back to
  // legacy standalone AT_BAT_RESULTS reports so older data keeps populating.
  // We pick whichever report (HITTING or AT_BAT_RESULTS) carries the most
  // recent atBatAssessment block, then translate its camelCase keys into
  // snake_case for the rest of the tab.
  const atBatMetrics = useMemo(() => {
    const result: Record<string, { value: number; unit: string; recordedAt: string }> = {};
    const candidates = reports
      .filter(r => r.reportType === 'AT_BAT_RESULTS' || r.reportType === 'HITTING')
      .filter(r => {
        if (!r.content) return false;
        try {
          const parsed = JSON.parse(r.content);
          if (!parsed?.atBatAssessment?.metrics) return false;
          /* Guard: a report only counts as carrying live At-Bat data when the
             At-Bat slot is still present in csvUploads. Reports where the
             coach removed the at-bat XLSX (older saves wouldn't have cleared
             content.atBatAssessment) are skipped so the snapshot stops
             showing the stale metrics. AT_BAT_RESULTS legacy reports are
             always allowed since they pre-date the slot system. */
          if (r.reportType === 'AT_BAT_RESULTS') return true;
          const slots = parsed?.csvUploads;
          return !!(slots && typeof slots === 'object' && slots.atbat);
        } catch { return false; }
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    if (candidates.length === 0) return result;
    const latest = candidates[0];
    if (!latest.content) return result;
    let m: any;
    try { m = JSON.parse(latest.content)?.atBatAssessment?.metrics; } catch { return result; }
    if (!m || typeof m !== 'object') return result;
    const KEY_MAP: Record<string, string> = {
      fbBarrelPct:        'fb_barrel_pct',
      fbWhiffPct:         'fb_whiff_pct',
      fbInZoneSwingPct:   'fb_in_zone_swing_pct',
      fbChasePct:         'fb_chase_pct',
      osBarrelPct:        'os_barrel_pct',
      osWhiffPct:         'os_whiff_pct',
      osInZoneSwingPct:   'os_in_zone_swing_pct',
      osChasePct:         'os_chase_pct',
      overallBarrelPct:   'overall_barrel_pct',
      overallBbPct:       'overall_bb_pct',
      overallKPct:        'overall_k_pct',
      avgEv:              'avg_exit_velo',
    };
    for (const [camel, snake] of Object.entries(KEY_MAP)) {
      const v = m[camel];
      if (typeof v === 'number' && Number.isFinite(v)) {
        result[snake] = { value: v, unit: '%', recordedAt: latest.createdAt };
      }
    }
    // Synthesize "Total" rates as the simple mean of FB + OS where the
    // shape only carries FB/OS pieces. Coaches expect to see them in the
    // Swing Decision row's Whiff / Chase / Zone Sw aggregates.
    const synth = (snakeKey: string, fbCamel: string, osCamel: string) => {
      if (snakeKey in result) return; // overall already provided
      const fb = m[fbCamel];
      const os = m[osCamel];
      if (typeof fb === 'number' && typeof os === 'number' && Number.isFinite(fb) && Number.isFinite(os)) {
        result[snakeKey] = { value: (fb + os) / 2, unit: '%', recordedAt: latest.createdAt };
      }
    };
    synth('overall_whiff_pct',         'fbWhiffPct',       'osWhiffPct');
    synth('overall_chase_pct',         'fbChasePct',       'osChasePct');
    synth('overall_in_zone_swing_pct', 'fbInZoneSwingPct', 'osInZoneSwingPct');
    return result;
  }, [reports]);

  /* Truth-based per-source presence flags: true when the active report's
     upload IDs actually produced at least one metric of that source. The
     slot key in csvUploads is not enough — a stale slot reference with no
     resulting metrics shouldn't keep a section visible. Set by the
     per-source metric fetch effect below; declared up here so the
     visibility flags can reference them without hitting the TDZ. */
  const [hasFullSwingCsv, setHasFullSwingCsv] = useState(false);
  const [hasHitTraxCsv, setHasHitTraxCsv] = useState(false);
  const [hasBlastCsv, setHasBlastCsv] = useState(false);

  /* Strict per-active-report slot/manual flags. Each Snapshot section
     reads ONLY these to decide whether to render — derived from the active
     report's csvUploads + manual entries, NEVER from at-bat XLSX,
     carry-forward, or other reports. Declared above topMetricsWithMiss
     because that memo references them in its merge step + deps. */
  /* Whether the active report's Manual Entry toggle was ON for each slot
     when the coach last saved. Required for manual values to count as
     real data — older reports without the marker are treated as
     manual-mode-off so leftover stale values stop gating section
     visibility. The coach only needs to re-save the report once for the
     marker to land. */
  const activeManualModes = useMemo(() => {
    if (!activeHittingReport?.content) return { fullswing: false, blast: false, hittrax: false };
    try {
      const parsed = JSON.parse(activeHittingReport.content);
      const m = parsed?.manualEntryModes;
      return {
        fullswing: !!(m && m.fullswing),
        blast: !!(m && m.blast),
        hittrax: !!(m && m.hittrax),
      };
    } catch { return { fullswing: false, blast: false, hittrax: false }; }
  }, [activeHittingReport]);
  const activeManualBatted = useMemo(
    () => getManualBattedBall(activeHittingReport),
    [activeHittingReport],
  );
  const activeManualSwing = useMemo(
    () => getManualSwingMetrics(activeHittingReport),
    [activeHittingReport],
  );
  const activeManualHitTrax = useMemo(
    () => getManualHitTrax(activeHittingReport),
    [activeHittingReport],
  );
  /* Visibility = truth-based:
       • CSV side — at least one metric of that source actually exists for
         the active report's upload IDs (set by the per-source fetch effect
         further down). A stale slot reference with no resulting metrics
         doesn't keep a section visible.
       • Manual side — manual mode IS on for the slot AND at least one
         field is non-null. Stale all-null blocks from older saves don't
         count.
       Both sides AND'd against actual data presence — section only renders
       when it actually has something to show. */
  const hasActiveFullSwingData = hasFullSwingCsv
    || (activeManualModes.fullswing && Object.values(activeManualBatted).some(v => v != null));
  const hasActiveBlastData = hasBlastCsv
    || (activeManualModes.blast && Object.values(activeManualSwing).some(v => v != null));
  const hasActiveHitTraxData = hasHitTraxCsv
    || (activeManualModes.hittrax && Object.values(activeManualHitTrax).some(v => v != null));

  /** Active-report-only metrics: each Snapshot section (Full Swing, Blast,
   *  HitTrax, Coach Grades) populates ONLY from data attached to the active
   *  HITTING report — its CSV uploads + manual entries. No carry-forward
   *  from older reports, so removing a CSV slot from a report immediately
   *  empties the matching section.
   *
   *  Layering inside the active report (low → high priority):
   *    1. at-bat assessment XLSX (already gated by csvUploads.atbat)
   *    2. manual entries (manualBattedBall + manualSwingMetrics)
   *    3. CSV-derived metrics for THIS report's upload IDs
   *    4. synthesized full_swing_miss_pct (only when this report has a
   *       Full Swing CSV — see effect above) */
  const topMetricsWithMiss = useMemo(() => {
    /* Live-tracker swing-decision metrics form the lowest layer so they
       populate the Fastballs / Offspeed / Overall / Decision rows from
       captured at-bats, while an uploaded At-Bat XLSX, manual entries, and
       CSV metrics still override them when present. */
    const base: Record<string, { value: number; unit: string; recordedAt: string }> = { ...liveAtBatMetrics, ...atBatMetrics };

    if (activeHittingReport) {
      // Manual entries first, so CSV values from the same report override.
      // Each manual block only merges when its slot's manual-mode flag is on
      // — stops stale values from old saves (where the toggle wasn't tracked
      // yet) from leaking 0%/etc. into the chips.
      const merge = (
        entries: Record<string, number | null>,
        unitFor: (k: string) => string,
      ) => {
        for (const [k, val] of Object.entries(entries)) {
          if (typeof val !== 'number' || !Number.isFinite(val)) continue;
          base[k] = {
            value: val, unit: unitFor(k), recordedAt: activeHittingReport.createdAt,
          };
        }
      };
      if (activeManualModes.blast) {
        merge(activeManualSwing as unknown as Record<string, number | null>, (k) => {
          if (k === 'time_to_contact') return 'sec';
          if (k.endsWith('_pct') || k === 'on_plane_efficiency') return '%';
          if (k === 'attack_angle' || k === 'plane_angle') return 'deg';
          if (k === 'power_output') return 'kW';
          /* Blast CSV-spec additions — Early Connection /
             Connection at Impact are degree readings; the three
             composite scores (Plane / Connection / Rotation Score)
             render unit-less. `rotational_acceleration` /
             `connection_at_contact` reuse the existing entries
             above for backward compat with previous reports. */
          if (k === 'early_connection' || k === 'connection_at_impact') return 'deg';
          if (k === 'plane_score' || k === 'connection_score' || k === 'rotation_score') return '';
          if (k === 'rotational_accel_g') return 'g';
          return 'mph';
        });
        /* Alias the manual "Power (Kwh)" entry into the
           `power_output` slot so it populates the Swing GradeRow's
           Power (Kwh) chip. The manual form stores the value under
           the legacy `rotational_acceleration` key (data field
           untouched after the row was relabelled), but the chip
           strip + grade pipeline reads `power_output`. Only set
           the alias when `power_output` doesn't already have a
           value — so a CSV-derived Blast Motion reading still
           wins over a stale manual entry. */
        const manualPower = (activeManualSwing as unknown as Record<string, number | null>).rotational_acceleration;
        if (typeof manualPower === 'number' && Number.isFinite(manualPower) && base.power_output === undefined) {
          base.power_output = {
            value: manualPower, unit: 'kW',
            recordedAt: activeHittingReport.createdAt,
          };
        }
      }
      if (activeManualModes.fullswing) {
        merge(activeManualBatted as unknown as Record<string, number | null>, (k) => {
          if (k === 'distance') return 'ft';
          if (k === 'launch_angle') return 'deg';
          if (k === 'avg_exit_velo' || k === 'max_exit_velo') return 'mph';
          if (k === 'smash_factor') return '';
          return '%';
        });
      }
      /* HitTrax manual entry: the same batted-ball readings. Merged after
         Full Swing's (HitTrax is the dedicated batted-ball system); its LD %
         is the card's own figure, not a shared metric. */
      if (activeManualModes.hittrax) {
        const { ld_pct: _ld, ...ht } = activeManualHitTrax;
        merge(ht as unknown as Record<string, number | null>, (k) => {
          if (k === 'distance' || k === 'max_distance') return 'ft';
          if (k === 'launch_angle') return 'deg';
          return 'mph';
        });
      }

      // CSV-derived metrics for THIS report only.
      const m = perReportMetrics.get(activeHittingReport.id);
      if (m) {
        for (const [k, v] of Object.entries(m)) base[k] = v;
      }

      /* Max readings (exit velo, bat speed, distance): the CSV wins above,
         except that a manual Max HIGHER than the CSV's best stands. */
      const maxUnit = (k: string) => (k === 'max_distance' ? 'ft' : 'mph');
      const stamp = { recordedAt: activeHittingReport.createdAt };
      if (activeManualModes.blast) applyManualMax(base, activeManualSwing as unknown as Record<string, number | null>, maxUnit, stamp);
      if (activeManualModes.fullswing) applyManualMax(base, activeManualBatted as unknown as Record<string, number | null>, maxUnit, stamp);
      if (activeManualModes.hittrax) applyManualMax(base, activeManualHitTrax as unknown as Record<string, number | null>, maxUnit, stamp);
    }

    if (fullSwingMissPct !== null) {
      base.full_swing_miss_pct = {
        value: fullSwingMissPct, unit: '%', recordedAt: new Date().toISOString(),
      };
    }
    return base;
  }, [
    activeHittingReport, perReportMetrics, fullSwingMissPct, atBatMetrics, liveAtBatMetrics,
    activeManualBatted, activeManualSwing, activeManualHitTrax, activeManualModes,
  ]);

  const metricGrades: Record<string, number | null> = useMemo(() => {
    const out: Record<string, number | null> = {};
    SWING_METRIC_KEYS.forEach(k => { out[k] = metricToGrade(topMetricsWithMiss, k); });
    return out;
  }, [topMetricsWithMiss]);

  /* Which data sources the active report has (drives which vendor sections
     show). Strict per-report scoping: only this report's upload IDs. */
  useEffect(() => {
    if (!player?.id) return;
    let cancelled = false;
    if (reportUploadIds.length === 0) {
      setHasFullSwingCsv(false); setHasHitTraxCsv(false); setHasBlastCsv(false);
      return;
    }
    api.getPlayerMetrics(player.id, { uploadIds: reportUploadIds })
      .then((metrics: any[]) => {
        if (cancelled) return;
        let sawFs = false, sawHt = false, sawBlast = false;
        for (const m of metrics) {
          if (!Number.isFinite(m.value)) continue;
          if (m.source === 'HITTRAX') sawHt = true;
          else if (m.source === 'FULL_SWING') sawFs = true;
          else if (m.source === 'BLAST_MOTION') sawBlast = true;
        }
        setHasFullSwingCsv(sawFs);
        setHasHitTraxCsv(sawHt);
        setHasBlastCsv(sawBlast);
      })
      .catch(() => {
        if (cancelled) return;
        setHasFullSwingCsv(false); setHasHitTraxCsv(false); setHasBlastCsv(false);
      });
    return () => { cancelled = true; };
  }, [player?.id, refreshKey, reportUploadIds]);

  /* The inline save flow that used to live here (grade state, a dirty
     check and a saveManual that wrote content.manualScores) is gone.
     It had already stopped being called from anywhere; coach grades are
     now entered on the report itself. */
  const shared: SharedHittingState = {
    diagnosisNotes, setDiagnosisNotes,
    topMetricsWithMiss, metricGrades, reportUploadIds,
    hasActiveFullSwingData, hasActiveBlastData, hasActiveHitTraxData,
    /* The Full Swing section resolves these itself — see the note on
       `activeManualBatted` in SharedHittingState. */
    activeManualBatted: activeManualBatted as unknown as Record<string, number | null>,
    manualFullSwingOn: !!activeManualModes.fullswing,
    activeManualHitTrax: activeManualHitTrax as unknown as Record<string, number | null>,
    manualHitTraxOn: !!activeManualModes.hittrax,
  };

  // Sub-tab nav rendered INSIDE the shared bubble at the top — pill-style buttons
  // so it reads obviously as a tab system at a glance.
  /* Sub-tab nav (Swing / Swing Decision) uses the shared TabBar
   * component — the same one rendered for the top-level athlete tabs
   * (Player Summary / Hitting / Pitching / …) on the page shell. Using
   * the component directly (instead of a hand-rolled inline pill nav)
   * guarantees the two bars look identical: same dark-navy gradient
   * container, same glowing-underline active state, same muted/text
   * color contrast. If the main TabBar's styling ever changes, the
   * sub-tab nav inherits it for free.
   *
   * The TabBar carries its own `margin-bottom: 18px` (sized for the
   * page-shell where it sits above breathing room). When dropped
   * inside the Hitting Grades bubble that 18px stacks on top of the
   * parent's `gap: 12` for ~30px of empty space — too loose. The
   * wrapping div with `marginBottom: -18` cancels the inner margin so
   * only the bubble's natural 12px gap remains, AND `marginTop: -4`
   * tightens against the bubble's 14px top padding so the TabBar reads
   * as the section's title row, not a floating island. */
  /* The Swing / Swing Decision sub-tab nav was previously composed
     here and passed into HittingGradeStack via a `subTabBar` prop. It
     now lives inline at the top center of the Hitting Snapshot bubble
     (see the JSX below) so it reads as the snapshot's primary toggle
     instead of an embedded row inside the right-side grade column. */

  return (
    <>
      <TabBarActions>
        {/* "+ Add Report" button retired — it now lives as the first
            row inside the ReportSelector dropdown below. */}
        {/* Top-level Download PDF — opens the Report PDF window with this
            tab's selected HITTING report ticked. */}
        <DownloadPdfButton
          onDownload={async () => pdfExport.open(activeHittingReport ? [activeHittingReport] : null)}
        />
        {pdfExport.dialog}
        {/* The Assessment selector moved OUT of this actions slot and into
            the Hitting Report header, where it now occupies the date chip's
            spot as a compact dropdown. See the header row below. */}
      </TabBarActions>

      {/* ── Top row: Spray Chart (left) + shared big bubble (right) ── */}
      <Section>
        {/* Outer bubble wrapping the Hitting Snapshot header + spray chart +
            grade bars + diagnosis notes — header sits INSIDE the bubble.
            Uses the shared profilePanel chrome so every player-profile
            tab reads with the same elevated-card treatment.
            `data-pdf-section="hitting-snapshot"` marks this node for the
            Summary tab's "Download PDF" capture flow. */}
        <div
          data-pdf-section="hitting-snapshot"
          className={aStyles.profilePanel}
          /* Override the inherited `.profilePanel` `padding: 1.4rem`
             on the TOP side only — coach-spec wants the gap between
             the bubble's top edge and the "Hitting Snapshot" title
             cut in half (1.4rem → 0.7rem). Other three sides keep
             the canonical 1.4rem so the snapshot's left / right /
             bottom rhythm stays in sync with every other dark-blue
             bubble across the app. */
          style={{ paddingTop: '10px', borderRadius: 28, boxShadow: 'var(--report-outer-shadow)' }}
        >
        {/* Title row — Hitting Snapshot label on the left, an
            auto-expanding divider hairline filling the right side,
            and the Swing / Swing Decision toggle absolutely
            centered horizontally + vertically inside the row so it
            sits in the middle of the header on the same vertical
            level as the "Hitting Snapshot" title. The toggle has no
            bubble chrome — it's a pair of plain text buttons with an
            accent-blue underline indicating the active sub-tab. */}
        <div style={{
          position: 'relative',
          display: 'flex',
          /* `flex-end` + the title row's own `padding-bottom` +
             `border-bottom` reproduces the Tool Grades rhythm
             exactly: title baseline sits 0.7rem above a full-width
             1px accent line, then 0.85rem of breathing room before
             the first inner row (Spray Chart + Grade Stack). */
          alignItems: 'flex-end',
          flexWrap: 'wrap',
          /* Phone: tighter gaps so title, logos, Upload, Live Results and
             the date all fit on ONE line. */
          gap: isPhone ? 6 : 12,
          paddingBottom: '0.7rem',
          marginBottom: '0.85rem',
          borderBottom: '1px solid var(--border)',
        }}>
          {/* Leading bat-and-ball icon retired — the Hitting Snapshot
              header now reads with the title text alone.
              The title text ITSELF doubles as the "switch to Swing
              view" button per coach-spec — click anywhere on
              "HITTING SNAPSHOT" → `setSubTab('swing')`. This
              replaces the standalone Swing toggle that used to live
              in the row's center. The title's display-font /
              italic / 20.7 px styling is unchanged; only a
              `cursor: pointer` + click handler is added on top so
              the title doubles as the Swing toggle target. */}
          <div
            className={aStyles.sectionTitle}
            role="button"
            tabIndex={0}
            onClick={() => setSubTab('swing')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setSubTab('swing');
              }
            }}
            /* Phone: centred on the row so its middle lines up with the
               middle of the logos beside it (desktop keeps the baseline). */
            style={{ cursor: 'pointer', alignSelf: isPhone ? 'center' : undefined }}
            title="Show Swing view"
          >
            <span className={aStyles.sectionTitleFirst}>Hitting</span>
            {' '}
            <span className={aStyles.sectionTitleAccent}>Report</span>
          </div>
          {/* Data providers -- HitTrax, Full Swing and Blast Motion marks
              right of the title, the way the TrackMan mark labels the
              Pitching Report. (Moved up from the Batted Ball / Swing
              Metrics bubble headers.) */}
          <span aria-hidden="true" style={{ display: 'inline-flex', gap: isPhone ? 3 : 5, alignSelf: isPhone ? 'center' : 'flex-end', marginBottom: isPhone ? 0 : 1, flexShrink: 0,
            /* Phone: the all-caps title's letters sit ~1.5px above its box's
               centre, so lift the logos to meet the letters' middle. */
            transform: isPhone ? 'translateY(-1.5px)' : undefined }}>
            {[<HitTraxLogo key="ht" />, <FullSwingLogo key="fs" />, <BlastLogo key="bl" />].map((logo) => (
              <span key={logo.key} style={{
                /* Exactly the TrackMan mark's box on the Pitching Report:
                   21x21, no border, so the logo artwork itself is 21px
                   (a 1px border had been shrinking it to 19px). */
                width: 21, height: 21, flex: '0 0 auto', display: 'inline-block',
              }}>{logo}</span>
            ))}
          </span>
          {/* Title-midline hairline — runs from immediately after
              the Live Results chip to the right edge of the bubble,
              vertically centered on the 20.7 px title via
              `alignSelf: flex-end` + `marginBottom: 12`. Matches
              the SectionHeader / Tool Grades / Pitch Report
              hairline treatment on every other dark-blue bubble. */}
          <div
            aria-hidden="true"
            style={{
              /* Hidden on a phone -- the room goes to the controls. */
              display: isPhone ? 'none' : undefined,
              flex: 1,
              height: 1,
              background: 'var(--border)',
              alignSelf: 'flex-end',
              marginBottom: 12,
            }}
          />
          {/* ── Assessment selector ──
              Sits exactly where the read-only date chip used to, at the
              top-right of the Hitting Report header: the date the coach was
              already reading IS now the control that changes it. `compact`
              renders it chip-sized (same 10px mono / 3px 9px padding /
              6px radius as the old chip) and `alignSelf: flex-end` + zero
              bottom margin keep it level with the Live Results button, so
              the row reads: Hitting Report · Live Results · Assessment.
              It carries the whole dropdown — report list, date-range
              presets, edit / download / delete — so nothing was lost by
              moving it out of the tab-bar actions slot. */}
          {/* Upload -- opens the data-file window for the report shown
              here (Blast / Full Swing / HitTrax / At-Bat), left of the
              report date. */}
          {/* Controls group: Upload (coaches) · Live Results · report date.
              Kept together and pushed right; on a narrow phone the whole
              group wraps under the title instead of running off the edge. */}
          <div style={{ display: 'flex', alignItems: 'flex-end', marginLeft: 'auto', alignSelf: 'flex-end' }}>
            {canEdit && activeHittingReport && (
              <div style={{ alignSelf: 'flex-end', marginBottom: 0, marginRight: isPhone ? 5 : 8 }}>
                <ReportFilesButton onClick={() => setUploadsOpen(true)} iconOnly={isPhone} />
              </div>
            )}
            {/* Live Results toggle — now sits right beside the report date
                dropdown (Upload, when shown, to its left). Click →
                flips `subTab` between 'swing' and 'decision'. When
                active (`subTab === 'decision'`) the button highlights
                blue; otherwise it reads as a muted chip. The matching
                "Swing" affordance lives on the snapshot's title text
                itself (the title's `onClick` above), so the two click
                targets sit side-by-side on the left of the header
                row. `alignSelf: flex-end` + `marginBottom: 8`
                baseline-aligns the button with the title's lower
                edge so they read as paired elements. */}
            <button
              type="button"
              onClick={() => setSubTab(subTab === 'decision' ? 'swing' : 'decision')}
              style={{
                /* Vertically center on the "Hitting Snapshot" title +
                   the white hairline that runs through the title's
                   mid-line. `alignSelf: flex-end` (inherited from
                   the row's `alignItems: flex-end`) anchors the
                   button's BOTTOM to the same baseline as the title.
                   Since the button's box height and the title's
                   line-box height are both ~22 px, sharing a baseline
                   puts their centers on the same horizontal axis.
                   The hairline runs ~1.5 px above the title's center,
                   so the button center reads as visually aligned with
                   BOTH simultaneously.

                   Don't use `alignSelf: center` — the row contains
                   other children with `marginBottom: 8` (date chip)
                   and `marginBottom: 12` (hairline) that push the
                   row's content-area center above the title's actual
                   center, so `alignSelf: center` would float the
                   button too high. */
                alignSelf: 'flex-end',
                marginBottom: 0,
                marginRight: isPhone ? 5 : 8,
                display: 'inline-flex',
                alignItems: 'center',
                padding: isPhone ? '3px 7px' : '3px 12px',
                borderRadius: 6,
                /* Resting state wears the Pitch Arsenal card surface
                   (`--bubble-chrome-bg` + `--border-light`) — the same chrome
                   the "4-Seam Fastball" card and the Assessment chip beside
                   this button carry — so the whole header row reads as one
                   material. The ACTIVE state keeps its blue tint: it's the
                   only signal that Live Results is the current view. */
                border: `1px solid ${subTab === 'decision' ? 'rgba(126,182,255,0.65)' : 'var(--border-light)'}`,
                background: subTab === 'decision' ? 'rgba(126,182,255,0.20)' : 'var(--bubble-chrome-bg)',
                /* Active text: pale blue reads on dark theme but vanishes on the
                   light-theme pale-blue chip — dark grey there to offset. */
                color: subTab === 'decision'
                  ? (isLight ? '#374151' : '#cfe0ff')
                  : 'var(--text-muted)',
                fontFamily: 'inherit',
                fontSize: rem(10),
                fontWeight: 700,
                letterSpacing: isPhone ? '0.05em' : '0.10em',
                textTransform: 'uppercase',
                cursor: 'pointer',
                transition: 'background 0.15s ease, color 0.15s ease, border-color 0.15s ease',
                whiteSpace: 'nowrap',
              }}
              title="Toggle between Swing view and Live Results view"
            >
              Live Results
            </button>
            <div style={{ alignSelf: 'flex-end', marginBottom: 0 }}>
              <ReportSelector
                compact
                reports={reports}
                reportTypes={['HITTING']}
                label="Hitting"
                shortDate={isPhone}
                isCoach={isCoach}
                selectedId={activeHittingReport?.id ?? null}
                onSelect={setSelectedHittingReport}
                onDeleted={onRefresh}
                onNewReport={props.onNewReport}
                onEdit={props.onEditReport}
                onDownload={(r) => pdfExport.open([r])}
                onRangeChange={handleRangeChange}
                sessions={sessionOptions}
                selectedSessionId={activeSession}
                onSessionSelect={setSessionId}
              />
            </div>
          </div>
          {/* Standalone Swing toggle retired per coach-spec — the
              "switch to Swing view" affordance now lives on the
              "Hitting Snapshot" title text itself (clickable via
              the `onClick` added above). Saves the center toggle
              real estate and the title's display-font typography
              doubles as the visual cue. The matching "Live Results"
              toggle still sits next to the date chip in this same
              header row. */}
        </div>
        {/* ── Vendor metric bubbles land here ──────────────────────────
            Full Swing / Blast Motion / HitTrax portal into this div from
            SwingTab (see HITTING_VENDOR_METRICS_ID), placing them above
            the spray chart the way Pitch Metrics leads the Pitch Report.

            Rendered UNCONDITIONALLY on the swing sub-tab: the portal
            resolves its target by id in an effect and renders nothing if
            it is missing, so gating this div on data would make the
            bubbles disappear silently. The wrapper is display:contents
            when empty, so it costs no layout when there is nothing to
            show — each bubble brings its own chrome and spacing. */}
        {subTab === 'swing' && (
          <div
            id={HITTING_VENDOR_METRICS_ID}
            style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 12 }}
          />
        )}
        {/* The right column now always carries the spray chart's Metric
            Readout, with Coach Reviews joining it below when the active
            report has attached reviews. Because it is never empty, the
            two-column split is unconditional — the readout sits beside the
            chart on every report rather than only on ones with reviews.
            (`snapshotSplit` collapses to one column under 768px, so phones
            keep stacking the readout under the chart.) */}
        <div
          /* Two columns ONLY when the Strike Zone map is actually there to
             fill the second one. `styles.snapshotSplit` hard-codes
             `repeat(2, 1fr)`, so leaving it on while the right column is
             absent would strand the spray chart at half width with a hole
             beside it. Dropping the class lets the inline `1fr` win. */
          /* Spray · Strike Zone · Point of Impact: three across on wide
             screens, POI under the Strike Zone on mid widths, all stacked
             on phones (see .snapshotSplit3). */
          className={showStrikeZone && showPoi ? styles.snapshotSplit3 : (showStrikeZone || showPoi) ? styles.snapshotSplit : undefined}
          style={{
          display: 'grid',
          gridTemplateColumns: showStrikeZone || showPoi ? undefined : '1fr',
          /* Two-column split on desktop: Spray Chart (left) + Grade
             Stack / Coach Reviews (right). `alignItems: stretch`
             forces both columns to the same height (= max natural);
             the Coach Reviews bubble's `flex: 1, minHeight: 0` then
             grows to land its bottom edge flush with the spray
             chart's bottom.

             The column template lives in `styles.snapshotSplit` (NOT
             inline) so a `@media (max-width: 768px)` rule can collapse
             it to a SINGLE column on phones — that drops the Grade
             Stack (Swing / Quality of Contact / Mechanical Grades)
             directly UNDER the spray chart instead of squeezing it
             into a ~170 px right rail (which pinched the grade chips
             unreadably narrow). Inline `gap` / `alignItems` / `display`
             stay here so desktop rendering is pixel-identical. */
          gap: 18,
          alignItems: 'stretch',
        }}>
          {/* Left — spray chart (and, on the Swing Decision sub-tab,
              the Results GradeRow lifted out from the right-column
              GradeStack so it sits directly UNDER the chart that
              visualises its data). Spray data source flips with the
              active sub-tab: Swing uses the assessment uploads
              (Blast + HitTrax + Full Swing); Swing Decision uses
              the new at-bat live-data Full Swing CSV + the live
              tracker's per-AB sprayX/sprayY points. */}
          <div className={styles.areaSpray} style={{
            minWidth: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}>
            {subTab === 'decision' ? (
              /* Swing Decision view — Results + Spray Chart combined
                 into ONE bubble with a single warm-grey footprint.
                 Both inner components render with `noOuterChrome` so
                 their own bubble surfaces drop away, and this
                 wrapper supplies the unified Movement-Plot chrome
                 (gradient + border + radius). Internal layout: title
                 row (Results) → accent rules → chip strip → spray
                 chart, all on one continuous surface. */
              <div style={{
                background:
                  'radial-gradient(ellipse at 0% 0%, rgba(126,134,144,0.07) 0%, transparent 55%),' +
                  'radial-gradient(ellipse at 100% 100%, rgba(126,134,144,0.05) 0%, transparent 55%),' +
                  'linear-gradient(180deg, rgba(255,255,255,0.032) 0%, rgba(255,255,255,0.008) 100%)',
                border: '1px solid var(--border-light)',
                borderRadius: 12,
                /* Inner padding controls the Results-section breathing
                   room AND the chart's top inset (the chart itself
                   has no outer padding when `noOuterChrome` is on).
                   Bottom padding bumped 12 → 22 → 36 to trim the
                   chart's bottom edge a total ~24 px so the bubble
                   sits cleanly above the Overall bubble's bottom
                   instead of pushing past it. */
                padding: '10px 14px 36px',
                display: 'flex', flexDirection: 'column', gap: 8,
                /* Grow the combined bubble to fill the left column's
                   stretched height (the parent grid uses
                   `alignItems: 'stretch'`, so left + right columns
                   are the same height). Combined with the chart's
                   own `flex: 1` below, the chart's bottom aligns
                   with the right column's bottom (Overall bubble).
                   `minHeight: 0` lets flex children shrink past
                   their content-driven minimum. */
                flex: 1,
                minHeight: 0,
              }}>
                <SwingDecisionResultsRow
                  topMetrics={topMetricsWithMiss}
                  metricGrades={metricGrades}
                  noOuterChrome
                />
                {/* Flex-grow wrapper around the chart so it expands
                   to fill the bubble height past the Results
                   section, landing its bottom edge flush with the
                   right column's Overall bubble. */}
                <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
                  <SprayChartView
                    playerId={player.id}
                    refreshKey={refreshKey}
                    /* Decision pulls the at-bat batted-ball slots (Full
                       Swing + HitTrax) and overlays live-tracker AtBat
                       sprayX/sprayY points on top. */
                    reportUploadIds={decisionUploadIds}
                    compact
                    onDataRangeChange={setSprayDateLabel}
                    hideReadout
                    hideFilters
                    /* Exit Velo gradient legend retired in the combined
                       bubble — the Results row above already conveys
                       the outcome breakdown, and the spray dots paint
                       by outcome (red GB / blue LD+Barrel / green FB)
                       not by EV in this view. */
                    hideColorBar
                    /* Inner chart has no chrome — the wrapper above
                       supplies the unified bubble surface. */
                    noOuterChrome
                  />
                </div>
              </div>
            ) : (
              /* Swing sub-tab — Results NOT lifted into this column,
                 SprayChartView keeps its full chrome + Metric Readout
                 + filter card. */
              <SprayChartView
                playerId={player.id}
                refreshKey={refreshKey}
                reportUploadIds={effectiveSwingUploadIds}
                /* Only the report's own uploads here. Live at-bats belong
                   to no report, so they'd appear on every Hitting report
                   (even a blank one); they plot on Live Results instead. */
                includeLiveAtBats={false}
                compact
                onDataRangeChange={setSprayDateLabel}
                sliceAggregate={aggInfo?.mode === 'average'}
                /* No `readoutTargetId` — the EV / LA / BS / DIST / SQ%
                   readout renders in its default inline position INSIDE the
                   chart bubble, per coach spec. The right-hand column now
                   belongs to the Strike Zone map. */
              />
            )}
          </div>
          {/* Right column — the Strike Zone damage map, sharing the row
              with the spray chart: where the pitch was, beside where the
              ball went. `snapshotSplit` collapses to one column under
              768px, so on phones the map simply stacks under the chart. */}
          {subTab === 'swing' && (
          <div className={styles.areaZone} style={{
            minWidth: 0,
            /* Hidden, NOT unmounted: the view has to stay mounted to keep
               re-reporting `zoneEmpty` when the coach switches reports.
               Unmounting would freeze the flag at its last value and a
               report that does carry zone data would never reappear. */
            display: zoneEmpty ? 'none' : 'flex',
            flexDirection: 'column',
            gap: 14,
          }}>
            <div
              /* Header card (see SprayChartView): title bar + padding vars. */
              data-head-card=""
              style={{
              minWidth: 0,
              ...movementPlotBubbleStyle,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              padding: 11,
              ['--hc-pt' as string]: '11px',
              ['--hc-px' as string]: '11px',
              /* Fill the column so the map's bubble bottom lands level with
                 the spray chart's, the way Coach Reviews used to. */
              flex: 1,
              minHeight: 0,
            }}>
              <SectionHeader title="Strike Zone" compact align="left" />
              <StrikeZoneDamageView
                playerId={player.id}
                refreshKey={refreshKey}
                reportUploadIds={effectiveSwingUploadIds}
                onEmptyChange={setZoneEmpty}
              />
            </div>
          </div>
          )}
          {/* Point of Impact — where each ball was hit relative to the
              plate (HitTrax POI upload). Hidden, not unmounted, for the
              same reason as the Strike Zone column. */}
          {subTab === 'swing' && (
          <div className={styles.areaPoi} style={{
            minWidth: 0,
            display: showPoi ? 'flex' : 'none',
            flexDirection: 'column',
          }}>
            <div
              data-head-card=""
              style={{
              minWidth: 0,
              ...movementPlotBubbleStyle,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              padding: 11,
              ['--hc-pt' as string]: '11px',
              ['--hc-px' as string]: '11px',
              flex: 1,
              minHeight: 0,
            }}>
              <SectionHeader title="Point of Impact" compact align="left" />
              <PointOfImpactView
                playerId={player.id}
                refreshKey={refreshKey}
                hittraxUploadIds={poiFromHitTraxIds}
                poiUploadIds={poiFromPoiCardIds}
                onEmptyChange={setPoiEmpty}
              />
            </div>
          </div>
          )}
        </div>

        {/* Coach Reviews — moved OUT of the snapshot's right column and
            under BOTH the spray chart and the Strike Zone map, so the
            attached clips run the full snapshot width instead of being
            squeezed into a side rail. */}
          {(() => {
            if (!activeHittingReport || attachedReviewIds.length === 0) return null;
            const attachedVideos = playerVideos.filter((v) => attachedReviewIds.includes(v.id));
            if (attachedVideos.length === 0) return null;
            return (
              /* Video clips can't print: left out of the Summary PDF.
                 Header card like the Spray Chart / Strike Zone / Point of
                 Impact bubbles: a darker title bar on top, the lighter body
                 holding the clips (see [data-head-card] in page.module.css). */
              <div data-pdf-hide="" data-head-card="" style={{
                minWidth: 0,
                ...movementPlotBubbleStyle,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
                padding: 11,
                ['--hc-pt' as string]: '11px',
                ['--hc-px' as string]: '11px',
                flex: 1,
                minHeight: 0,
                overflow: 'hidden',
                /* Same 18px gap above (to the spray chart row) as the
                   Hitting Notes wrapper leaves below it. */
                marginTop: 18,
              }}>
                <SectionHeader title="Coach Reviews" compact align="left" />

                {/* Inner video grid — no surface of its own now
                    that the outer Swing-bubble supplies the
                    chrome. Just a scroll container for the tile
                    grid.

                    The bubble around this grid now stretches to
                    fill the right column (so its bottom locks
                    onto the spray chart's bottom via
                    `alignItems: stretch`). To keep the VISIBLE
                    video content compact, this grid caps itself
                    at `maxHeight: 200px` with `overflow-y: auto`.
                    Any extra bubble height (beyond what title +
                    hairlines + ≤200 px grid occupy) becomes
                    empty bubble chrome below the grid — which
                    reads as a natural extension of the warm-grey
                    surface rather than visible whitespace,
                    because there's no inner background change
                    between the grid area and the bottom of the
                    bubble. */}
                <div style={{
                  flexShrink: 0,
                  /* No height cap / inner scroll: the bubble is full width
                     now and the tiles are compact, so it simply grows to
                     show every clip (a phone wraps them onto more rows). */
                  display: 'grid',
                  /* Column minimum nudged 110 → 107 (~ 3 % tighter)
                     so the tiles inside also shrink ~ 3 % when
                     auto-fill packs them, keeping the contents of
                     the bubble in proportion. Gap dropped 8 → 7
                     for the same reason. */
                  gridTemplateColumns: 'repeat(auto-fill, minmax(107px, 1fr))',
                  gridAutoRows: 'max-content',
                  gap: 7,
                }}>
                  {bundleVideos(attachedVideos).map((b) => (
                    <VideoBundleCard
                      themed
                      compact
                      key={b.key}
                      videos={b.videos}
                      size="sm"
                      playerId={player.id}
                      recordingCategory="HITTING"
                      onUploaded={onRefresh}
                      reports={hittingReports}
                      /* Suppress the per-tile category-tinted
                         "eyebrow" label (the blue/orange/teal
                         caption at the top of each VideoBundleCard
                         that reads "Coach Review - Hitting - …").
                         That label is redundant inside the
                         snapshot's Coach Reviews bubble because
                         the panel's own white header above already
                         tells the coach what they're looking at.
                         The label is left intact for every other
                         caller of VideoBundleCard (Pitching tab,
                         Defense tab, Videos library, etc.). */
                      hideLabel
                    />
                  ))}
                </div>
              </div>
            );
          })()}

        {/* Full-width Diagnosis Notes — sits below BOTH the spray chart
            and the grade stack so the coach has the entire Snapshot
            width to write longer observations. Rendered on BOTH
            sub-tabs but bound to different fields:
              • Swing          → `diagnosisNotes`        (report.notes / content.diagnosisNotes)
              • Swing Decision → `swingDecisionNotes`    (content.swingDecisionNotes)
            so a player can carry independent notes for each lens of
            the snapshot on the same HITTING report. */}
        <div style={{ marginTop: 18 }}>
          <NoteBlock
            label="Hitting Notes"
            value={subTab === 'decision' ? swingDecisionNotes : diagnosisNotes}
            onChange={subTab === 'decision' ? setSwingDecisionNotes : setDiagnosisNotes}
            placeholder={subTab === 'decision'
              ? 'Swing-decision observations — pitch-recognition, zone discipline, chase tendencies, two-strike approach…'
              : 'Mechanical observations — load, posture, slot, sequencing, body line, swing decisions you noticed…'
            }
            editable={canEdit}
            rows={5}
            /* `largeLabel` swaps the Font-D eyebrow for Font B
               so this label visually matches the "Pitching Notes"
               eyebrow over in the Pitching tab. Label text also
               renamed "Diagnosis Notes" → "Hitting Notes" per spec. */
            largeLabel
          />
          {canEdit && activeHittingReport && (
            <SaveBar
              dirty={notesDirty}
              saving={notesSaving}
              savedAt={notesSavedAt}
              error={notesError}
              onSave={() => void saveHittingNotes()}
            />
          )}
          {/* Private Coach Notes -- right under the notes; renders nothing
              for players, and the API strips them from players' reports. */}
          {activeHittingReport && <CoachNotesInline report={activeHittingReport} onSaved={onRefresh} />}
        </div>
        </div>{/* /outer snapshot bubble */}
      </Section>

      {/* Coach Reviews panel previously lived here as a standalone
          Section below the snapshot. Moved INTO the snapshot bubble
          (between Coach Diagnosis and Hitting Notes) per coach-spec
          so the per-report attached clips sit in the gap between
          those two sections instead of breaking the snapshot rhythm. */}

      {/* ── Live At-Bats (Phase 6) — only on the Swing Decision view.
          Replaces the retired `atbat_fullswing` CSV pipeline; this
          section now reads directly from the Live Session AtBat rows
          captured via the /live tools. Filter chips switch the
          server `limit` / `since` parameters; the vs-LHP / vs-RHP
          chip pair filters by the `pitcherHandedness` snapshot. */}
      {subTab === 'decision' && (
        <Section>
          <LiveAtBatsList
            hitterId={player.id}
            title="Live At-Bats"
            canDelete={isCoach}
          />
        </Section>
      )}

      {/* ── Sub-tab content ──
          Swing sub-tab still renders the Full Swing / Blast grids
          below the snapshot. Swing Decision sub-tab is intentionally
          empty below the snapshot — everything that used to render
          there (the discipline-grid SwingDecisionTab) was retired so
          the snapshot bubble alone tells the Swing Decision story,
          backed by the spray chart's at-bat data + the
          Swing-Decision-specific diagnosis notes inside it. */}
      {subTab === 'swing' && <SwingTab {...props} topMetrics={topMetricsWithMiss} shared={shared} />}

      {/* ── Main Video gallery — BOTTOM-most section on the Hitting
          tab. Now caps at 10 most-recent tiles (2 rows × 5 columns);
          overflow lives in the dedicated all-videos page reached via
          the Videos button next to Download.
          Per coach-spec, Coach Reviews now populate HERE TOO (in
          addition to the dedicated bubble near Coach Grades up
          above) — the prior `!attachedReviewIds.includes(v.id)`
          exclusion was retired so a coach can find a narrated
          review from either the per-report panel OR the main
          Video gallery without hunting. Still gated to the Swing
          sub-tab since Swing Decision doesn't carry session video. */}
      {subTab === 'swing' && (() => {
        const videoIds = getReportVideoIds(activeHittingReport ?? null);
        const reportIdForVideos = (activeHittingReport ?? null)?.id ?? null;
        const reportVideos = playerVideos.filter(v =>
          (videoIds.includes(v.id) || v.category === 'HITTING')
        ).sort((a, b) => {
          const aR = a.title.startsWith('Coach Review') ? 0 : 1;
          const bR = b.title.startsWith('Coach Review') ? 0 : 1;
          return aR - bR;
        });
        const contentVideos = getReportContentVideos(activeHittingReport ?? null);
        /* Count clips still uploading, or a report whose only videos are
                   mid-flight renders "No video data" over the placeholders. */
        const pendingForReport = uploadQueue.jobs.filter(j => j.reportId === reportIdForVideos);
        const hasVideos = reportVideos.length > 0 || contentVideos.length > 0 || pendingForReport.length > 0;
        return (
          <Section>
            <div
              data-pdf-section="hitting-video"
              className={aStyles.profilePanel}
              style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
            >
              <SectionHeader
                title="Video"
                rightSlot={canUploadVideo && activeHittingReport
                  ? <ReportVideoUploadButton report={activeHittingReport} playerId={player.id} category="HITTING" />
                  : undefined}
              />
              {hasVideos ? (
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
                  gridAutoRows: 'max-content',
                  gap: 12,
                  marginBottom: 24,
                }}>
                  {/* Cap at 10 most-recent tiles (2 rows × 5 cols);
                      overflow lives in the all-videos page. */}
                  {/* Clips still uploading, in the slot their finished card will take. */}
                  <PendingVideoCards reportId={reportIdForVideos} />
                  {bundleVideos(reportVideos).slice(0, 10).map((b) => {
                    return (
                      <VideoBundleCard
                        themed
                        key={b.key}
                        videos={b.videos}
                        size="md"
                        playerId={player.id}
                        recordingCategory="HITTING"
                        onUploaded={onRefresh}
                        reports={hittingReports}
                      />
                    );
                  })}
                  {reportVideos.length === 0 && contentVideos.map((v, i) => (
                    <VideoPlaceholder
                      key={`content-${i}`} tag="HITTING"
                      title={v.name.replace(/\.[^.]+$/, '')}
                      subtitle={`${(v.size / 1024 / 1024).toFixed(1)} MB`} size="md"
                      videoUrl={v.url}
                      playerId={player.id}
                      recordingCategory="HITTING"
                    />
                  ))}
                </div>
              ) : (
                <div className={styles.emptyMsg}>No video data.</div>
              )}
            </div>
          </Section>
        );
      })()}

      {uploadsOpen && activeHittingReport && user && (
        <ReportUploadsDialog
          player={player}
          userId={(user as any).id || (user as any).sub}
          report={activeHittingReport}
          onClose={() => setUploadsOpen(false)}
          onSaved={() => onRefresh?.()}
        />
      )}
    </>
  );
}
