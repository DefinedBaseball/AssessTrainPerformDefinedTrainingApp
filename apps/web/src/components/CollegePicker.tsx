'use client';

/* College box: type to search, or open the drop-down to scroll every college
   on the list, grouped by division (NCAA D1, D2, D3, then JUCO / NAIA) and
   conference, A-Z inside each. Search matches the school, its short name
   ("LSU"), city or state; a conference name or its letters ("SEC", "big
   ten", "MIAC") lists that conference; "D1" / "D2" / "NAIA" narrow to a
   division. Any text still works -- a school that isn't on the list can just
   be typed -- and the value is always the college's NAME, as before.

   Same behaviour as the High School box (HighSchoolPicker): the list opens
   in a layer on <body> so a modal can't clip it, and flips above the box
   when there's more room up there. */

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { COLLEGE_DIVISIONS, COLLEGE_DIVISION_UNASSIGNED, getPublicColleges, type CollegeOption } from '@/lib/api';
import { collegeConference } from '@/lib/college-conferences';
import hs from './HighSchoolPicker.module.css';
import styles from './CollegePicker.module.css';

const NO_CONFERENCE = 'Other schools';

const DIVISION_TITLE: Record<string, string> = {
  'NCAA D1': 'NCAA Division I',
  'NCAA D2': 'NCAA Division II',
  'NCAA D3': 'NCAA Division III',
  'NJCAA D1': 'NJCAA Division I',
  'NJCAA D2': 'NJCAA Division II',
  'NJCAA D3': 'NJCAA Division III',
  NAIA: 'NAIA',
};

/** Search words that pick a division instead of matching text. */
const DIVISION_WORDS: Record<string, string[]> = {
  d1: ['NCAA D1', 'NJCAA D1'], d2: ['NCAA D2', 'NJCAA D2'], d3: ['NCAA D3', 'NJCAA D3'],
  di: ['NCAA D1', 'NJCAA D1'], dii: ['NCAA D2', 'NJCAA D2'], diii: ['NCAA D3', 'NJCAA D3'],
  ncaa: ['NCAA D1', 'NCAA D2', 'NCAA D3'], njcaa: ['NJCAA D1', 'NJCAA D2', 'NJCAA D3'],
  juco: ['NJCAA D1', 'NJCAA D2', 'NJCAA D3'], naia: ['NAIA'],
};

export interface CollegeSection {
  division: string;
  conference: string;
  logo: string | null;
  colleges: CollegeOption[];
}

function divisionOf(c: CollegeOption): string {
  return c.division && (COLLEGE_DIVISIONS as readonly string[]).includes(c.division) ? c.division : COLLEGE_DIVISION_UNASSIGNED;
}

/** Division sections in COLLEGE_DIVISIONS order (unassigned last), then
 *  conferences A-Z (schools without one last), colleges A-Z inside. */
export function groupCollegesByConference(colleges: CollegeOption[]): CollegeSection[] {
  const buckets = new Map<string, Map<string, CollegeOption[]>>();
  for (const c of colleges) {
    const d = divisionOf(c);
    const conf = c.conference || NO_CONFERENCE;
    if (!buckets.has(d)) buckets.set(d, new Map());
    const byConf = buckets.get(d)!;
    const list = byConf.get(conf);
    if (list) list.push(c);
    else byConf.set(conf, [c]);
  }
  const out: CollegeSection[] = [];
  for (const d of [...COLLEGE_DIVISIONS, COLLEGE_DIVISION_UNASSIGNED]) {
    const byConf = buckets.get(d);
    if (!byConf) continue;
    const confs = [...byConf.keys()].sort((a, b) => (a === NO_CONFERENCE ? 1 : b === NO_CONFERENCE ? -1 : a.localeCompare(b)));
    for (const conference of confs) {
      out.push({
        division: d,
        conference,
        logo: collegeConference(conference)?.logo ?? null,
        colleges: byConf.get(conference)!.slice().sort((a, b) => a.name.localeCompare(b.name)),
      });
    }
  }
  return out;
}

/** The list for pages used without an account (sign-up). An empty list just
 *  leaves the box as a plain text field. */
export function usePublicColleges(): CollegeOption[] {
  const [list, setList] = useState<CollegeOption[]>([]);
  useEffect(() => {
    let live = true;
    getPublicColleges().then((l) => { if (live) setList(l); }).catch(() => {});
    return () => { live = false; };
  }, []);
  return list;
}

