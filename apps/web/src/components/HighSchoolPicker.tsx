'use client';

/* High School box: type to search, or open the drop-down to scroll every
   school on the list, grouped by athletic conference (A-Z) with the
   schools A-Z inside each. Search matches the school, its city or its
   conference ("big nine" lists the Big Nine). Any text still works -- an
   out-of-state school can just be typed -- and the value is always the
   school's NAME, the same as before.

   The list opens in a layer on <body> so a modal or a scrolling form can't
   clip it, and flips above the box when there's more room up there. */

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getPublicHighSchools, type HighSchoolOption } from '@/lib/api';
import { mnConference } from '@/lib/mn-conferences';
import styles from './HighSchoolPicker.module.css';

const NO_CONFERENCE = 'Other schools';

export interface HighSchoolSection {
  conference: string;
  logo: string | null;
  schools: HighSchoolOption[];
}

/** Conference sections A-Z (schools without one last), schools A-Z inside.
 *  A school in two conferences is listed under both. */
export function groupHighSchoolsByConference(schools: HighSchoolOption[]): HighSchoolSection[] {
  const buckets = new Map<string, HighSchoolOption[]>();
  for (const s of schools) {
    const confs = [...new Set([s.conference, s.conference2].filter((c): c is string => !!c))];
    if (!confs.length) confs.push(NO_CONFERENCE);
    for (const c of confs) {
      const list = buckets.get(c);
      if (list) list.push(s);
      else buckets.set(c, [s]);
    }
  }
  return [...buckets.keys()]
    .sort((a, b) => (a === NO_CONFERENCE ? 1 : b === NO_CONFERENCE ? -1 : a.localeCompare(b)))
    .map((conference) => ({
      conference,
      logo: mnConference(conference)?.logo ?? null,
      schools: buckets.get(conference)!.slice().sort((a, b) => a.name.localeCompare(b.name)),
    }));
}

/** The list for pages used without an account (sign-up, inquiry). An empty
 *  list just leaves the box as a plain text field. */
export function usePublicHighSchools(): HighSchoolOption[] {
  const [list, setList] = useState<HighSchoolOption[]>([]);
  useEffect(() => {
    let live = true;
    getPublicHighSchools().then((l) => { if (live) setList(l); }).catch(() => {});
    return () => { live = false; };
  }, []);
  return list;
}

function haystack(s: HighSchoolOption): string {
  const conf = (c: string | null) => (c ? `${c} ${mnConference(c)?.abbrev ?? ''}` : '');
  return `${s.name} ${s.city ?? ''} ${conf(s.conference)} ${conf(s.conference2)}`.toLowerCase();
}

type Row =
  | { kind: 'school'; school: HighSchoolOption; conference: string }
  | { kind: 'custom'; text: string };

