'use client';

/* Who's hitting. Used on the capture page and inside the floating
   always-on-top window.
     - Search box = a drop-down of the whole roster, A–Z. Click it (or the
       arrow) to scroll the list; type to narrow it. Arrow keys + Enter work.
     - "Athletes" = this session's athletes: the ones the coach put in the
       session, plus anyone picked since (here or on the cage tablet), in
       the order they were added so the buttons stay put through a rotation.
       It comes from the capture itself, so a new one starts empty. */

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { Player } from '@/lib/api';
import styles from './hittrax.module.css';

export function playerName(p: Pick<Player, 'firstName' | 'lastName'> | undefined | null): string {
  return p ? `${p.firstName} ${p.lastName}`.trim() : '';
}

export function AthletePicker({
  players, currentId, athleteIds, onPick, onEditSession, fromCage = false, compact = false, disabled = false,
}: {
  players: Player[];
  currentId: string | null;
  /** This session's athletes, in button order. */
  athleteIds: string[];
  onPick: (id: string | null) => void;
  /** Opens "Session athletes" (left out where there's no room for it). */
  onEditSession?: () => void;
  /** The current hitter was picked on the cage tablet. */
  fromCage?: boolean;
  compact?: boolean;
  disabled?: boolean;
}) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  const byId = useMemo(() => new Map(players.map((p) => [p.id, p])), [players]);
  const current = currentId ? byId.get(currentId) : undefined;
  const roster = useMemo(
    () => [...players].sort((a, b) => playerName(a).localeCompare(playerName(b))),
    [players],
  );
  const results = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? roster.filter((p) => playerName(p).toLowerCase().includes(s)) : roster;
  }, [roster, q]);
  const athletes = athleteIds.map((id) => byId.get(id)).filter(Boolean) as Player[];

  // Keep the highlighted row in range and in view.
  useEffect(() => { setActive(0); }, [q]);
  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-i="${active}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  const close = () => { setOpen(false); setQ(''); };
  const pick = (id: string | null) => {
    close();
    inputRef.current?.blur();
    onPick(id);
  };

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) { setOpen(true); return; }
      setActive((i) => Math.min(i + 1, results.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      const p = results[active];
      if (open && p) { e.preventDefault(); pick(p.id); }
    } else if (e.key === 'Escape') {
      close();
      inputRef.current?.blur();
    }
  };

  return (
    <div className={`${styles.picker} ${compact ? styles.pickerCompact : ''}`}>
      <div className={styles.nowHitting}>
        <span className={styles.nowLabel}>Now hitting{fromCage ? ' · picked in the cage' : ''}</span>
        <span className={`${styles.nowName} ${current ? '' : styles.nowNobody}`}>{current ? playerName(current) : 'Nobody'}</span>
        {current && (
          <button type="button" className={styles.linkBtn} onClick={() => pick(null)} disabled={disabled}>
            Nobody
          </button>
        )}
      </div>

      <div className={styles.combo}>
        <input
          ref={inputRef}
          className={styles.search}
          type="text"
          placeholder="Search athletes…"
          value={q}
          onChange={(e) => { setQ(e.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onBlur={close}
          onKeyDown={onKey}
          disabled={disabled}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-label="Search athletes"
          autoComplete="off"
        />
        <button
          type="button"
          className={styles.comboToggle}
          aria-label={open ? 'Close athlete list' : 'Open athlete list'}
          tabIndex={-1}
          disabled={disabled}
          // Keep focus in the box: the box's blur is what closes the list.
          onMouseDown={(e) => {
            e.preventDefault();
            if (open) { close(); inputRef.current?.blur(); } else inputRef.current?.focus();
          }}
        >
          <svg viewBox="0 0 12 12" aria-hidden="true"><path d={open ? 'M2 8l4-4 4 4' : 'M2 4l4 4 4-4'} /></svg>
        </button>
        {open && !disabled && (
          <div ref={listRef} id={listId} className={styles.comboList} role="listbox" aria-label="Athletes A–Z">
            {results.length === 0 && <div className={styles.comboEmpty}>No athlete matches “{q.trim()}”.</div>}
            {results.map((p, i) => (
              <div
                key={p.id}
                data-i={i}
                role="option"
                aria-selected={i === active}
                className={`${styles.comboItem} ${i === active ? styles.comboItemActive : ''} ${p.id === currentId ? styles.comboItemOn : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(p.id)}
              >
                {playerName(p)}
              </div>
            ))}
          </div>
        )}
      </div>

      {(athletes.length > 0 || onEditSession) && (
        <>
          <div className={styles.recentHead}>
            <span className={styles.recentLabel}>Session athletes{athletes.length > 0 ? ` · ${athletes.length}` : ''}</span>
            {onEditSession && (
              <button type="button" className={styles.linkBtn} onClick={onEditSession}>
                {athletes.length > 0 ? 'Add / remove' : 'Add athletes'}
              </button>
            )}
          </div>
          <div className={styles.recentGrid}>
            {athletes.map((p) => (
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
