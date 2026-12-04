/* The leaderboard boards, in display order. Keys must match the API's
   LEADERBOARD_METRICS (modules/leaderboards/leaderboards.service.ts). Shared
   by the Leaderboards page and Settings -> Leaderboards. */
export const LEADERBOARD_METRIC_TYPES = [
  { key: 'max_exit_velo', label: 'Max Exit Velo', unit: 'mph' },
  { key: 'avg_exit_velo', label: 'Avg Exit Velo', unit: 'mph' },
  { key: 'max_bat_speed', label: 'Max Bat Speed', unit: 'mph' },
  { key: 'fb_max_velo', label: 'FB Max Velo', unit: 'mph' },
  { key: 'infield_velo', label: 'Infield Velo', unit: 'mph' },
  { key: 'outfield_velo', label: 'Outfield Velo', unit: 'mph' },
  { key: 'catcher_velo', label: 'Catcher Velo', unit: 'mph' },
  { key: 'pop_time', label: 'Pop Time', unit: 'sec' },
  { key: 'jump_height', label: 'Jump Height', unit: 'in' },
  { key: 'sprint_60', label: '60-Yard Dash', unit: 'sec' },
  { key: 'sprint_10', label: '10-Yard Sprint', unit: 'sec' },
] as const;

export type LeaderboardMetricDef = (typeof LEADERBOARD_METRIC_TYPES)[number];