export function HighSchoolPicker({
  value,
  onChange,
  schools,
  inputClassName,
  placeholder = 'Search or pick a high school',
  id,
  disabled = false,
  'aria-label': ariaLabel = 'High school',
}: {
  value: string;
  onChange: (name: string) => void;
  schools: HighSchoolOption[];
  inputClassName?: string;
  placeholder?: string;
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

  const byName = useMemo(() => new Map(schools.map((s) => [s.name, s])), [schools]);
  const selected = byName.get(value);

  const sections = useMemo(() => {
    const words = typing ? value.trim().toLowerCase().split(/\s+/).filter(Boolean) : [];
    if (!words.length) return groupHighSchoolsByConference(schools);
    /* School name / city first: "rock" should find Rockford, not every
       school in the Red Rock conference. Only when nothing matches that way
       does the conference count ("big nine", "rochester big nine") -- or
       when the text starts a conference's name ("great river", "northland"
       also list those conferences, not just the school of the same name). */
    const byNameCity = schools.filter((s) => {
      const h = `${s.name} ${s.city ?? ''}`.toLowerCase();
      return words.every((w) => h.includes(w));
    });
    if (!byNameCity.length) {
      return groupHighSchoolsByConference(schools.filter((s) => { const h = haystack(s); return words.every((w) => h.includes(w)); }));
    }
    const text = words.join(' ');
    const startsConf = (c: string | null) => !!c && c.toLowerCase().startsWith(text);
    const byConf = text.length >= 4 ? schools.filter((s) => startsConf(s.conference) || startsConf(s.conference2)) : [];
    return groupHighSchoolsByConference([...new Set([...byNameCity, ...byConf])]);
  }, [schools, value, typing]);

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    for (const sec of sections) for (const school of sec.schools) out.push({ kind: 'school', school, conference: sec.conference });
    const text = value.trim();
    if (typing && text && !byName.has(text)) out.push({ kind: 'custom', text });
    return out;
  }, [sections, value, typing, byName]);

  const place = useCallback(() => {
    const el = wrapRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const below = window.innerHeight - r.bottom;
    const above = r.top;
    const width = Math.max(r.width, Math.min(320, window.innerWidth - 16));
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    if (below < 260 && above > below) setPos({ left, width, bottom: window.innerHeight - r.top + 4, maxHeight: Math.min(360, above - 12) });
    else setPos({ left, width, top: r.bottom + 4, maxHeight: Math.min(360, Math.max(160, below - 12)) });
  }, []);

  const openList = (fromTyping: boolean) => {
    if (disabled) return;
    setTyping(fromTyping);
    if (!open) {
      setOpen(true);
      /* Opened on a picked school: highlight it (first time it's listed). */
      if (!fromTyping) {
        let i = 0;
        outer: for (const sec of groupHighSchoolsByConference(schools)) {
          for (const s of sec.schools) { if (s.name === value) break outer; i++; }
        }
        setActive(byName.has(value) ? i : 0);
      }
    }
  };
  const close = () => { setOpen(false); setTyping(false); };
  const pick = (row: Row | undefined) => {
    if (row?.kind === 'school') onChange(row.school.name);
    close();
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

  /* While typing, highlight the best NAME match, not just the first row:
     "stillwater" + Enter should pick Stillwater, not St. Croix Prep (a
     Stillwater school in a conference that sorts first). */
  const bestRow = useMemo(() => {
    const text = value.trim().toLowerCase();
    if (!typing || !text) return 0;
    let best = 0;
    let bestScore = 9;
    rows.forEach((r, idx) => {
      if (r.kind !== 'school') return;
      const n = r.school.name.toLowerCase();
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

  let i = -1;
  const list = open && pos && typeof document !== 'undefined' ? createPortal(
    <div
      ref={listRef}
      id={listId}
      role="listbox"
      aria-label="High schools by conference"
      className={styles.list}
      style={{ left: pos.left, width: pos.width, top: pos.top, bottom: pos.bottom, maxHeight: pos.maxHeight }}
      /* Keep focus (and the keyboard on phones) in the box. */
      onMouseDown={(e) => e.preventDefault()}
    >
      {rows.length === 0 && (
        <div className={styles.empty}>{schools.length ? 'No school matches.' : 'No schools on the list yet. Type the name.'}</div>
      )}
      {sections.map((sec) => (
        <div key={sec.conference} role="group" aria-label={sec.conference}>
          <div className={styles.heading}>
            {sec.logo
              // eslint-disable-next-line @next/next/no-img-element
              ? <img src={sec.logo} alt="" className={styles.headLogo} loading="lazy" />
              : <span className={styles.headLogoBlank} aria-hidden="true" />}
            <span>{sec.conference}</span>
            <span className={styles.count}>{sec.schools.length}</span>
          </div>
          {sec.schools.map((s) => {
            i++;
            const idx = i;
            return (
              <div
                key={`${sec.conference}|${s.name}`}
                data-i={idx}
                role="option"
                aria-selected={s.name === value}
                className={`${styles.item} ${idx === active ? styles.itemActive : ''} ${s.name === value ? styles.itemOn : ''}`}
                onMouseEnter={() => setActive(idx)}
                onClick={() => pick({ kind: 'school', school: s, conference: sec.conference })}
              >
                {s.logoUrl
                  // eslint-disable-next-line @next/next/no-img-element
                  ? <img src={s.logoUrl} alt="" className={styles.logo} loading="lazy" />
                  : <span className={styles.logoBlank} aria-hidden="true">{s.name.charAt(0)}</span>}
                <span className={styles.name}>{s.name}</span>
                {s.city && !s.name.includes(s.city) && <span className={styles.city}>{s.city}</span>}
              </div>
            );
          })}
        </div>
      ))}
      {rows[rows.length - 1]?.kind === 'custom' && (() => {
        const idx = rows.length - 1;
        const text = (rows[idx] as { text: string }).text;
        return (
          <div
            data-i={idx}
            role="option"
            aria-selected={false}
            className={`${styles.item} ${styles.custom} ${idx === active ? styles.itemActive : ''}`}
            onMouseEnter={() => setActive(idx)}
            onClick={() => close()}
          >
            Use “{text}”
          </div>
        );
      })()}
    </div>,
    document.body,
  ) : null;

  return (
    <div ref={wrapRef} className={styles.wrap}>
      {selected?.logoUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={selected.logoUrl} alt="" className={styles.inputLogo} />
      )}
      <input
        ref={inputRef}
        id={id}
        type="text"
        className={inputClassName}
        style={{ paddingRight: 34, ...(selected?.logoUrl ? { paddingLeft: 38 } : {}) }}
        value={value}
        placeholder={placeholder}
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
        className={styles.toggle}
        aria-label={open ? 'Close high school list' : 'Open high school list'}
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
