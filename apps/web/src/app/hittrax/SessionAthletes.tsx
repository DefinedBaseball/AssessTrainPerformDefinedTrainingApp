'use client';

/* "Session athletes": tick who's hitting in this session, before anyone's
   up. They become the buttons here and on the cage tablet. */

import { useMemo, useState } from 'react';
import type { Player } from '@/lib/api';
import { playerName } from './AthletePicker';
import styles from './hittrax.module.css';

export function SessionAthletes({
  players, sessionIds, currentId, onSave, onClose,
}: {
  players: Player[];
  sessionIds: string[];
  /** Hitting now: stays in the session. */
  currentId: string | null;
  onSave: (add: string[], remove: string[]) => Promise<void>;
  onClose: () => void;
}) {
  const [ticked, setTicked] = useState<Set<string>>(() => new Set(sessionIds));
  const [before] = useState<string[]>(sessionIds);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const roster = useMemo(() => [...players].sort((a, b) => playerName(a).localeCompare(playerName(b))), [players]);
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? roster.filter((p) => playerName(p).toLowerCase().includes(s)) : roster;
  }, [roster, q]);

  const toggle = (id: string) => {
    if (id === currentId) return;
    setTicked((t) => {
      const n = new Set(t);
      if (n.has(id)) n.delete(id); else n.add(id);
      return n;
    });
  };

  const save = async () => {
    /* Only what was changed here: someone added on the tablet meanwhile stays. */
    const add = [...ticked].filter((x) => !before.includes(x));
    const remove = before.filter((x) => !ticked.has(x));
    if (!add.length && !remove.length) { onClose(); return; }
    setBusy(true);
    setError(null);
    try { await onSave(add, remove); }
    catch (e) { setError((e as Error).message || 'Couldn’t save the session’s athletes.'); setBusy(false); }
  };

  return (
    <div className={styles.overlay} onClick={busy ? undefined : onClose}>
      <div className={`${styles.dialog} ${styles.sessionDialog}`} role="dialog" aria-modal="true" aria-label="Session athletes" onClick={(e) => e.stopPropagation()}>
        <h2 className={styles.dialogTitle}>Session athletes</h2>
        <div className={styles.dialogText}>Tick everyone hitting this session. They&apos;re the name buttons here and on the cage tablet.</div>
        <input
          className={styles.search} type="text" value={q} onChange={(e) => setQ(e.target.value)}
          placeholder="Search athletes…" aria-label="Search athletes" autoComplete="off" autoFocus
        />
        <div className={styles.sessionList}>
          {shown.map((p) => (
            <label key={p.id} className={`${styles.sessionRow} ${ticked.has(p.id) ? styles.sessionRowOn : ''}`}>
              <input type="checkbox" checked={ticked.has(p.id)} disabled={p.id === currentId} onChange={() => toggle(p.id)} />
              <span>{playerName(p)}</span>
              {p.id === currentId && <span className={styles.sessionTag}>Hitting now</span>}
            </label>
          ))}
          {shown.length === 0 && <div className={styles.comboEmpty}>{players.length ? `No athlete matches “${q.trim()}”.` : 'Loading athletes…'}</div>}
        </div>
        {error && <div className={styles.errorBox} style={{ marginTop: 0, marginBottom: 12 }}>{error}</div>}
        <div className={styles.dialogActions}>
          <span className={styles.sessionCount}>{ticked.size} in this session</span>
          <button type="button" className="btn btn-outline" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </div>
  );
}
