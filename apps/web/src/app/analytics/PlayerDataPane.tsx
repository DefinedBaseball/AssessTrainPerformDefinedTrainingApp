'use client';

/* ─────────────────────────────────────────────────────────────────────────
   Data -> Player Data (coaches only): pick an athlete and see every data
   point they have, a table per device / entry type, grouped by position.
   Hitting narrows by device (its files + its manual entries). Hitting and
   Pitching each switch between the numbers (the tables) and Charts: every
   session on its own charts.
   Every column can be filtered (text, or > < = and ranges on numbers) and
   sorted. Each row ends with Delete; a deleted point sits in "Recently
   deleted" for 30 days with Restore. Viewer coaches can look, not delete.
   ───────────────────────────────────────────────────────────────────────── */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import * as api from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { VideoPlayerModal } from '@/components/assessment/VideoPlayerModal';
import styles from './page.module.css';

type Section = api.PlayerDataSection;
type Point = api.PlayerDataPoint;
type Table = api.PlayerDataTable;
type Cell = api.PlayerDataCell;

const SECTION_LABEL: Record<Section, string> = {
  PITCHING: 'Pitching', HITTING: 'Hitting', CATCHING: 'Catching', INFIELD: 'Infield', OUTFIELD: 'Outfield', SPEED: 'Speed', OTHER: 'Other',
};
const PitchCharts = dynamic(() => import('./PitchCharts'), { ssr: false });
const HittingCharts = dynamic(() => import('./HittingCharts'), { ssr: false });

/** The device each Hitting table is from; its manual entries go with it. */
const HITTING_SOURCE: Record<string, string> = {
  HITTRAX: 'HitTrax', HITTRAX_POI: 'HitTrax', TYPED_HITTRAX: 'HitTrax',
  BLAST_MOTION: 'Blast Motion', TYPED_BLAST: 'Blast Motion',
  FULL_SWING: 'Full Swing', TYPED_FULL_SWING: 'Full Swing',
};
const HITTING_SOURCES = ['HitTrax', 'Blast Motion', 'Full Swing'];
const SESSION_SOURCE: Record<string, string> = { HITTRAX: 'HitTrax', FULL_SWING: 'Full Swing' };

const PAGE = 100;
const LAST_ATHLETE = 'data.playerData.athlete';

/* Lead columns every table has, then the table's own, then Video. */
const LEAD = [
  { key: '__date', label: 'Date', numeric: false },
  { key: '__report', label: 'Report', numeric: false },
  { key: '__session', label: 'File / Session', numeric: false },
];