function nameHaystack(c: CollegeOption): string {
  /* "St." on short names is "State" ("Penn St.") -- match both spellings. */
  const short = c.shortName ? `${c.shortName} ${c.shortName.replace(/\bSt\.(?=\s|$)/g, 'State')}` : '';
  return `${c.name} ${short} ${c.city ?? ''} ${c.state ?? ''}`.toLowerCase();
}

function confHaystack(c: CollegeOption): string {
  const info = c.conference ? collegeConference(c.conference) : undefined;
  return `${c.conference ?? ''} ${info?.short ?? ''} ${info?.aliases ?? ''}`.toLowerCase();
}

/** Colleges matching the typed text (see the header for the rules). */
export function searchColleges(colleges: CollegeOption[], text: string): CollegeOption[] {
  const all = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const divs = new Set(all.flatMap((w) => DIVISION_WORDS[w] ?? []));
  const words = all.filter((w) => !DIVISION_WORDS[w]);
  const pool = divs.size ? colleges.filter((c) => divs.has(divisionOf(c))) : colleges;
  if (!words.length) return pool;
  /* Name / short name / city / state first: "miami" should find the Miamis,
     not every school in a conference with "Miami" in it. */
  const byName = pool.filter((c) => { const h = nameHaystack(c); return words.every((w) => h.includes(w)); });
  const phrase = words.join(' ');
  /* A conference's letters ("sec", "miac") or the start of its name ("big
     ten") also lists that conference. */
  const byConf = pool.filter((c) => {
    if (!c.conference) return false;
    const info = collegeConference(c.conference);
    const name = c.conference.toLowerCase();
    if (info && (info.short.toLowerCase() === phrase || info.aliases.toLowerCase().split(/\s*,\s*|\s+/).includes(phrase))) return true;
    return phrase.length >= 3 && (name.startsWith(phrase) || name.replace(/^the /, '').startsWith(phrase));
  });
  if (byName.length || byConf.length) return [...new Set([...byName, ...byConf])];
  return pool.filter((c) => { const h = `${nameHaystack(c)} ${confHaystack(c)}`; return words.every((w) => h.includes(w)); });
}

type Row =
  | { kind: 'college'; college: CollegeOption; section: string }
  | { kind: 'custom'; text: string };

