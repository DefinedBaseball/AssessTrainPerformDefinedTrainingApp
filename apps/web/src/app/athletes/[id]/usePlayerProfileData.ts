'use client';

/* ─────────────────────────────────────────────────────────────────────
   usePlayerProfileData — the single fetch behind every surface that
   renders profile content.

   Extracted from the profile page when the Player Summary moved onto the
   player's Dashboard: both now need the same bundle (player + metrics,
   top metrics, per-report progress series, videos, reports), and having
   two copies of this fetch would guarantee they drift apart.

   Everything is fetched in one Promise.all so the page paints once
   instead of popping in piecemeal. Non-critical calls swallow their own
   errors and fall back to empty — only `getPlayer` failing is treated as
   a real error, since without the player there's nothing to render.
   ───────────────────────────────────────────────────────────────────── */

import { useEffect, useState, useCallback, useRef } from 'react';
import * as api from '@/lib/api';
import type { Metric, Player, ProgressPoint, Video } from '@/lib/api';
import type { ReportSummary } from './helpers';
import { setGradingAthlete } from '@/lib/age-norms';

/* Metric keys the trend charts plot. Fetched with source 'REPORT': one point
   per session (upload or manual entry) for Hitting / Pitching, one per
   report for the rest; rows no report holds never reach a trend line. */
export const PROGRESS_METRICS = [
  // Hitting
  'max_exit_velo', 'max_bat_speed', 'avg_exit_velo', 'avg_bat_speed',
  'bat_speed', 'smash_factor', 'launch_angle', 'attack_angle', 'distance',
  'squared_up_pct', 'plane_angle', 'rotational_accel_g', 'time_to_contact',
  // Defense
  'infield_velo', 'outfield_velo', 'catcher_velo', 'pop_time', 'exchange_time',
  // Pitching
  'fb_max_velo', 'fb_avg_velo', 'spin_rate', 'h_break', 'v_break', 'sprint_60',
  // Speed (Physical / defense sprint trends — 60-yd + 10-yd dash)
  'sprint_10',
  // Strength
  'jump_height', 'broad_jump', 'squat_max', 'bench_max', 'deadlift_max',
  // Vision
  'vizual_edge_overall', 'vizual_edge_convergence', 'vizual_edge_divergence',
  'vizual_edge_tracking', 'vizual_edge_recognition',
];

export interface PlayerProfileData {
  player: (Player & { metrics: Metric[] }) | null;
  topMetrics: Record<string, { value: number; unit: string; recordedAt: string }>;
  progressData: Record<string, ProgressPoint[]>;
  videos: Video[];
  /** Refetch just the videos — see the note on the implementation. */
  refreshVideos?: () => Promise<void>;
  reports: ReportSummary[];
  colleges: api.College[];
  loading: boolean;
  error: string | null;
}

export function usePlayerProfileData(
  playerId: string | null | undefined,
  opts?: {
    /** Gate the fetch until auth has resolved. Defaults to true. */
    enabled?: boolean;
    /** Bump to force a refetch (the profile page's refresh mechanism). */
    refreshKey?: number;
    /** Colleges back the commitment badge's logo lookup — only the profile
     *  header needs them, so callers that don't render it can skip the
     *  request entirely. Defaults to true. */
    withColleges?: boolean;
  },
): PlayerProfileData {
  const enabled = opts?.enabled ?? true;
  const refreshKey = opts?.refreshKey ?? 0;
  const withColleges = opts?.withColleges ?? true;

  const [player, setPlayer] = useState<(Player & { metrics: Metric[] }) | null>(null);
  const [topMetrics, setTopMetrics] = useState<PlayerProfileData['topMetrics']>({});
  const [progressData, setProgressData] = useState<PlayerProfileData['progressData']>({});
  const [videos, setVideos] = useState<Video[]>([]);
  const [reports, setReports] = useState<ReportSummary[]>([]);
  const [colleges, setColleges] = useState<api.College[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** The player whose bundle is currently loaded -- see the effect below. */
  const loadedForRef = useRef<string | null>(null);

  /* Exit velo / bat speed colours grade against this athlete's age group
     (lib/age-norms). Set during render -- before any child tab renders
     and grades -- so the first paint already uses the right age. */
  setGradingAthlete(player?.birthDate ?? null, player?.gradYear ?? null);

  useEffect(() => {
    if (!enabled || !playerId) return;
    let cancelled = false;
    /* Only a player's FIRST load shows the loading state. A refresh of the
       same player (a refreshKey bump after any save) refetches in the
       background instead: flipping `loading` swaps the page for the
       loading screen, which unmounts every tab -- throwing away unsaved
       text in the in-tab notes boxes, the report the coach had selected,
       and their scroll position. */
    const background = loadedForRef.current === playerId;
    if (!background) {
      setLoading(true);
      setError(null);
    }

    /* One request for every trend series (it was one request per metric --
       33 on each load and on every refresh after a save). */
    const progressPromise = api.getMetricProgressBatch(playerId, PROGRESS_METRICS, 'REPORT')
      .catch(() => ({} as PlayerProfileData['progressData']));

    Promise.all([
      api.getPlayer(playerId),
      api.getTopMetrics(playerId).catch(() => ({})),
      api.getPlayerVideos(playerId).catch(() => []),
      api.getPlayerReports(playerId).catch(() => []),
      progressPromise,
      withColleges
        ? api.getCollegesCached().catch(() => [] as api.College[])
        : Promise.resolve([] as api.College[]),
    ]).then(([p, top, vids, reps, progress, colls]) => {
      if (cancelled) return;
      setPlayer(p);
      setTopMetrics(top);
      setVideos(vids);
      setReports(reps as ReportSummary[]);
      setColleges(colls);
      const pd: Record<string, ProgressPoint[]> = {};
      for (const [mt, data] of Object.entries(progress)) { if (data?.length) pd[mt] = data; }
      setProgressData(pd);
      setLoading(false);
      loadedForRef.current = playerId;
    }).catch((err: Error) => {
      if (cancelled) return;
      /* A failed BACKGROUND refresh keeps what is on screen -- replacing the
         profile with an error page would unmount the tabs just the same. */
      if (background) {
        console.warn('Profile refresh failed; keeping the loaded data.', err);
        return;
      }
      setError(err.message || 'Failed to load player');
      setLoading(false);
    });

    return () => { cancelled = true; };
  }, [enabled, playerId, refreshKey, withColleges]);

  /**
   * Refetch ONLY the video list.
   *
   * A background upload finishing changes exactly one thing — the clips on
   * this player. Bumping `refreshKey` for that would re-run the whole
   * bundle (player, metrics, reports, every progress series) and remount
   * the tabs underneath the coach, throwing away their scroll position and
   * whichever report they had open. This swaps just the slice that changed.
   */
  const refreshVideos = useCallback(async () => {
    if (!enabled || !playerId) return;
    try {
      const vids = await api.getPlayerVideos(playerId);
      setVideos(vids);
    } catch {
      /* Leave the existing list alone — a failed refresh must not blank
         the section the coach is looking at. */
    }
  }, [enabled, playerId]);

  return { player, topMetrics, progressData, videos, reports, colleges, loading, error, refreshVideos };
}
