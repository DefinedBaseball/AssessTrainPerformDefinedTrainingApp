'use client';

/* After Finish: add the HitTrax session CSV, check which athlete each row
   goes to, and Save — each athlete's rows go onto their most recent Hitting
   report as their own session. Also shows a saved capture's result. */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import * as api from '@/lib/api';
import type { HitTraxCapture, HitTraxReview, Player } from '@/lib/api';
import theme from '../dashTheme.module.css';
import { loadRecent, playerName } from './AthletePicker';
import { ConfirmDialog, fmtTime, fmtWhen } from './ui';
import styles from './hittrax.module.css';

const HOW_LABEL: Record<string, string> = {
  counter: 'Pitch count',
  time: 'Time',
  tee: 'Tee swing',
  selection: 'Who was picked',
};

const fmt1 = (v: number | null) => (v == null ? '—' : v.toFixed(1));
const fmt0 = (v: number | null) => (v == null ? '—' : String(Math.round(v)));

export function ReviewView({
  capture, onChange, onClose,
}: {
  capture: HitTraxCapture;
  onChange: (c: HitTraxCapture) => void;
  onClose: () => void;
}) {
  const id = capture.id;
  const [players, setPlayers] = useState<Player[]>([]);
  const [review, setReview] = useState<HitTraxReview | null>(null);
  const [picks, setPicks] = useState<Record<number, string | null>>({});
  const [loadingReview, setLoadingReview] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [over, setOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [giveTo, setGiveTo] = useState('');
  const [confirm, setConfirm] = useState<'save' | 'discard' | null>(null);
  const [working, setWorking] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const saved = capture.status === 'SAVED';
  const priorSaved = capture.result?.saved ?? [];

  useEffect(() => {
    if (saved) return;
    api.getPlayers().then(setPlayers).catch(() => undefined);
  }, [saved]);

  const applyReview = useCallback((r: HitTraxReview) => {
    setReview(r);
    setPicks(Object.fromEntries(r.rows.map((row) => [row.n, row.playerId])));
    setSelected(new Set());
  }, []);

  // A CSV added earlier: show its review straight away.
  useEffect(() => {
    if (saved || !capture.csvName) return;
    setLoadingReview(true);
    api.getHitTraxReview(id)
      .then(applyReview)
      .catch((e) => setError((e as Error).message || 'Couldn’t load the review.'))
      .finally(() => setLoadingReview(false));
  }, [id, saved, capture.csvName, applyReview]);

  const names = useMemo(() => {
    const m: Record<string, string> = { ...capture.athletes, ...(review?.names ?? {}) };
    for (const p of players) m[p.id] = playerName(p);
    return m;
  }, [players, capture.athletes, review]);

  /* Choices for a row: everyone in this capture + recent hitters. The bulk
     "Give to" list has the whole roster. */
  const rowChoices = useMemo(() => {
    const ids = new Set<string>([
      ...Object.keys(capture.athletes),
      ...Object.keys(review?.names ?? {}),
      ...Object.values(picks).filter(Boolean) as string[],
      ...loadRecent(),
    ]);
    return [...ids].filter((x) => names[x]).sort((a, b) => names[a].localeCompare(names[b]));
  }, [capture.athletes, review, picks, names]);
  const roster = useMemo(() => [...players].sort((a, b) => playerName(a).localeCompare(playerName(b))), [players]);

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setUploading(true);
    try {
      applyReview(await api.uploadHitTraxCsv(id, file));
      onChange(await api.getHitTraxCapture(id));
    } catch (e) {
      setError((e as Error).message || 'Couldn’t read that CSV.');
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  const resume = async () => {
    setWorking(true);
    setError(null);
    try { onChange(await api.resumeHitTraxCapture(id)); }
    catch (e) { setError((e as Error).message || 'Couldn’t continue the capture.'); }
    finally { setWorking(false); }
  };

  const discard = async () => {
    setWorking(true);
    setError(null);
    try {
      await api.discardHitTraxCapture(id);
      onClose();
    } catch (e) {
      setError((e as Error).message || 'Couldn’t discard the capture.');
      setConfirm(null);
    } finally {
      setWorking(false);
    }
  };

  /* Per-athlete totals from the coach's current picks. */
  const totals = useMemo(() => {
    if (!review) return [];
    const m = new Map<string, { rows: number; inPlay: number; noContact: number; tee: number; from: number; to: number; warn: number }>();
    for (const r of review.rows) {
      const pid = picks[r.n];
      if (!pid) continue;
      const t = m.get(pid) ?? { rows: 0, inPlay: 0, noContact: 0, tee: 0, from: r.at, to: r.at, warn: 0 };
      t.rows++;
      if (r.velo > 0) t.inPlay++; else t.noContact++;
      if (r.tee) t.tee++;
      t.from = Math.min(t.from, r.at);
      t.to = Math.max(t.to, r.at);
      if (r.warn) t.warn++;
      m.set(pid, t);
    }
    return [...m.entries()].sort((a, b) => a[1].from - b[1].from);
  }, [review, picks]);
  const unassigned = review ? review.rows.filter((r) => !picks[r.n]).length : 0;

  const save = async () => {
    if (!review) return;
    setWorking(true);
    setError(null);
    try {
      await api.saveHitTraxCapture(id, review.rows.map((r) => ({ n: r.n, playerId: picks[r.n] ?? null })));
      onChange(await api.getHitTraxCapture(id));
    } catch (e) {
      setError((e as Error).message || 'Saving failed.');
      // The server keeps whatever was saved; refresh to show it.
      api.getHitTraxCapture(id).then(onChange).catch(() => undefined);
    } finally {
      setWorking(false);
      setConfirm(null);
    }
  };

  const toggle = (n: number) => setSelected((s) => {
    const next = new Set(s);
    if (next.has(n)) next.delete(n); else next.add(n);
    return next;
  });
  const allSelected = !!review && review.rows.length > 0 && review.rows.every((r) => selected.has(r.n));
  const give = () => {
    const pid = giveTo === '__nobody' ? null : giveTo;
    setPicks((p) => {
      const next = { ...p };
      for (const n of selected) next[n] = pid;
      return next;
    });
    setSelected(new Set());
    setGiveTo('');
  };

  /* ── Saved ── */
  if (saved) {
    return (
      <div className={theme.stack}>
        <div className={`${theme.bubble} ${styles.pad}`}>
          <h2 className={styles.sectionTitle}>Saved {capture.savedAt ? fmtWhen(capture.savedAt) : ''}</h2>
          <p className={`${styles.small} ${styles.muted}`} style={{ marginTop: 0 }}>
            Captured {fmtWhen(capture.startedAt)}. Each athlete&apos;s swings are on their most recent Hitting report as their own
            session — pick it under <strong>Session</strong> in the report&apos;s date menu.
          </p>
          <div className={styles.savedList}>
            {priorSaved.map((s) => (
              <div key={s.playerId}>
                <Link href={`/athletes/${s.playerId}?tab=hitting`}>{s.name || names[s.playerId] || 'Athlete'}</Link>
                <span className={styles.muted}>
                  {' '}· {s.rows} swing{s.rows === 1 ? '' : 's'}{s.reportCreated ? ' · new “HitTrax Session” report (they had no Hitting report)' : ''}
                </span>
              </div>
            ))}
          </div>
          <div className={styles.row} style={{ marginTop: 16 }}>
            <button type="button" className="btn btn-outline" onClick={onClose}>All captures</button>
          </div>
        </div>
      </div>
    );
  }

  const live = capture.pitches.filter((p) => !p.removed);
  const liveBy = new Map<string, number>();
  for (const p of live) if (p.playerId) liveBy.set(p.playerId, (liveBy.get(p.playerId) ?? 0) + 1);

  return (
    <div className={theme.stack}>
      {/* CSV step */}
      <div className={`${theme.bubble} ${styles.pad}`}>
        <div className={styles.row} style={{ alignItems: 'flex-start' }}>
          <div style={{ flex: 1, minWidth: 260 }}>
            <h2 className={styles.sectionTitle}>{review ? 'Session CSV' : 'Add the session CSV'}</h2>
            <p className={`${styles.small} ${styles.muted}`} style={{ marginTop: 0 }}>
              Captured {fmtWhen(capture.startedAt)}
              {capture.endedAt ? ` – ${fmtTime(new Date(capture.endedAt).getTime())}` : ''} · {live.length} pitch{live.length === 1 ? '' : 'es'}
              {liveBy.size > 0 && ` · ${[...liveBy.entries()].map(([pid, n]) => `${names[pid] || 'Athlete'} ${n}`).join(', ')}`}
            </p>
            {!review && (
              <ol className={styles.steps}>
                <li>On HitTrax, open <strong>Reports → Session Review</strong>.</li>
                <li>Pick today&apos;s session and export it with <strong>CSV File</strong>.</li>
                <li>Drop that file below (or click to choose it).</li>
              </ol>
            )}
          </div>
          <div className={styles.row}>
            <button type="button" className="btn btn-outline" onClick={resume} disabled={working || uploading || capture.status !== 'WAITING_CSV'}>
              Keep reading
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setConfirm('discard')} disabled={working || uploading}>
              Discard
            </button>
          </div>
        </div>

        <div
          className={`${styles.drop} ${over ? styles.dropOver : ''}`}
          style={{ marginTop: 14, padding: review ? '14px 16px' : undefined }}
          onClick={() => fileInput.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); void upload(e.dataTransfer.files?.[0]); }}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') fileInput.current?.click(); }}
        >
          <span className={styles.dropTitle}>
            {uploading ? 'Reading the CSV…' : review ? `${capture.csvName || 'CSV'} — drop a different file to replace it` : 'Drop the HitTrax CSV here'}
          </span>
          {!review && !uploading && <span className={`${styles.small} ${styles.muted}`}>or click to choose it · up to 5 MB</span>}
          <input
            ref={fileInput}
            type="file"
            accept=".csv,text/csv"
            style={{ display: 'none' }}
            onChange={(e) => void upload(e.target.files?.[0])}
          />
        </div>

        {capture.result?.error && !error && (
          <div className={styles.errorBox}>
            The last Save stopped: {capture.result.error}
            {priorSaved.length > 0 && ` Already saved: ${priorSaved.map((s) => s.name).join(', ')} — press Save to finish the rest.`}
          </div>
        )}
        {capture.status === 'SAVING' && <div className={styles.problem}>A Save is running. Refresh in a moment to see the result.</div>}
        {error && <div className={styles.errorBox}>{error}</div>}
      </div>

      {loadingReview && <p className={theme.inner} style={{ color: 'var(--text-muted)', textAlign: 'center', padding: 36, margin: 0 }}>Matching the CSV…</p>}

      {review && (
        <>
          {/* Who gets what */}
          <div className={`${theme.bubble} ${styles.pad}`}>
            <div className={styles.row} style={{ marginBottom: 10 }}>
              <h2 className={styles.sectionTitle} style={{ margin: 0 }}>Check the match</h2>
              <span className={styles.spacer} />
              <button
                type="button"
                className="btn btn-primary"
                disabled={working || totals.length === 0 || capture.status === 'SAVING'}
                onClick={() => setConfirm('save')}
              >
                Save to {totals.length} athlete{totals.length === 1 ? '' : 's'}
              </button>
            </div>
            <p className={`${styles.small} ${styles.muted}`} style={{ marginTop: 0 }}>
              {review.rows.length} CSV row{review.rows.length === 1 ? '' : 's'} from this capture
              {review.rows.length > 0 && ` (${fmtTime(Math.min(...review.rows.map((r) => r.at)))} – ${fmtTime(Math.max(...review.rows.map((r) => r.at)))})`}.
              {review.offsetMs != null && Math.abs(review.offsetMs) >= 1000 && ` HitTrax's clock is ${(review.offsetMs / 1000).toFixed(1)} s off this page's — allowed for.`}
            </p>
            {review.warnings.length > 0 && (
              <div className={styles.problem} style={{ marginTop: 0, marginBottom: 12 }}>
                {review.warnings.map((w, i) => <div key={i}>{w}</div>)}
              </div>
            )}
            {totals.length === 0 ? (
              <p className={styles.muted} style={{ margin: 0 }}>No rows are given to an athlete yet.</p>
            ) : (
              <div className={styles.tableWrap} style={{ maxHeight: 'none' }}>
                <table className={`${styles.table} ${styles.summaryTable}`}>
                  <thead>
                    <tr>
                      <th>Athlete</th>
                      <th className={styles.num}>Swings</th>
                      <th className={styles.num}>In play</th>
                      <th className={styles.num}>No contact</th>
                      <th className={styles.num}>Tee</th>
                      <th>Time</th>
                      <th className={styles.num}>To check</th>
                    </tr>
                  </thead>
                  <tbody>
                    {totals.map(([pid, t]) => (
                      <tr key={pid}>
                        <td>{names[pid] || 'Athlete'}</td>
                        <td className={styles.num}>{t.rows}</td>
                        <td className={styles.num}>{t.inPlay}</td>
                        <td className={styles.num}>{t.noContact}</td>
                        <td className={styles.num}>{t.tee}</td>
                        <td>{fmtTime(t.from)} – {fmtTime(t.to)}</td>
                        <td className={styles.num}>{t.warn || ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {unassigned > 0 && (
              <div className={`${styles.small} ${styles.muted}`} style={{ marginTop: 10 }}>
                {unassigned} row{unassigned === 1 ? ' has' : 's have'} no athlete and won&apos;t be saved — give {unassigned === 1 ? 'it' : 'them'} one below if they should be.
              </div>
            )}
          </div>

          {/* Every row */}
          <div className={`${theme.bubble} ${styles.pad}`}>
            <h2 className={styles.sectionTitle}>Rows</h2>
            {selected.size > 0 && (
              <div className={styles.bulk}>
                <strong>{selected.size} selected</strong>
                <select className={`${theme.field} ${styles.bulkSelect}`} value={giveTo} onChange={(e) => setGiveTo(e.target.value)}>
                  <option value="">Give to…</option>
                  {roster.map((p) => <option key={p.id} value={p.id}>{playerName(p)}</option>)}
                  <option value="__nobody">Nobody (don&apos;t save)</option>
                </select>
                <button type="button" className="btn btn-outline btn-sm" disabled={!giveTo} onClick={give}>Give</button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSelected(new Set())}>Clear</button>
              </div>
            )}
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th className={styles.check}>
                      <input
                        type="checkbox"
                        checked={allSelected}
                        onChange={() => setSelected(allSelected ? new Set() : new Set(review.rows.map((r) => r.n)))}
                        aria-label="Select all rows"
                      />
                    </th>
                    <th>#</th>
                    <th>Time</th>
                    <th>P</th>
                    <th className={styles.num}>EV</th>
                    <th className={styles.num}>LA</th>
                    <th className={styles.num}>Dist</th>
                    <th>Result</th>
                    <th>Athlete</th>
                    <th>Matched by</th>
                  </tr>
                </thead>
                <tbody>
                  {review.rows.map((r) => {
                    const pid = picks[r.n] ?? null;
                    const changed = pid !== r.playerId;
                    return (
                      <tr key={r.n} className={r.warn ? styles.rowWarn : ''}>
                        <td className={styles.check}>
                          <input type="checkbox" checked={selected.has(r.n)} onChange={() => toggle(r.n)} aria-label={`Select row ${r.n}`} />
                        </td>
                        <td>{r.n}</td>
                        <td>{fmtTime(r.at)}</td>
                        <td>{r.tee ? 'Tee' : r.p ?? '—'}</td>
                        <td className={styles.num}>{r.velo > 0 ? fmt1(r.velo) : '—'}</td>
                        <td className={styles.num}>{r.velo > 0 ? fmt0(r.la) : '—'}</td>
                        <td className={styles.num}>{r.velo > 0 ? fmt0(r.dist) : '—'}</td>
                        <td>{r.res || (r.velo > 0 ? '' : 'No contact')}</td>
                        <td>
                          <select
                            className={`${theme.field} ${styles.athleteSelect}`}
                            value={pid ?? ''}
                            onChange={(e) => setPicks((p) => ({ ...p, [r.n]: e.target.value || null }))}
                            aria-label={`Athlete for row ${r.n}`}
                          >
                            <option value="">Nobody</option>
                            {rowChoices.map((x) => <option key={x} value={x}>{names[x]}</option>)}
                          </select>
                          {changed && <span className={styles.changed}>changed</span>}
                        </td>
                        <td>
                          {HOW_LABEL[r.how] || r.how}
                          {r.warn && <div className={styles.warnText}>{r.warn}</div>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {confirm === 'save' && review && (
        <ConfirmDialog
          title={`Save to ${totals.length} athlete${totals.length === 1 ? '' : 's'}?`}
          text={
            <>
              {totals.map(([pid, t]) => `${names[pid] || 'Athlete'} (${t.rows})`).join(', ')}.
              <br />
              Each athlete&apos;s rows go onto their most recent Hitting report as their own session.
              {unassigned > 0 && ` ${unassigned} row${unassigned === 1 ? '' : 's'} with no athlete won’t be saved.`}
            </>
          }
          confirm="Save"
          busy={working}
          onConfirm={() => void save()}
          onCancel={() => setConfirm(null)}
        />
      )}
      {confirm === 'discard' && (
        <ConfirmDialog
          title="Discard this capture?"
          text="The pitches noted in this capture are thrown away. Nothing has been saved to any athlete."
          confirm="Discard"
          danger
          busy={working}
          onConfirm={() => void discard()}
          onCancel={() => setConfirm(null)}
        />
      )}
    </div>
  );
}
