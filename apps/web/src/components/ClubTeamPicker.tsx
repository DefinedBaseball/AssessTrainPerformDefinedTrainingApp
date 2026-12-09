'use client';

/* Club Team box: type to search, or open the drop-down to scroll every club
   team on the list (Settings -> Teams & Colleges -> Club Teams), A-Z with
   their logos. "None" sits on top; "+ Add new club team…" (when the page can
   add one) at the bottom. Any text still works, and the value is always the
   team's NAME, as before.

   Same look and behaviour as the High School / College boxes (shares their
   styles): the list opens in a layer on <body> so a modal can't clip it, and
   flips above the box when there's more room up there. */

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ClubTeam } from '@/lib/api';
import hs from './HighSchoolPicker.module.css';
import cp from './CollegePicker.module.css';

export type ClubTeamOption = Pick<ClubTeam, 'name' | 'logoUrl'>;

type Row =
  | { kind: 'none' }
  | { kind: 'team'; team: ClubTeamOption }
  | { kind: 'custom'; text: string }
  | { kind: 'add' };

export function ClubTeamPicker({
  value,
  onChange,
  teams,
  onAddNew,
  inputClassName,
  placeholder = 'Search or pick a club team',
  emptyLabel = 'None',
  id,
  disabled = false,
  'aria-label': ariaLabel = 'Club team',
}: {
  value: string;
  onChange: (name: string) => void;
  teams: ClubTeamOption[];
  /** Shows "+ Add new club team…" at the bottom of the list. */
  onAddNew?: () => void;
  inputClassName?: string;
  placeholder?: string;
  /** First row (picks ""). */
  emptyLabel?: string;
  id?: string;
  disabled?: boolean;
  'aria-label'?: string;
}) {
  const [open, setOpen] = useState(false);
  /* True while the box holds what the user is typing (filter by it); false
     when the list was opened on an existing value (show everything). */
  const [typing, setTyping] = useState(false);
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<{ left: number; width: number; top?: number; bottom?: number; maxHeight: number } | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  const sorted = useMemo(() => teams.slice().sort((a, b) => a.name.localeCompare(b.name)), [teams]);
  const byName = useMemo(() => new Map(teams.map((t) => [t.name, t])), [teams]);
  const selected = byName.get(value);

  const rows = useMemo<Row[]>(() => {
    const text = typing ? value.trim() : '';
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    const out: Row[] = [];
    if (!text) out.push({ kind: 'none' });
    for (const team of sorted) {
      const n = team.name.toLowerCase();
      if (words.every((w) => n.includes(w))) out.push({ kind: 'team', team });
    }
    if (text && !byName.has(text)) out.push({ kind: 'custom', text });
    if (onAddNew) out.push({ kind: 'add' });
    return out;
  }, [sorted, byName, value, typing, onAddNew]);

  const place = useCallback(() => {
    const el = wrapRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const below = window.innerHeight - r.bottom;
    const above = r.top;
    const width = Math.max(r.width, Math.min(300, window.innerWidth - 16));
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    if (below < 260 && above > below) setPos({ left, width, bottom: window.innerHeight - r.top + 4, maxHeight: Math.min(340, above - 12) });
    else setPos({ left, width, top: r.bottom + 4, maxHeight: Math.min(340, Math.max(160, below - 12)) });
  }, []);

  const openList = (fromTyping: boolean) => {
    if (disabled) return;
    setTyping(fromTyping);
    if (!open) {
      setOpen(true);
      /* Opened on a picked team: highlight it (row 0 is "None"). */
      if (!fromTyping) {
        const i = sorted.findIndex((t) => t.name === value);
        setActive(i >= 0 ? i + 1 : 0);
      }
    }
  };
  const close = () => { setOpen(false); setTyping(false); };
  const pick = (row: Row | undefined) => {
    if (row?.kind === 'none') onChange('');
    else if (row?.kind === 'team') onChange(row.team.name);
    close();
    if (row?.kind === 'add') onAddNew?.();
  };

  useLayoutEffect(() => { if (open) place(); }, [open, place, rows.length]);
  useEffect(() => {
    if (!open) return;
    const onMove = () => place();
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (wrapRef.current?.contains(t) || listRef.current?.contains(t)) return;
      close();
    };
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    /* pointerdown, not mousedown: iPad Safari doesn't send mousedown for a
       tap on a non-clickable area. */
    document.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('resize', onMove);
      window.removeEventListener('scroll', onMove, true);
      document.removeEventListener('pointerdown', onDown);
    };
  }, [open, place]);

  /* While typing, highlight the best name match (exact > starts-with > a
     word starts with it > contains). */
  const bestRow = useMemo(() => {
    const text = value.trim().toLowerCase();
    if (!typing || !text) return 0;
    let best = 0;
    let bestScore = 9;
    rows.forEach((r, idx) => {
      if (r.kind !== 'team') return;
      const n = r.team.name.toLowerCase();
      const score = n === text ? 0 : n.startsWith(text) ? 1 : n.split(/[\s.-]+/).some((w) => w.startsWith(text)) ? 2 : n.includes(text) ? 3 : 9;
      if (score < bestScore) { bestScore = score; best = idx; }
    });
    return best;
  }, [rows, value, typing]);
  useEffect(() => { if (typing) setActive(bestRow); }, [bestRow, typing, value]);
  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active, open, pos]);

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) { openList(false); return; }
      setActive((i) => Math.min(i + 1, rows.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      if (open) { e.preventDefault(); pick(rows[active]); }
    } else if (e.key === 'Escape') {
      if (open) { e.preventDefault(); close(); }
    } else if (e.key === 'Tab') {
      close();
    }
  };

  const noTeams = !rows.some((r) => r.kind === 'team');
  const list = open && pos && typeof document !== 'undefined' ? createPortal(
    <div
      ref={listRef}
      id={listId}
      role="listbox"
      aria-label="Club teams"
      className={hs.list}
      style={{ left: pos.left, width: pos.width, top: pos.top, bottom: pos.bottom, maxHeight: pos.maxHeight }}
      /* Keep focus (and the keyboard on phones) in the box. */
      onMouseDown={(e) => e.preventDefault()}
    >
      {rows.map((r, idx) => {
        const cls = `${hs.item} ${idx === active ? hs.itemActive : ''}`;
        const common = { 'data-i': idx, role: 'option', onMouseEnter: () => setActive(idx), onClick: () => pick(r) } as const;
        if (r.kind === 'none') {
          return (
            <div key="none" {...common} aria-selected={!value} className={`${cls} ${cp.none} ${!value ? hs.itemOn : ''}`}>
              {emptyLabel}
            </div>
          );
        }
        if (r.kind === 'team') {
          const on = r.team.name === value;
          return (
            <div key={`t|${r.team.name}`} {...common} aria-selected={on} className={`${cls} ${on ? hs.itemOn : ''}`}>
              {r.team.logoUrl
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={r.team.logoUrl} alt="" className={hs.logo} loading="lazy" />
                : <span className={hs.logoBlank} aria-hidden="true">{r.team.name.charAt(0)}</span>}
              <span className={hs.name}>{r.team.name}</span>
            </div>
          );
        }
        if (r.kind === 'custom') {
          return (
            <div key="custom" {...common} aria-selected={false} className={`${cls} ${hs.custom}`}>
              Use “{r.text}”
            </div>
          );
        }
        return (
          <div key="add" {...common} aria-selected={false} className={`${cls} ${hs.custom}`}>
            + Add new club team…
          </div>
        );
      })}
      {noTeams && !teams.length && (
        <div className={hs.empty}>No club teams on the list yet.</div>
      )}
    </div>,
    document.body,
  ) : null;

  return (
    <div ref={wrapRef} className={hs.wrap}>
      {selected?.logoUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={selected.logoUrl} alt="" className={hs.inputLogo} />
      )}
      <input
        ref={inputRef}
        id={id}
        type="text"
        className={inputClassName}
        style={{ paddingRight: 34, ...(selected?.logoUrl ? { paddingLeft: 38 } : {}) }}
        value={value}
        placeholder={emptyLabel && !value ? emptyLabel : placeholder}
        disabled={disabled}
        autoComplete="off"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        onChange={(e) => { onChange(e.target.value); openList(true); setTyping(true); }}
        onClick={() => openList(false)}
        onFocus={() => openList(false)}
        onKeyDown={onKey}
      />
      <button
        type="button"
        className={hs.toggle}
        aria-label={open ? 'Close club team list' : 'Open club team list'}
        tabIndex={-1}
        disabled={disabled}
        onMouseDown={(e) => {
          e.preventDefault();
          if (open) close();
          else { inputRef.current?.focus(); openList(false); }
        }}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true"><path d={open ? 'M2 8l4-4 4 4' : 'M2 4l4 4 4-4'} /></svg>
      </button>
      {list}
    </div>
  );
}