export function CollegePicker({
  value,
  onChange,
  colleges,
  inputClassName,
  placeholder = 'Search or pick a college',
  id,
  disabled = false,
  emptyLabel,
  'aria-label': ariaLabel = 'College',
}: {
  value: string;
  onChange: (name: string) => void;
  colleges: CollegeOption[];
  inputClassName?: string;
  placeholder?: string;
  id?: string;
  disabled?: boolean;
  /** Shown as the first row (picks ""), e.g. "Uncommitted". */
  emptyLabel?: string;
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

  const byName = useMemo(() => new Map(colleges.map((c) => [c.name, c])), [colleges]);
  const selected = byName.get(value);
  const allSections = useMemo(() => groupCollegesByConference(colleges), [colleges]);

  const sections = useMemo(() => {
    const text = typing ? value.trim() : '';
    return text ? groupCollegesByConference(searchColleges(colleges, text)) : allSections;
  }, [colleges, allSections, value, typing]);

  const showEmpty = !!emptyLabel && !(typing && value.trim());
  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    for (const sec of sections) for (const college of sec.colleges) out.push({ kind: 'college', college, section: `${sec.division}|${sec.conference}` });
    const text = value.trim();
    if (typing && text && !byName.has(text)) out.push({ kind: 'custom', text });
    return out;
  }, [sections, value, typing, byName]);
  /* Row indexes shift by one when the "Uncommitted" row is on top. */
  const base = showEmpty ? 1 : 0;

  const place = useCallback(() => {
    const el = wrapRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const below = window.innerHeight - r.bottom;
    const above = r.top;
    const width = Math.max(r.width, Math.min(340, window.innerWidth - 16));
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    if (below < 260 && above > below) setPos({ left, width, bottom: window.innerHeight - r.top + 4, maxHeight: Math.min(380, above - 12) });
    else setPos({ left, width, top: r.bottom + 4, maxHeight: Math.min(380, Math.max(160, below - 12)) });
  }, []);

  const openList = (fromTyping: boolean) => {
    if (disabled) return;
    setTyping(fromTyping);
    if (!open) {
      setOpen(true);
      /* Opened on a picked college: highlight it. */
      if (!fromTyping) {
        let i = 0;
        let found = -1;
        for (const sec of allSections) for (const c of sec.colleges) { if (found < 0 && c.name === value) found = i; i++; }
        setActive(found >= 0 ? found + base : 0);
      }
    }
  };
  const close = () => { setOpen(false); setTyping(false); };
  const pick = (idx: number) => {
    if (showEmpty && idx === 0) onChange('');
    else {
      const row = rows[idx - base];
      if (row?.kind === 'college') onChange(row.college.name);
    }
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
     "minnesota" + Enter should pick University of Minnesota, not the first
     D1 school whose city or conference happens to match. */
  const bestRow = useMemo(() => {
    const text = value.trim().toLowerCase();
    if (!typing || !text) return 0;
    let best = 0;
    let bestScore = 9;
    rows.forEach((r, idx) => {
      if (r.kind !== 'college') return;
      const n = r.college.name.toLowerCase();
      const s = (r.college.shortName || '').toLowerCase();
      const score = n === text || s === text ? 0 : n.startsWith(text) || s.startsWith(text) ? 1
        : n.split(/[\s,.()-]+/).some((w) => w.startsWith(text)) ? 2 : n.includes(text) ? 3 : 9;
      if (score < bestScore) { bestScore = score; best = idx; }
    });
    return best;
  }, [rows, value, typing]);
  useEffect(() => { if (typing) setActive(bestRow + base); }, [bestRow, typing, value, base]);
  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active, open, pos]);

  const total = rows.length + base;
  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) { openList(false); return; }
      setActive((i) => Math.min(i + 1, total - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      if (open) { e.preventDefault(); pick(active); }
    } else if (e.key === 'Escape') {
      if (open) { e.preventDefault(); close(); }
    } else if (e.key === 'Tab') {
      close();
    }
  };

  let i = base - 1;
  let lastDivision = '';
  const list = open && pos && typeof document !== 'undefined' ? createPortal(
    <div
      ref={listRef}
      id={listId}
      role="listbox"
      aria-label="Colleges by division and conference"
      className={hs.list}
      style={{ left: pos.left, width: pos.width, top: pos.top, bottom: pos.bottom, maxHeight: pos.maxHeight }}
      /* Keep focus (and the keyboard on phones) in the box. */
      onMouseDown={(e) => e.preventDefault()}
    >
      {showEmpty && (
        <div
          data-i={0}
          role="option"
          aria-selected={!value}
          className={`${hs.item} ${styles.none} ${active === 0 ? hs.itemActive : ''} ${!value ? hs.itemOn : ''}`}
          onMouseEnter={() => setActive(0)}
          onClick={() => pick(0)}
        >
          {emptyLabel}
        </div>
      )}
      {rows.length === 0 && (
        <div className={hs.empty}>{colleges.length ? 'No college matches.' : 'No colleges on the list yet. Type the name.'}</div>
      )}
      {sections.map((sec) => {
        const divider = sec.division !== lastDivision;
        lastDivision = sec.division;
        return (
          <div key={`${sec.division}|${sec.conference}`} role="group" aria-label={`${sec.conference}, ${sec.division}`}>
            {divider && <div className={styles.division}>{DIVISION_TITLE[sec.division] ?? sec.division}</div>}
            <div className={hs.heading}>
              {sec.logo
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={sec.logo} alt="" className={hs.headLogo} loading="lazy" />
                : <span className={hs.headLogoBlank} aria-hidden="true" />}
              <span className={styles.confName}>{sec.conference}</span>
              <span className={hs.count}>{sec.colleges.length}</span>
            </div>
            {sec.colleges.map((c) => {
              i++;
              const idx = i;
              const where = [c.city, c.state].filter(Boolean).join(', ');
              return (
                <div
                  key={`${sec.division}|${sec.conference}|${c.name}`}
                  data-i={idx}
                  role="option"
                  aria-selected={c.name === value}
                  className={`${hs.item} ${idx === active ? hs.itemActive : ''} ${c.name === value ? hs.itemOn : ''}`}
                  onMouseEnter={() => setActive(idx)}
                  onClick={() => pick(idx)}
                >
                  {c.logoUrl
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img src={c.logoUrl} alt="" className={hs.logo} loading="lazy" />
                    : <span className={hs.logoBlank} aria-hidden="true">{c.name.charAt(0)}</span>}
                  <span className={hs.name}>{c.name}</span>
                  {where && <span className={hs.city}>{where}</span>}
                </div>
              );
            })}
          </div>
        );
      })}
      {rows[rows.length - 1]?.kind === 'custom' && (() => {
        const idx = rows.length - 1 + base;
        const text = (rows[rows.length - 1] as { text: string }).text;
        return (
          <div
            data-i={idx}
            role="option"
            aria-selected={false}
            className={`${hs.item} ${hs.custom} ${idx === active ? hs.itemActive : ''}`}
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
        aria-label={open ? 'Close college list' : 'Open college list'}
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