const fmtDate = (iso: string | null) => {
  if (!iso) return '';
  /* A manual entry is a plain day, and a file whose dates have no time reads
     as exactly midnight UTC: show the day itself, never the evening before. */
  const day = /^(\d{4}-\d{2}-\d{2})(T00:00:00(\.000)?Z)?$/.exec(iso);
  const d = new Date(day ? `${day[1]}T12:00:00Z` : iso);
  if (Number.isNaN(d.getTime())) return '';
  if (day) return d.toLocaleDateString(undefined, { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
};
const fmtCell = (v: Cell) => (v == null ? '' : typeof v === 'number' ? String(Math.round(v * 1000) / 1000) : v);

function refKey(r: api.PlayerDataRef): string {
  switch (r.kind) {
    case 'metrics': return `m:${r.ids[0]}`;
    case 'typed': return `t:${r.reportId}:${r.block}`;
    case 'entry': return `e:${r.reportId}:${r.entryId}:${r.of ?? ''}`;
    case 'box': return `b:${r.reportId}:${r.path}:${r.list}:${r.index}`;
    case 'move': return `v:${r.reportId}:${r.catchId}`;
    case 'armThrow': return `a:${r.reportId}:${r.root}:${r.index}`;
  }
}

/** The value a column filters / sorts on for a point. */
function valueOf(p: Point, key: string): Cell {
  if (key === '__date') return p.at;
  if (key === '__report') return p.report?.title ?? null;
  if (key === '__session') return p.session;
  if (key === '__video') return p.videos.map((v) => v.title).join(', ') || null;
  return p.cells[key] ?? null;
}

/**
 * One column filter. Numbers: "> 90", ">= 90", "< 80", "80-90", "= 85",
 * "!= 0"; anything else matches text. Text: contains (case-insensitive),
 * "=x" exact, "!x" doesn't contain, "empty" / "!empty" for blanks.
 */
export function matchesFilter(value: Cell, raw: string, numeric: boolean, display: string): boolean {
  const f = raw.trim();
  if (!f) return true;
  const lower = f.toLowerCase();
  if (lower === 'empty') return value == null || value === '';
  if (lower === '!empty') return !(value == null || value === '');
  if (numeric) {
    const n = typeof value === 'number' ? value : value == null ? null : Number(value);
    const cmp = /^(>=|<=|!=|>|<|=)\s*(-?\d+(?:\.\d+)?)$/.exec(f);
    if (cmp) {
      if (n == null || !Number.isFinite(n)) return false;
      const x = Number(cmp[2]);
      switch (cmp[1]) {
        case '>': return n > x;
        case '>=': return n >= x;
        case '<': return n < x;
        case '<=': return n <= x;
        case '=': return n === x;
        case '!=': return n !== x;
      }
    }
    const range = /^(-?\d+(?:\.\d+)?)\s*(?:-|to|–)\s*(-?\d+(?:\.\d+)?)$/.exec(f);
    if (range) {
      if (n == null || !Number.isFinite(n)) return false;
      const [a, b] = [Number(range[1]), Number(range[2])].sort((x, y) => x - y);
      return n >= a && n <= b;
    }
  }
  const text = display.toLowerCase();
  if (lower.startsWith('=')) return text === lower.slice(1).trim();
  if (lower.startsWith('!')) return !text.includes(lower.slice(1).trim());
  return text.includes(lower);
}

export function PlayerDataPane() {
  const { isViewer } = useAuth();
  const [players, setPlayers] = useState<api.Player[]>([]);
  const [playerId, setPlayerId] = useState<string>('');
  const [query, setQuery] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [data, setData] = useState<api.PlayerDataResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [section, setSection] = useState<Section | 'ALL'>('ALL');
  /** Hitting: one device, or all. */
  const [source, setSource] = useState('ALL');
  /** Hitting / Pitching: the charts instead of the tables. */
  const [charts, setCharts] = useState(false);
  const [onlyBad, setOnlyBad] = useState(false);
  const [showDeleted, setShowDeleted] = useState(false);
  const [toast, setToast] = useState<{ text: string; deletedId?: string } | null>(null);
  const [video, setVideo] = useState<{ url: string; title: string; startAt?: number } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The athlete on screen -- a slow answer for an earlier pick is dropped. */
  const wanted = useRef('');

  useEffect(() => {
    api.getPlayers().then((list) => {
      setPlayers(list);
      const last = typeof window !== 'undefined' ? window.localStorage.getItem(LAST_ATHLETE) : null;
      if (last && list.some((p) => p.id === last)) setPlayerId(last);
    }).catch(() => setPlayers([]));
  }, []);

  /* `quiet`: refresh in place after a delete / restore -- the tables stay
     up (filters, sort and scroll kept) while the fresh copy loads. A CSV
     reading's place in its list moves when one before it is deleted, so the
     page always works from the server's latest copy. */
  const load = useCallback(async (id: string, quiet = false) => {
    if (!quiet) wanted.current = id;
    if (!id) { setData(null); return; }
    if (!quiet) { setLoading(true); setError(''); }
    try {
      const fresh = await api.getPlayerData(id);
      if (id === wanted.current) setData(fresh);
    } catch (e: any) {
      if (!quiet && id === wanted.current) {
        setError(e?.message || 'Could not load this athlete\'s data.');
        setData(null);
      }
    } finally {
      if (!quiet && id === wanted.current) setLoading(false);
    }
  }, []);
  useEffect(() => { void load(playerId); }, [playerId, load]);

  const showSection = (s: Section | 'ALL') => { setSection(s); setSource('ALL'); setCharts(false); };
  const pick = (p: api.Player) => {
    setPlayerId(p.id);
    setQuery('');
    setPickerOpen(false);
    showSection('ALL');
    setShowDeleted(false);
    try { window.localStorage.setItem(LAST_ATHLETE, p.id); } catch { /* private window */ }
  };

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = [...players].sort((a, b) => `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`));
    // Every athlete -- the list scrolls; typing narrows it.
    return q ? list.filter((p) => `${p.firstName} ${p.lastName}`.toLowerCase().includes(q)) : list;
  }, [players, query]);

  const sections = useMemo(() => {
    const m = new Map<Section, number>();
    for (const t of data?.tables ?? []) m.set(t.section, (m.get(t.section) ?? 0) + t.points.length);
    return [...m];
  }, [data]);
  const inSection = (data?.tables ?? []).filter((t) => section === 'ALL' || t.section === section);
  const shown = section === 'HITTING' && source !== 'ALL' ? inSection.filter((t) => HITTING_SOURCE[t.key] === source) : inSection;
  const countOf = (tables: Table[]) => tables.reduce((n, t) => n + t.points.length, 0);
  const showCharts = (section === 'PITCHING' || section === 'HITTING') && charts;
  const sessions = useMemo(
    () => (data?.charts.sessions ?? []).filter((s) => s.section === section && (source === 'ALL' || SESSION_SOURCE[s.source] === source)),
    [data, section, source],
  );

  const showToast = (t: { text: string; deletedId?: string }) => {
    setToast(t);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 15000);
  };
  /* Hovering the toast holds it open (Undo stays reachable). */
  const holdToast = (hold: boolean) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    if (!hold) toastTimer.current = setTimeout(() => setToast(null), 6000);
  };
  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);

  const removePoint = async (table: Table, point: Point) => {
    if (!data) return;
    const res = await api.deletePlayerDataPoint(data.player.id, point.ref);
    const key = refKey(point.ref);
    setData((d) => d && {
      ...d,
      deleted: d.deleted + 1,
      tables: d.tables
        .map((t) => (t.key === table.key ? { ...t, points: t.points.filter((p) => refKey(p.ref) !== key) } : t))
        .filter((t) => t.points.length > 0),
    });
    showToast({ text: `Deleted ${point.label}`, deletedId: res.deletedId });
    void load(data.player.id, true);
  };

  const undo = async (deletedId: string) => {
    setToast(null);
    try {
      await api.restoreDataPoint(deletedId);
      showToast({ text: 'Restored' });
      await load(playerId, true);
    } catch (e: any) {
      showToast({ text: e?.message || 'Could not restore it.' });
    }
  };

  const openVideo = async (v: api.PlayerDataVideo) => {
    if (v.url && !v.id) {
      if (/^https:\/\//i.test(v.url)) window.open(v.url, '_blank', 'noopener,noreferrer');
      return;
    }
    if (!v.id) return;
    try {
      const full = await api.getVideo(v.id);
      const url = full.originalUrl || full.hlsUrl;
      if (!url) throw new Error('That video is still processing.');
      setVideo({ url, title: v.title, startAt: v.startSec });
    } catch (e: any) {
      showToast({ text: e?.message || 'Could not open that video.' });
    }
  };

  const current = players.find((p) => p.id === playerId);
  const total = (data?.tables ?? []).reduce((n, t) => n + t.points.length, 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className={styles.card}>
        <div className={styles.cardHeader}>
          <div>
            <h3 className={styles.cardTitle}>Player Data</h3>
            <p className={styles.cardDesc}>
              Every data point an athlete has, by position: each pitch, batted ball, swing set, throw and typed number.
              Filter any column ({'>'} 90, 80-90, text). {isViewer ? 'Viewer accounts can look but not delete.' : 'Delete a bad reading at the end of its row — it can be restored for 30 days, and everything built from it (report numbers, averages, leaderboards) updates.'}
            </p>
          </div>
          {data && (
            <button className={styles.btnSecondary} onClick={() => setShowDeleted((s) => !s)}>
              {showDeleted ? '← Back to data' : `Recently deleted (${data.deleted})`}
            </button>
          )}
        </div>

        <div className={styles.pdControls}>
          <div className={styles.pdPicker}>
            <label className={styles.pdLabel}>Athlete</label>
            <input
              className={styles.input}
              placeholder={current ? `${current.firstName} ${current.lastName}` : 'Search athletes…'}
              value={query}
              onChange={(e) => { setQuery(e.target.value); setPickerOpen(true); }}
              onFocus={() => setPickerOpen(true)}
              onBlur={() => setTimeout(() => setPickerOpen(false), 150)}
              onKeyDown={(e) => { if (e.key === 'Enter' && matches[0]) pick(matches[0]); if (e.key === 'Escape') setPickerOpen(false); }}
            />
            {pickerOpen && matches.length > 0 && (
              <div className={styles.pdMatches} role="listbox">
                {matches.map((p) => (
                  <button key={p.id} type="button" role="option" aria-selected={p.id === playerId} className={styles.pdMatch} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(p)}>
                    {p.firstName} {p.lastName}{p.gradYear ? <span className={styles.pdMuted}> · {p.gradYear}</span> : null}
                  </button>
                ))}
              </div>
            )}
          </div>
          {data && !showDeleted && !showCharts && (
            <label className={styles.pdCheck}>
              <input type="checkbox" checked={onlyBad} onChange={(e) => setOnlyBad(e.target.checked)} />
              Only readings that can&apos;t be real
            </label>
          )}
        </div>

        {loading && <div className={styles.feedback} style={{ marginTop: 12 }}>Loading…</div>}
        {error && <div className={`${styles.feedback} ${styles.feedbackErr}`} style={{ marginTop: 12 }}>{error}</div>}
        {data && !loading && !showDeleted && (
          <div className={styles.subTabs} style={{ marginTop: 14, marginBottom: 0, flexWrap: 'wrap' }}>
            <button className={`${styles.subTab} ${section === 'ALL' ? styles.subTabActive : ''}`} onClick={() => showSection('ALL')}>All ({total})</button>
            {sections.map(([s, n]) => (
              <button key={s} className={`${styles.subTab} ${section === s ? styles.subTabActive : ''}`} onClick={() => showSection(s)}>
                {SECTION_LABEL[s]} ({n})
              </button>
            ))}
          </div>
        )}
        {data && !loading && !showDeleted && section === 'HITTING' && (
          <div className={styles.pdSource} role="group" aria-label="Hitting data from">
            <span className={styles.pdLabel}>Data from</span>
            <div className={styles.subTabs} style={{ marginBottom: 0, flexWrap: 'wrap' }}>
              {['ALL', ...HITTING_SOURCES].map((s) => (
                <button key={s} aria-pressed={source === s} className={`${styles.subTab} ${source === s ? styles.subTabActive : ''}`} onClick={() => setSource(s)}>
                  {s === 'ALL' ? 'All' : `${s} (${countOf(inSection.filter((t) => HITTING_SOURCE[t.key] === s))})`}
                </button>
              ))}
            </div>
          </div>
        )}
        {data && !loading && !showDeleted && (section === 'PITCHING' || section === 'HITTING') && (
          <div className={styles.pdSource} role="group" aria-label={`${SECTION_LABEL[section]} view`}>
            <span className={styles.pdLabel}>{section === 'PITCHING' ? 'TrackMan' : 'Show'}</span>
            <div className={styles.subTabs} style={{ marginBottom: 0, flexWrap: 'wrap' }}>
              <button aria-pressed={!charts} className={`${styles.subTab} ${!charts ? styles.subTabActive : ''}`} onClick={() => setCharts(false)}>{section === 'PITCHING' ? 'Pitch' : 'Hitting'} Metrics ({countOf(shown)})</button>
              <button aria-pressed={charts} className={`${styles.subTab} ${charts ? styles.subTabActive : ''}`} onClick={() => setCharts(true)}>Charts</button>
            </div>
          </div>
        )}
      </div>

      {data && !loading && showDeleted && (
        <DeletedList playerId={data.player.id} onRestored={() => { setShowDeleted(false); void load(data.player.id, true); showToast({ text: 'Restored' }); }} />
      )}

      {data && !loading && !showDeleted && !showCharts && shown.length === 0 && (
        <div className={styles.card}><p className={styles.cardDesc}>No {section === 'HITTING' && source !== 'ALL' ? `${source} ` : ''}data points for {data.player.name} yet.</p></div>
      )}

      {data && !loading && !showDeleted && showCharts && (section === 'PITCHING' ? (
        <PitchCharts key={data.player.id} playerId={data.player.id} sessions={sessions} repeated={data.charts.repeated.PITCHING} />
      ) : source === 'Blast Motion' ? (
        <div className={styles.card}><p className={styles.cardDesc}>Blast Motion measures the swing, not where the ball went, so there is nothing to chart here. Its numbers are under Hitting Metrics.</p></div>
      ) : (
        <HittingCharts key={`${data.player.id}:${source}`} playerId={data.player.id} sessions={sessions} repeated={source === 'ALL' ? data.charts.repeated.HITTING : 0} />
      ))}

      {data && !loading && !showDeleted && !showCharts && shown.map((t) => (
        <DataTable
          key={`${data.player.id}:${t.key}`}
          table={t}
          onlyBad={onlyBad}
          canDelete={!isViewer}
          onDelete={(p) => removePoint(t, p)}
          onVideo={openVideo}
        />
      ))}

      {toast && (
        <div className={styles.pdToast} role="status" onMouseEnter={() => holdToast(true)} onMouseLeave={() => holdToast(false)}>
          <span>{toast.text}</span>
          {toast.deletedId && <button className={styles.btnSecondary} onClick={() => undo(toast.deletedId!)}>Undo</button>}
          <button className={styles.pdIconBtn} aria-label="Close" onClick={() => setToast(null)}>✕</button>
        </div>
      )}

      {video && (
        <VideoPlayerModal videoUrl={video.url} title={video.title} startAt={video.startAt} onClose={() => setVideo(null)} />
      )}
    </div>
  );
}

