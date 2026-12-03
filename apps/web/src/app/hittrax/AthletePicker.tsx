'use client';

/* Who's hitting: search the roster or tap a recent hitter. Used on the
   capture page and inside the floating always-on-top window. */

import { useMemo, useState } from 'react';
import type { Player } from '@/lib/api';
import styles from './hittrax.module.css';

export function playerName(p: Pick<Player, 'firstName' | 'lastName'> | undefined | null): string {
  return p ? `${p.firstName} ${p.lastName}`.trim() : '';
}

const RECENT_KEY = 'hittrax.recentHitters';

export function loadRecent(): string[] {
  try {
    const a = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(a) ? a.filter((x) => typeof x === 'string').slice(0, 12) : [];
  } catch { return []; }
}

export function pushRecent(id: string): string[] {
  const next = [id, ...loadRecent().filter((x) => x !== id)].slice(0, 12);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* private mode */ }
  return next;
}

export function AthletePicker({
  players, currentId, recentIds, onPick, compact = false, disabled = false,
}: {
  players: Player[];
  currentId: string | null;
  recentIds: string[];
  onPick: (id: string | null) => void;
  compact?: boolean;
  disabled?: boolean;
}) {
  const [q, setQ] = useState('');
  const byId = useMemo(() => new Map(players.map((p) => [p.id, p])), [players]);
  const current = currentId ? byId.get(currentId) : undefined;
  const results = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return [];
    return players
      .filter((p) => playerName(p).toLowerCase().includes(s))
      .sort((a, b) => playerName(a).localeCompare(playerName(b)))
      .slice(0, compact ? 6 : 8);
  }, [players, q, compact]);
  const recent = recentIds.map((id) => byId.get(id)).filter(Boolean) as Player[];

  const pick = (id: string | null) => {
    setQ('');
    onPick(id);
  };

  return (
    <div className={`${styles.picker} ${compact ? styles.pickerCompact : ''}`}>
      <div className={styles.nowHitting}>
        <span className={styles.nowLabel}>Now hitting</span>
        <span className={`${styles.nowName} ${current ? '' : styles.nowNobody}`}>{current ? playerName(current) : 'Nobody'}</span>
        {current && (
          <button type="button" className={styles.linkBtn} onClick={() => pick(null)} disabled={disabled}>
            Nobody
          </button>
        )}
      </div>
      <input
        className={styles.search}
        type="search"
        placeholder="Search athletes…"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && results[0]) pick(results[0].id); }}
        disabled={disabled}
        aria-label="Search athletes"
      />
      {results.length > 0 && (
        <div className={styles.results}>
          {results.map((p) => (
            <button key={p.id} type="button" className={styles.resultBtn} onClick={() => pick(p.id)} disabled={disabled}>
              {playerName(p)}
            </button>
          ))}
        </div>
      )}
      {recent.length > 0 && (
        <>
          <div className={styles.recentLabel}>Recent</div>
          <div className={styles.recentGrid}>
            {recent.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`${styles.recentBtn} ${p.id === currentId ? styles.recentBtnOn : ''}`}
                onClick={() => pick(p.id)}
                disabled={disabled}
              >
                {playerName(p)}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
