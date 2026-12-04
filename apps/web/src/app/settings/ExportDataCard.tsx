'use client';

/* Settings -> Academy -> Export All Data (Admin).

   Pulls every table from the API a page at a time and builds the file in
   the browser: an Excel workbook (one sheet per table) or a JSON file with
   everything. Passwords, sign-in tokens, private messages, notifications,
   photos and uploaded files are never included -- the API leaves them out.
   Videos are listed (title, date, link), not downloaded. */
import { useState } from 'react';
import * as api from '@/lib/api';
import styles from './page.module.css';

type Format = 'xlsx' | 'json';

/** Excel refuses any cell longer than this. */
const CELL_MAX = 32767;
const PAGE = 2000;

function stamp() {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function cellValue(v: unknown): string | number | boolean | Date | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    /* ISO timestamps from the API become real Excel dates. */
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(v)) return new Date(v);
    return v.length > CELL_MAX ? `${v.slice(0, CELL_MAX - 60)} …(cut short -- the JSON export has the full text)` : v;
  }
  const s = JSON.stringify(v);
  return s.length > CELL_MAX ? `${s.slice(0, CELL_MAX - 60)} …(cut short -- the JSON export has the full text)` : s;
}

/** Excel sheet names: 31 chars, no []:*?/\ and unique. */
function sheetName(label: string, used: Set<string>) {
  const base = label.replace(/[[\]:*?/\\]/g, ' ').slice(0, 31).trim() || 'Sheet';
  let name = base;
  for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base.slice(0, 27)} (${i})`;
  used.add(name.toLowerCase());
  return name;
}

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function ExportDataCard() {
  const [busy, setBusy] = useState<Format | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number; label: string } | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');

  const run = async (format: Format) => {
    setBusy(format);
    setError('');
    setNote('');
    try {
      const tables = await api.getExportTables();
      const total = tables.reduce((n, t) => n + t.count, 0);
      let done = 0;
      setProgress({ done, total, label: 'Starting…' });
      const all: { key: string; label: string; rows: Record<string, unknown>[] }[] = [];
      for (const t of tables) {
        const rows: Record<string, unknown>[] = [];
        if (t.count > 0) {
          for (let skip = 0; ; skip += PAGE) {
            setProgress({ done, total, label: t.label });
            const page = await api.getExportPage(t.key, skip, PAGE);
            rows.push(...page.rows);
            done += page.rows.length;
            if (page.done || page.rows.length === 0) break;
          }
        }
        all.push({ key: t.key, label: t.label, rows });
      }
      setProgress({ done, total, label: 'Building the file…' });

      if (format === 'json') {
        const out = {
          exportedAt: new Date().toISOString(),
          tables: Object.fromEntries(all.map((t) => [t.key, { label: t.label, rows: t.rows }])),
        };
        download(new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' }), `academy-export-${stamp()}.json`);
      } else {
        const XLSX = await import('xlsx');
        const wb = XLSX.utils.book_new();
        const used = new Set<string>();
        const summary = [
          ['Academy data export', ''],
          ['Exported', new Date().toLocaleString()],
          ['', ''],
          ['Sheet', 'Rows'],
          ...all.map((t) => [t.label, t.rows.length] as [string, number]),
          ['', ''],
          ['Not included: passwords, sign-in links, private messages, notifications, photos, uploaded files and video files (videos are listed with their links).', ''],
        ];
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summary), sheetName('Contents', used));
        for (const t of all) {
          const cols: string[] = [];
          const seen = new Set<string>();
          for (const r of t.rows) for (const k of Object.keys(r)) if (!seen.has(k)) { seen.add(k); cols.push(k); }
          const aoa: unknown[][] = [cols.length ? cols : ['(no rows)']];
          for (const r of t.rows) aoa.push(cols.map((c) => cellValue(r[c])));
          const ws = XLSX.utils.aoa_to_sheet(aoa, { cellDates: true });
          XLSX.utils.book_append_sheet(wb, ws, sheetName(t.label, used));
        }
        const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array', compression: true });
        download(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `academy-export-${stamp()}.xlsx`);
      }
      setNote(`Downloaded ${done.toLocaleString()} rows from ${all.length} tables.`);
    } catch (e: any) {
      setError(e?.message || 'Export failed');
    } finally {
      setBusy(null);
      setProgress(null);
    }
  };

  const pct = progress && progress.total ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0;

  return (
    <div className={styles.card}>
      <h3 className={styles.cardTitle}>Export All Data</h3>
      <p className={styles.cardDesc}>
        Download a copy of the academy&apos;s data: athletes, reports and metrics, training calendars, check-ins,
        journals, videos (as links), drills, programs and more. Excel gives one sheet per table; JSON keeps
        everything in full. Passwords, sign-in links, private messages, photos and uploaded files are never included.
      </p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <button type="button" className={styles.btn} onClick={() => void run('xlsx')} disabled={!!busy}>
          {busy === 'xlsx' ? 'Exporting…' : 'Download Excel (.xlsx)'}
        </button>
        <button type="button" className={styles.btnSecondary} onClick={() => void run('json')} disabled={!!busy}>
          {busy === 'json' ? 'Exporting…' : 'Download JSON'}
        </button>
      </div>
      {progress && (
        <div style={{ marginTop: 10 }}>
          <div style={{ height: 6, borderRadius: 3, background: 'var(--lt-border, rgba(0,0,0,0.1))', overflow: 'hidden' }}>
            <div style={{ width: `${pct}%`, height: '100%', background: 'var(--accent, #2563eb)', transition: 'width 0.2s' }} />
          </div>
          <span className={styles.rowSub}>{progress.label} · {progress.done.toLocaleString()} / {progress.total.toLocaleString()} rows</span>
        </div>
      )}
      {note && <p className={styles.feedbackOk} style={{ marginTop: 8 }}>{note}</p>}
      {error && <p className={styles.feedbackErr} style={{ marginTop: 8 }}>{error}</p>}
    </div>
  );
}