/* ── One table ─────────────────────────────────────────────────────────── */

function DataTable({ table, onlyBad, canDelete, onDelete, onVideo }: {
  table: Table;
  onlyBad: boolean;
  canDelete: boolean;
  onDelete: (p: Point) => Promise<void>;
  onVideo: (v: api.PlayerDataVideo) => void;
}) {
  const hasVideo = table.points.some((p) => p.videos.length > 0);
  const columns = useMemo(
    () => [...LEAD, ...table.columns, ...(hasVideo ? [{ key: '__video', label: 'Video', numeric: false }] : [])],
    [table.columns, hasVideo],
  );
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 }>({ key: '__date', dir: -1 });
  const [limit, setLimit] = useState(PAGE);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState('');

  const display = useCallback((p: Point, key: string) => (key === '__date' ? fmtDate(p.at) : fmtCell(valueOf(p, key))), []);

  const rows = useMemo(() => {
    const active = Object.entries(filters).filter(([, f]) => f.trim());
    const list = table.points.filter((p) =>
      (!onlyBad || !!p.warn)
      && active.every(([key, f]) => {
        const col = columns.find((c) => c.key === key);
        return matchesFilter(valueOf(p, key), f, !!col?.numeric, display(p, key));
      }));
    const col = columns.find((c) => c.key === sort.key);
    return list.sort((a, b) => {
      const x = valueOf(a, sort.key);
      const y = valueOf(b, sort.key);
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      const c = col?.numeric && typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true });
      return c * sort.dir;
    });
  }, [table.points, filters, columns, sort, onlyBad, display]);

  const filtered = Object.values(filters).some((f) => f.trim());
  if (onlyBad && rows.length === 0 && !filtered) return null;

  const doDelete = async (p: Point) => {
    const k = refKey(p.ref);
    setBusy(k);
    setErr('');
    try {
      await onDelete(p);
      setConfirming(null);
    } catch (e: any) {
      setErr(e?.message || 'Could not delete it.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={styles.card} style={{ padding: 16 }}>
      <div className={styles.cardHeader} style={{ marginBottom: 10 }}>
        <div>
          <h3 className={styles.cardTitle}>
            <span className={styles.pdMuted}>{SECTION_LABEL[table.section]} · </span>{table.title}
            <span className={styles.pdMuted}> ({rows.length === table.points.length ? table.points.length : `${rows.length} of ${table.points.length}`})</span>
          </h3>
          {table.note && <p className={styles.cardDesc}>{table.note}</p>}
        </div>
        {filtered && <button className={styles.btnSecondary} onClick={() => setFilters({})}>Clear filters</button>}
      </div>
      {err && <div className={`${styles.feedback} ${styles.feedbackErr}`} style={{ marginBottom: 8 }}>{err}</div>}
      <div className={styles.pdTableWrap}>
        <table className={styles.pdTable}>
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c.key} className={c.numeric ? styles.pdNum : undefined}>
                  <button
                    type="button"
                    className={styles.pdSort}
                    onClick={() => setSort((s) => ({ key: c.key, dir: s.key === c.key ? (s.dir === 1 ? -1 : 1) : (c.numeric || c.key === '__date' ? -1 : 1) }))}
                  >
                    {c.label}{sort.key === c.key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
                  </button>
                </th>
              ))}
              {canDelete && <th className={styles.pdActions} aria-label="Delete" />}
            </tr>
            <tr className={styles.pdFilterRow}>
              {columns.map((c) => (
                <th key={c.key}>
                  <input
                    className={styles.pdFilter}
                    value={filters[c.key] ?? ''}
                    placeholder={c.numeric ? '> < 80-90' : 'filter'}
                    aria-label={`Filter ${c.label}`}
                    onChange={(e) => { setFilters((f) => ({ ...f, [c.key]: e.target.value })); setLimit(PAGE); }}
                  />
                </th>
              ))}
              {canDelete && <th className={styles.pdActions} />}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, limit).map((p) => {
              const k = refKey(p.ref);
              return (
                <tr key={k} className={p.warn ? styles.pdWarn : undefined}>
                  {columns.map((c, i) => {
                    if (c.key === '__video') {
                      return (
                        <td key={c.key}>
                          {p.videos.map((v, j) => (
                            <button key={j} type="button" className={styles.pdVideoBtn} onClick={() => onVideo(v)} title={v.startSec ? `Starts ${v.startSec}s in` : v.title}>
                              ▶ {v.title}
                            </button>
                          ))}
                        </td>
                      );
                    }
                    return (
                      <td key={c.key} className={c.numeric ? styles.pdNum : undefined}>
                        {i === 0 && p.warn && <span className={styles.pdWarnIcon} title={p.warn}>⚠ </span>}
                        {display(p, c.key)}
                      </td>
                    );
                  })}
                  {canDelete && (
                    <td className={styles.pdActions}>
                      {confirming === k ? (
                        <span className={styles.pdConfirm}>
                          <button type="button" className={styles.pdYes} disabled={busy === k} onClick={() => doDelete(p)}>{busy === k ? '…' : 'Delete'}</button>
                          <button type="button" className={styles.pdIconBtn} onClick={() => setConfirming(null)} aria-label="Cancel">✕</button>
                        </span>
                      ) : (
                        <button type="button" className={styles.pdDelete} title={`Delete ${p.label}`} aria-label={`Delete ${p.label}`} onClick={() => setConfirming(k)}>
                          <TrashIcon />
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr><td colSpan={columns.length + (canDelete ? 1 : 0)} className={styles.pdMuted}>No data points match these filters.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {rows.length > limit && (
        <div style={{ marginTop: 10, display: 'flex', gap: 8, alignItems: 'center' }}>
          <button className={styles.btnSecondary} onClick={() => setLimit((n) => n + PAGE)}>Show {Math.min(PAGE, rows.length - limit)} more</button>
          <span className={styles.pdMuted}>Showing {limit} of {rows.length}</span>
        </div>
      )}
    </div>
  );
}

/* ── Recently deleted ──────────────────────────────────────────────────── */

function DeletedList({ playerId, onRestored }: { playerId: string; onRestored: () => void }) {
  const { isViewer } = useAuth();
  const [list, setList] = useState<api.DeletedDataPoint[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    api.getDeletedDataPoints(playerId).then(setList).catch((e) => setErr(e?.message || 'Could not load the deleted list.'));
  }, [playerId]);

  const restore = async (id: string) => {
    setBusy(id);
    setErr('');
    try {
      await api.restoreDataPoint(id);
      onRestored();
    } catch (e: any) {
      setErr(e?.message || 'Could not restore it.');
    } finally {
      setBusy(null);
    }
  };

  const daysLeft = (iso: string) => Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000));

  return (
    <div className={styles.card}>
      <div className={styles.cardHeader} style={{ marginBottom: 10 }}>
        <div>
          <h3 className={styles.cardTitle}>Recently deleted</h3>
          <p className={styles.cardDesc}>Deleted data points stay here for 30 days. Restore puts one back and updates everything built from it.</p>
        </div>
      </div>
      {err && <div className={`${styles.feedback} ${styles.feedbackErr}`} style={{ marginBottom: 8 }}>{err}</div>}
      {!list && !err && <div className={styles.feedback}>Loading…</div>}
      {list && list.length === 0 && <p className={styles.cardDesc}>Nothing deleted in the last 30 days.</p>}
      {list && list.length > 0 && (
        <div className={styles.pdTableWrap}>
          <table className={styles.pdTable}>
            <thead>
              <tr><th>Data point</th><th>Section</th><th>Recorded</th><th>Deleted</th><th>By</th><th>Clears in</th>{!isViewer && <th className={styles.pdActions} />}</tr>
            </thead>
            <tbody>
              {list.map((d) => (
                <tr key={d.id}>
                  <td>{d.label}</td>
                  <td>{SECTION_LABEL[d.section] ?? d.section}</td>
                  <td>{fmtDate(d.at)}</td>
                  <td>{fmtDate(d.deletedAt)}</td>
                  <td>{d.deletedByName ?? ''}</td>
                  <td>{daysLeft(d.expiresAt)} days</td>
                  {!isViewer && (
                    <td className={styles.pdActions}>
                      <button className={styles.btnSecondary} disabled={busy === d.id} onClick={() => restore(d.id)}>{busy === d.id ? 'Restoring…' : 'Restore'}</button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function TrashIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" />
    </svg>
  );
}
