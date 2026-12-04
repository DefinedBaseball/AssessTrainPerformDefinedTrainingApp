'use client';

import { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useAuth } from '@/lib/auth-context';
import * as api from '@/lib/api';
import type { LeaderboardEntry } from '@/lib/api';
import styles from './page.module.css';
import eduStyles from '../education/page.module.css';
import dashStyles from '../page.module.css';
import theme from '../dashTheme.module.css';
import { EduHeader, IconPodium } from '../education/EduHeader';
import { LEADERBOARD_METRIC_TYPES } from '@/lib/leaderboard-metrics';

/* ── Metric definitions ── */

/* Every board; Settings -> Leaderboards picks which ones show. */
const METRIC_TYPES = LEADERBOARD_METRIC_TYPES;

type MetricDef = (typeof METRIC_TYPES)[number];

/* All Age Groups: the top few of each class, eight classes from this year. */
const AGE_GROUP_COUNT = 8;
const AGE_GROUP_TOP = 5;

/** One board's rows. `compact` = the smaller per-class cards. */
function RankTable({ entries, metric, metricKey, compact = false }: {
  entries: LeaderboardEntry[];
  metric: MetricDef | undefined;
  metricKey: string;
  compact?: boolean;
}) {
  return (
    <table className={`${styles.table} ${compact ? styles.tableCompact : ''}`}>
      <thead>
        <tr>
          <th className={styles.thRank}>Rank</th>
          <th className={styles.thPlayer}>Player</th>
          <th className={styles.thValue}>{compact ? (metric?.unit || '') : (metric?.label || metricKey)}</th>
        </tr>
      </thead>
      <tbody>
        {entries.map((e, i) => (
          <tr key={e.id} className={styles.row}>
            <td className={styles.tdRank}>
              <span className={`${styles.rank} ${i < 3 ? styles[`rank${i + 1}` as keyof typeof styles] : ''}`}>
                {e.rank}
              </span>
            </td>
            <td className={styles.tdPlayer}>
              {e.player ? (
                <Link href={`/athletes/${e.playerId}`} className={styles.playerLink}>
                  <span className={styles.playerAvatar}>
                    {e.player.profilePhoto ? (
                      <img
                        src={e.player.profilePhoto}
                        alt=""
                        className={styles.avatarImg}
                      />
                    ) : (
                      <>{e.player.firstName?.[0]}{e.player.lastName?.[0]}</>
                    )}
                  </span>
                  <span className={styles.playerInfo}>
                    <span className={styles.playerName}>
                      {e.player.firstName} {e.player.lastName}
                    </span>
                    <span className={styles.playerMeta}>
                      {e.player.positions || '—'}
                      {e.player.collegeCommit && (
                        <span className={styles.commit}> · {e.player.collegeCommit}</span>
                      )}
                    </span>
                  </span>
                </Link>
              ) : (
                <span className={styles.unknownPlayer}>Unknown Player</span>
              )}
            </td>
            <td className={styles.tdValue}>
              <span className={styles.value}>
                {metric?.unit === 'sec' ? e.value.toFixed(2) : e.value.toFixed(1)}
              </span>
              {!compact && <span className={styles.unit}>{metric?.unit}</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function LeaderboardPage() {
  const router = useRouter();
  const { user, isLoading } = useAuth();

  // Data
  const [gradYears, setGradYears] = useState<number[]>([]);
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [recomputing, setRecomputing] = useState(false);

  // Filters
  /* Opens on All Ages (sentinel 0 -- every class ranked together). */
  const [gradYear, setGradYear] = useState<number | null>(0);
  const [metricType, setMetricType] = useState('max_exit_velo');
  /* Settings -> Leaderboards: which boards show, and whether athletes may
     see the page at all. */
  const [lbSettings, setLbSettings] = useState<api.LeaderboardSettings | null>(null);
  const shownMetrics = useMemo(
    () => (lbSettings ? METRIC_TYPES.filter((m) => lbSettings.metrics.includes(m.key)) : METRIC_TYPES),
    [lbSettings],
  );
  useEffect(() => {
    if (!user) return;
    api.getLeaderboardSettings().then(setLbSettings).catch(() => {});
  }, [user]);
  /* If the open board was turned off, move to the first one still shown. */
  useEffect(() => {
    if (shownMetrics.length && !shownMetrics.some((m) => m.key === metricType)) setMetricType(shownMetrics[0].key);
  }, [shownMetrics, metricType]);
  /* All Age Groups: every class side by side (top 5 each) instead of one
     class's full board. The page opens on it; turning it off shows one
     board, starting on All Ages. */
  const [allGroups, setAllGroups] = useState(true);
  const [groupEntries, setGroupEntries] = useState<Record<number, LeaderboardEntry[]>>({});
  const [groupsLoading, setGroupsLoading] = useState(false);
  /* Always eight classes, starting with the first class still to graduate
     (next calendar year's -- this year's class has graduated; it stays
     pickable at the bottom of the single-board drop-down). */
  const ageGroupYears = useMemo(() => {
    const first = new Date().getFullYear() + 1;
    return Array.from({ length: AGE_GROUP_COUNT }, (_, i) => first + i);
  }, []);

  // Auth guard
  useEffect(() => {
    if (!isLoading && !user) router.replace('/login');
  }, [isLoading, user, router]);

  // Load available grad years (both roles). No recompute on page load: the
  // server rebuilds the boards whenever results change (report saves, CSV
  // imports, a class change), so the stored rankings are already current.
  // The coach's Recompute button is still there for a manual rebuild.
  useEffect(() => {
    if (!user) return;
    // Dedicated endpoint returns just the year numbers so PLAYERS can build the
    // dropdown too — the coach-only player list left their board blank before.
    api.getLeaderboardGradYears().then(setGradYears).catch(() => setGradYears([]));
  }, [user]);

  // Available grad years for the dropdown (from the grad-years endpoint).
  const availableGradYears = useMemo(() => {
    return [...new Set(gradYears)].sort((a, b) => a - b);
  }, [gradYears]);

  /* Drop-down order: All Ages, then the classes still to graduate (next
     year's first), College, Professional, and last the classes that have
     already graduated -- this calendar year and earlier, newest first --
     kept so they can still be compared. Same line as the All Age Groups
     view, which starts at next year's class. */
  const gradYearOptions = useMemo(() => {
    const thisYear = new Date().getFullYear();
    const isClass = (y: number) => y !== api.GRAD_COLLEGE && y !== api.GRAD_PRO;
    const classes = availableGradYears.filter(isClass);
    return {
      upcoming: classes.filter((y) => y > thisYear),
      previous: classes.filter((y) => y <= thisYear).sort((a, b) => b - a),
    };
  }, [availableGradYears]);

  // Fetch the leaderboard: the precomputed rankings (a fast indexed read).
  const fetchLeaderboard = useCallback(() => {
    if (!user || gradYear === null) return;
    setLoading(true);
    api.getLeaderboard(gradYear, metricType)
      .then(data => { setEntries(data); setLoading(false); })
      .catch(() => { setEntries([]); setLoading(false); });
  }, [user, gradYear, metricType]);

  useEffect(() => { fetchLeaderboard(); }, [fetchLeaderboard]);

  /* Each class's top 5 for the chosen metric, fetched together. */
  const fetchAgeGroups = useCallback(() => {
    if (!user || !allGroups) return;
    setGroupsLoading(true);
    Promise.all(ageGroupYears.map(y =>
      api.getLeaderboard(y, metricType, AGE_GROUP_TOP)
        .then(rows => [y, rows] as const)
        .catch(() => [y, [] as LeaderboardEntry[]] as const),
    ))
      .then(pairs => setGroupEntries(Object.fromEntries(pairs)))
      .finally(() => setGroupsLoading(false));
  }, [user, allGroups, ageGroupYears, metricType]);

  useEffect(() => { fetchAgeGroups(); }, [fetchAgeGroups]);

  // Recompute handler (coach only)
  const handleRecompute = async () => {
    if (recomputing) return;
    setRecomputing(true);
    try {
      await api.recomputeLeaderboard();
      // Re-fetch current view after recompute
      fetchLeaderboard();
      fetchAgeGroups();
    } catch {
      // silently fail
    } finally {
      setRecomputing(false);
    }
  };

  /* ── Full screen (coaches) ──
     Same idea as the Program board: the rankings go edge-to-edge for the
     facility TV, with a title in place of the drop-downs. Tracked through
     fullscreenchange so Escape also brings the page back. */
  const displayRef = useRef<HTMLDivElement>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  useEffect(() => {
    const onChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);
  const enterFullscreen = () => {
    const el = displayRef.current as any;
    if (!el) return;
    const req = el.requestFullscreen ?? el.webkitRequestFullscreen ?? el.msRequestFullscreen;
    if (req) Promise.resolve(req.call(el)).catch(() => {});
  };
  const exitFullscreen = () => {
    const d = document as any;
    const exit = d.exitFullscreen ?? d.webkitExitFullscreen ?? d.msExitFullscreen;
    if (exit) Promise.resolve(exit.call(d)).catch(() => {});
  };

  const activeMetric = METRIC_TYPES.find(m => m.key === metricType);
  const isCoach = user?.role === 'COACH';

  if (isLoading || !user) return null;

  if (!isCoach && lbSettings && !lbSettings.athletesCanView) {
    return (
      <div className={`${eduStyles.page} ${dashStyles.coachDash}`}>
        <EduHeader tone="light" chipInline icon={<IconPodium />} eyebrow="Rankings" title="Leaderboards" />
        <div className={theme.bubble} style={{ padding: 20 }}>
          <p className={styles.noYears}>Leaderboards aren&apos;t available right now.</p>
        </div>
      </div>
    );
  }

  return (
    <div className={`${eduStyles.page} ${dashStyles.coachDash}`}>
      {/* ── Header ── */}
      <EduHeader
        tone="light"
        chipInline
        icon={<IconPodium />}
        eyebrow="Rankings"
        title="Leaderboards"
        actions={
          <div className={styles.headerActions}>
            {/* Toggles between one class's full board and every class's
                top 5 side by side. */}
            <button
              type="button"
              className={`${styles.recomputeBtn} ${allGroups ? eduStyles.sportTabActive : theme.field} ${theme.firm}`}
              onClick={() => setAllGroups(v => !v)}
              aria-pressed={allGroups}
            >
              All Age Groups
            </button>
            {isCoach && (
              <button
                className={`${styles.recomputeBtn} ${theme.field} ${theme.firm}`}
                onClick={handleRecompute}
                disabled={recomputing}
              >
                {recomputing ? (
                  <><span className={styles.recomputeSpinner} /> Recomputing...</>
                ) : (
                  '↻ Recompute Rankings'
                )}
              </button>
            )}
          </div>
        }
      />

      {/* ── Outer bubble wrapping all controls + table ── */}
      <div
        className={theme.bubble}
        style={{ padding: 20, display: 'flex', flexDirection: 'column' }}
      >
      {/* ── Filter Selects (Grad Year + Metric) ── */}
      <div className={`${styles.filterGrid} ${allGroups ? styles.filterGridSingle : ''}`}>
        {!allGroups && (
        <div className={styles.filterField}>
          <label className={styles.filterLabel}>Graduation Year</label>
          {availableGradYears.length > 0 ? (
            <select
              className={`${styles.filterSelect} ${theme.field} ${theme.firm}`}
              value={gradYear ?? ''}
              onChange={e => setGradYear(parseInt(e.target.value))}
            >
              {/* All Ages = sentinel 0 → backend ranks every grad year together. */}
              <option value={0}>All Ages</option>
              {gradYearOptions.upcoming.map(y => (
                <option key={y} value={y}>{api.formatGradYear(y)}</option>
              ))}
              {/* Always offer College + Professional, even when no athlete
                  currently carries that grad year. */}
              <option value={api.GRAD_COLLEGE}>{api.formatGradYear(api.GRAD_COLLEGE)}</option>
              <option value={api.GRAD_PRO}>{api.formatGradYear(api.GRAD_PRO)}</option>
              {/* Classes that have graduated -- bottom of the list. */}
              {gradYearOptions.previous.map(y => (
                <option key={y} value={y}>{api.formatGradYear(y)}</option>
              ))}
            </select>
          ) : (
            <span className={styles.noYears}>No athletes found — add players to see grad years.</span>
          )}
        </div>
        )}
        <div className={styles.filterField}>
          <label className={styles.filterLabel}>Metric</label>
          <select
            className={`${styles.filterSelect} ${theme.field} ${theme.firm}`}
            value={metricType}
            onChange={e => setMetricType(e.target.value)}
          >
            {shownMetrics.map(m => (
              <option key={m.key} value={m.key}>{m.label}</option>
            ))}
          </select>
        </div>
      </div>

      {/* What goes full screen: a title row (full screen only) + the
          rankings. */}
      <div ref={displayRef} className={isFullscreen ? styles.tvBoard : undefined}>
      {isFullscreen && (
        <div className={styles.tvHead}>
          <span className={styles.tvTitle}>Leaderboards</span>
          <span className={styles.tvMetric}>{activeMetric?.label}</span>
          <span className={styles.tvScope}>
            {allGroups ? 'All Age Groups' : gradYear === 0 ? 'All Ages' : api.formatGradYear(gradYear)}
          </span>
          <button
            type="button"
            className={styles.tvExit}
            onClick={exitFullscreen}
            aria-label="Exit full screen"
            title="Exit full screen"
          >✕</button>
        </div>
      )}
      {allGroups ? (
        /* ── All Age Groups: one card per class, top 5 each ── */
        <div className={styles.groupGrid}>
          {ageGroupYears.map(y => {
            const rows = groupEntries[y] ?? [];
            return (
              <div key={y} className={`${styles.groupCard} ${theme.inner} ${theme.firm}`}>
                <div className={styles.groupHead}>
                  <span className={styles.groupTitle}>Class of {y}</span>
                  <span className={styles.groupMetric}>{activeMetric?.label}</span>
                </div>
                {groupsLoading && !groupEntries[y] ? (
                  <div className={styles.groupEmpty}>Loading…</div>
                ) : rows.length === 0 ? (
                  <div className={styles.groupEmpty}>No rankings yet</div>
                ) : (
                  <RankTable entries={rows} metric={activeMetric} metricKey={metricType} compact />
                )}
              </div>
            );
          })}
        </div>
      ) : (
      /* ── Leaderboard table ── */
      <div className={`${styles.tableWrap} ${theme.inner} ${theme.firm}`}>
        {loading ? (
          <div className={styles.loadingWrap}>
            <div className={styles.spinner} />
            <p>Loading leaderboard...</p>
          </div>
        ) : entries.length === 0 ? (
          <div className={styles.empty}>
            <span className={styles.emptyIcon}>🏆</span>
            <p className={styles.emptyTitle}>No rankings available</p>
            <p className={styles.emptyHint}>
              {isCoach
                ? `No data for ${activeMetric?.label || metricType} ${gradYear === 0 ? 'across all ages' : `in the ${api.formatGradYear(gradYear)} class`}. Upload metrics via CSV or manual entry, then click "Recompute Rankings" above.`
                : `No data for ${activeMetric?.label || metricType} ${gradYear === 0 ? 'across all ages' : `in the ${api.formatGradYear(gradYear)} class`} yet.`}
            </p>
          </div>
        ) : (
          <RankTable entries={entries} metric={activeMetric} metricKey={metricType} />
        )}
      </div>
      )}
      </div>{/* /full-screen display */}
      </div>{/* /bubble */}

      {/* Floating Full Screen trigger -- coaches, like the Program board. */}
      {isCoach && !isFullscreen && (
        <button
          type="button"
          className={`${styles.fullscreenBtn} ${theme.field}`}
          onClick={enterFullscreen}
          title="Show the leaderboard in full screen"
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor"
            strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M2 5.5V2.5h3" />
            <path d="M14 5.5V2.5h-3" />
            <path d="M2 10.5v3h3" />
            <path d="M14 10.5v3h-3" />
          </svg>
          Full Screen
        </button>
      )}
    </div>
  );
}
