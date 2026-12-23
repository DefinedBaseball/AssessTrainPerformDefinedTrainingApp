'use client';

/* Data -> Player Data -> Charts: a card per session, newest first (sessions
   are never combined), four at a time, with a dropdown to go straight to one.
   PitchCharts and HittingCharts fill the cards. */

import { useState, type ReactNode } from 'react';
import type * as api from '@/lib/api';
import { tzDayKey } from '@/lib/academy';
import { entryDay } from '../athletes/[id]/ManualEntryForm';
import styles from './page.module.css';

/** Sessions drawn at first, and per "Show more". */
const PAGE = 4;
const DEVICE: Record<api.PlayerDataSession['source'], string> = { HITTRAX: 'HitTrax', FULL_SWING: 'Full Swing', TRACKMAN: 'TrackMan' };

/** A session's day, as the trend charts date it: a file whose dates have no
 *  time reads as midnight UTC, and is that plain day. */
const dateOf = (s: api.PlayerDataSession) => entryDay(/T00:00:00(\.000)?Z$/.test(s.from) ? s.from.slice(0, 10) : tzDayKey(new Date(s.from)));
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export function SessionCharts({ sessions, repeated, unit, children }: {
  sessions: api.PlayerDataSession[];
  /** Copies of these sessions the server left out. */
  repeated: number;
  /** What a session is made of: "pitch", "batted ball". */
  unit: [one: string, many: string];
  children: (s: api.PlayerDataSession) => ReactNode;
}) {
  const [only, setOnly] = useState('');
  const [limit, setLimit] = useState(PAGE);

  const drawn = sessions.filter((s) => s.charts.length > 0);
  const numbersOnly = sessions.length - drawn.length;
  const notes = [
    repeated > 0 && `${plural(repeated, 'repeated session')} left out, so each one shows once.`,
    numbersOnly > 0 && `${plural(numbersOnly, 'session')} ${numbersOnly === 1 ? 'has' : 'have'} numbers but nothing to chart.`,
  ].filter(Boolean);
  const picked = drawn.filter((s) => s.id === only);
  const list = picked.length ? picked : drawn.slice(0, limit);
  const left = picked.length ? 0 : drawn.length - list.length;
  const size = (s: api.PlayerDataSession) => `${s.count} ${s.count === 1 ? unit[0] : unit[1]}`;

  return (
    <>
      {(drawn.length !== 1 || notes.length > 0) && (
        <div className={styles.card} style={{ padding: 16 }}>
          {drawn.length > 1 && (
            <div className={styles.pdPicker}>
              <label className={styles.pdLabel} htmlFor="pd-chart-session">Session</label>
              <select id="pd-chart-session" className={styles.select} value={picked.length ? only : ''} onChange={(e) => setOnly(e.target.value)}>
                <option value="">Every session, one by one ({drawn.length})</option>
                {drawn.map((s) => <option key={s.id} value={s.id}>{[dateOf(s), DEVICE[s.source], size(s)].join(' · ')}</option>)}
              </select>
            </div>
          )}
          {drawn.length === 0 && <p className={styles.cardDesc}>No sessions to chart yet.</p>}
          {notes.length > 0 && <p className={styles.cardDesc} style={{ marginTop: drawn.length === 1 ? 0 : 8 }}>{notes.join(' ')}</p>}
        </div>
      )}
      {list.map((s) => (
        <section key={s.id} className={styles.card} style={{ padding: 16 }} aria-label={`Session ${dateOf(s)}`}>
          <div className={styles.cardHeader} style={{ marginBottom: 10 }}>
            <div>
              <h3 className={styles.cardTitle}>{dateOf(s)}<span className={styles.pdMuted}> ({size(s)})</span></h3>
              <p className={styles.cardDesc}>{[DEVICE[s.source], s.report, s.file].filter(Boolean).join(' · ')}</p>
            </div>
          </div>
          {children(s)}
        </section>
      ))}
      {left > 0 && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <button type="button" className={styles.btnSecondary} onClick={() => setLimit((n) => n + PAGE)}>
            Show {plural(Math.min(PAGE, left), 'more session')}
          </button>
          <span className={styles.pdMuted}>Showing {list.length} of {drawn.length}</span>
        </div>
      )}
    </>
  );
}
