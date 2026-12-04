'use client';

/* Settings -> Leaderboards (Admin).

   Which boards show, how many places each has, whose results count, and
   whether athletes can open the Leaderboards page. Saving rebuilds every
   board on the server, so the page reflects the change straight away. */
import { useEffect, useMemo, useState } from 'react';
import * as api from '@/lib/api';
import { ATHLETE_TYPES } from '@/lib/athlete-types';
import { LEADERBOARD_METRIC_TYPES } from '@/lib/leaderboard-metrics';
import styles from './page.module.css';

const SIZES = [10, 15, 25];
const WINDOWS: { value: api.LeaderboardSettings['window']; label: string; sub: string }[] = [
  { value: 'all', label: 'All time', sub: "Each athlete's best result ever." },
  { value: 'season', label: 'This season', sub: 'Results since the season started (first Monday on or after Aug 13).' },
  { value: '12m', label: 'Last 12 months', sub: 'Results from the past year; older bests drop off.' },
];

const optionBox = (on: boolean): React.CSSProperties => ({
  display: 'flex', alignItems: 'flex-start', gap: 10, cursor: 'pointer',
  padding: '10px 12px', borderRadius: 8,
  border: `1px solid ${on ? 'var(--accent)' : 'var(--border)'}`,
});

function same(a: api.LeaderboardSettings, b: api.LeaderboardSettings) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function LeaderboardSettingsTab() {
  const [saved, setSaved] = useState<api.LeaderboardSettings | null>(null);
  const [draft, setDraft] = useState<api.LeaderboardSettings | null>(null);
  const [players, setPlayers] = useState<api.Player[]>([]);
  const [pick, setPick] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');

  useEffect(() => {
    api.getLeaderboardSettings()
      .then((s) => { setSaved(s); setDraft(s); })
      .catch((e) => setError(e?.message || 'Could not load leaderboard settings'));
    api.getPlayers().then(setPlayers).catch(() => {});
  }, []);

  const byId = useMemo(() => new Map(players.map((p) => [p.id, p])), [players]);
  const sortedPlayers = useMemo(
    () => [...players].sort((a, b) => `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`)),
    [players],
  );

  if (!draft || !saved) {
    return (
      <div className={styles.section}>
        <div className={styles.card}>
          {error ? <div className={`${styles.feedback} ${styles.feedbackErr}`}>{error}</div> : <div className={styles.empty}>Loading…</div>}
        </div>
      </div>
    );
  }

  const set = <K extends keyof api.LeaderboardSettings>(k: K, v: api.LeaderboardSettings[K]) => {
    setDraft({ ...draft, [k]: v });
    setNote('');
  };
  const toggleIn = (list: string[], key: string) => (list.includes(key) ? list.filter((x) => x !== key) : [...list, key]);
  const dirty = !same(draft, saved);

  const save = async () => {
    if (!draft.metrics.length) {
      setError('Keep at least one board on.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const s = await api.saveLeaderboardSettings(draft);
      setSaved(s);
      setDraft(s);
      setNote('Saved. The boards have been rebuilt.');
    } catch (e: any) {
      setError(e?.message || 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={styles.section}>
      {/* ── Boards ── */}
      <div className={styles.card}>
        <h3 className={styles.cardTitle}>Boards</h3>
        <p className={styles.cardDesc}>The boards on the Leaderboards page. Turned-off boards disappear from the Metric list.</p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 8 }}>
          {LEADERBOARD_METRIC_TYPES.map((m) => {
            const on = draft.metrics.includes(m.key);
            return (
              <label key={m.key} style={optionBox(on)}>
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() => set('metrics', LEADERBOARD_METRIC_TYPES.map((x) => x.key).filter((k) => (k === m.key ? !on : draft.metrics.includes(k))))}
                  style={{ marginTop: 2 }}
                />
                <span className={styles.rowTitle}>{m.label}</span>
              </label>
            );
          })}
        </div>
        <div className={styles.row} style={{ marginTop: 12 }}>
          <div className={styles.rowLabel}>
            <span className={styles.rowTitle}>Places on each board</span>
            <span className={styles.rowSub}>All Age Groups always shows each class&apos;s top 5.</span>
          </div>
          <select className={styles.select} value={draft.size} onChange={(e) => set('size', Number(e.target.value))}>
            {SIZES.map((n) => <option key={n} value={n}>Top {n}</option>)}
          </select>
        </div>
      </div>

      {/* ── Which results count ── */}
      <div className={styles.card}>
        <h3 className={styles.cardTitle}>Which results count</h3>
        <p className={styles.cardDesc}>Boards rank each athlete&apos;s best report result in the time below.</p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {WINDOWS.map((w) => (
            <label key={w.value} style={optionBox(draft.window === w.value)}>
              <input type="radio" name="lb-window" checked={draft.window === w.value} onChange={() => set('window', w.value)} style={{ marginTop: 3 }} />
              <span>
                <span className={styles.rowTitle} style={{ display: 'block' }}>{w.label}</span>
                <span className={styles.rowSub} style={{ display: 'block', marginTop: 2 }}>{w.sub}</span>
              </span>
            </label>
          ))}
        </div>
      </div>

      {/* ── Who's ranked ── */}
      <div className={styles.card}>
        <h3 className={styles.cardTitle}>Who&apos;s ranked</h3>
        <div className={styles.row}>
          <div className={styles.rowLabel}>
            <span className={styles.rowTitle}>Active athletes only</span>
            <span className={styles.rowSub}>Leave paused and not-yet-approved accounts off the boards.</span>
          </div>
          <button
            type="button"
            aria-label="Active athletes only"
            className={`${styles.toggle} ${draft.activeOnly ? styles.toggleOn : ''}`}
            onClick={() => set('activeOnly', !draft.activeOnly)}
          />
        </div>

        <div style={{ marginTop: 12 }}>
          <span className={styles.rowTitle} style={{ display: 'block' }}>Athlete types</span>
          <span className={styles.rowSub} style={{ display: 'block', marginBottom: 8 }}>
            {draft.athleteTypes.length ? 'Only athletes with at least one of the ticked types are ranked.' : 'Nothing ticked = every athlete is ranked.'}
          </span>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 8 }}>
            {ATHLETE_TYPES.map((t) => {
              const on = draft.athleteTypes.includes(t.key);
              return (
                <label key={t.key} style={optionBox(on)}>
                  <input type="checkbox" checked={on} onChange={() => set('athleteTypes', toggleIn(draft.athleteTypes, t.key))} style={{ marginTop: 2 }} />
                  <span className={styles.rowTitle}>{t.label}</span>
                </label>
              );
            })}
          </div>
        </div>

        <div style={{ marginTop: 16 }}>
          <span className={styles.rowTitle} style={{ display: 'block' }}>Left off the boards</span>
          <span className={styles.rowSub} style={{ display: 'block', marginBottom: 8 }}>
            Athletes who are never ranked, e.g. a family that asked not to be shown.
          </span>
          {draft.hiddenPlayerIds.map((id) => {
            const p = byId.get(id);
            return (
              <div key={id} className={styles.row}>
                <span className={styles.rowTitle}>{p ? `${p.firstName} ${p.lastName}` : 'Removed athlete'}</span>
                <button type="button" className={styles.btnSecondary} onClick={() => set('hiddenPlayerIds', draft.hiddenPlayerIds.filter((x) => x !== id))}>
                  Show again
                </button>
              </div>
            );
          })}
          <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            <select className={styles.select} value={pick} onChange={(e) => setPick(e.target.value)} style={{ minWidth: 220 }}>
              <option value="">Pick an athlete…</option>
              {sortedPlayers.filter((p) => !draft.hiddenPlayerIds.includes(p.id)).map((p) => (
                <option key={p.id} value={p.id}>{p.lastName}, {p.firstName}{p.gradYear ? ` (${api.formatGradYear(p.gradYear)})` : ''}</option>
              ))}
            </select>
            <button
              type="button"
              className={styles.btnSecondary}
              disabled={!pick}
              onClick={() => { set('hiddenPlayerIds', [...draft.hiddenPlayerIds, pick]); setPick(''); }}
            >
              Leave off
            </button>
          </div>
        </div>
      </div>

      {/* ── Who can see them ── */}
      <div className={styles.card}>
        <h3 className={styles.cardTitle}>Who can see them</h3>
        <div className={styles.row}>
          <div className={styles.rowLabel}>
            <span className={styles.rowTitle}>Athletes can see the Leaderboards</span>
            <span className={styles.rowSub}>Off = the page is coaches only and leaves the athletes&apos; menu. Parents never see it.</span>
          </div>
          <button
            type="button"
            aria-label="Athletes can see the Leaderboards"
            className={`${styles.toggle} ${draft.athletesCanView ? styles.toggleOn : ''}`}
            onClick={() => set('athletesCanView', !draft.athletesCanView)}
          />
        </div>
      </div>

      {/* ── Save bar ── */}
      <div className={styles.saveBar}>
        {error && <span className={styles.feedbackErr} style={{ fontSize: 13 }}>{error}</span>}
        {!error && note && <span className={styles.feedbackOk} style={{ fontSize: 13, fontWeight: 600 }}>{note}</span>}
        {!error && !note && dirty && <span className={styles.rowSub}>Unsaved changes</span>}
        {dirty && (
          <button className={styles.btnSecondary} onClick={() => { setDraft(saved); setError(''); }} disabled={saving}>
            Discard
          </button>
        )}
        <button className={styles.btn} onClick={() => void save()} disabled={!dirty || saving}>
          {saving ? 'Saving…' : 'Save Leaderboard Settings'}
        </button>
      </div>
    </div>
  );
}
