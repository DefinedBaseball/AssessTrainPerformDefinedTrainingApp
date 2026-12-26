'use client';

/* "Cage tablet": connect a tablet to /cage with a 6-digit code, see which
   are on, and disconnect one. A tablet stays connected from then on and
   follows whichever capture is running. */

import { useCallback, useEffect, useState } from 'react';
import * as api from '@/lib/api';
import type { CageTablet } from '@/lib/api';
import { fmtWhen } from './ui';
import styles from './hittrax.module.css';

export function CageTablets({ onClose }: { onClose: () => void }) {
  const [tablets, setTablets] = useState<CageTablet[] | null>(null);
  const [adding, setAdding] = useState<{ id: string; code: string; expiresAt: number } | null>(null);
  const [connected, setConnected] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      const list = await api.listCageTablets();
      setTablets(list);
      return list;
    } catch (e) {
      setError((e as Error).message || 'Couldn’t load the tablets.');
      return null;
    }
  }, []);

  /* Refresh while open, so a tablet shows up the moment it connects. */
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      const list = await load();
      if (stop) return;
      setNow(Date.now());
      const mine = adding && list?.find((t) => t.id === adding.id);
      if (mine) { setConnected(mine.name); setAdding(null); }
    };
    void tick();
    const t = setInterval(() => { void tick(); }, 2000);
    return () => { stop = true; clearInterval(t); };
  }, [load, adding]);

  const add = async () => {
    setBusy(true);
    setError(null);
    setConnected(null);
    try {
      const r = await api.addCageTablet();
      setAdding({ id: r.id, code: r.code, expiresAt: new Date(r.expiresAt).getTime() });
    } catch (e) { setError((e as Error).message || 'Couldn’t get a code.'); }
    finally { setBusy(false); }
  };

  const remove = async (id: string) => {
    setBusy(true);
    setError(null);
    try { await api.removeCageTablet(id); }
    catch (e) { setError((e as Error).message || 'Couldn’t disconnect it.'); }
    finally { setRemoving(null); setBusy(false); void load(); }
  };

  const address = typeof window === 'undefined' ? '' : `${window.location.host}/cage`;
  const expired = !!adding && now >= adding.expiresAt;

  return (
    <div className={styles.overlay} onClick={onClose}>
      <div className={styles.dialog} role="dialog" aria-modal="true" aria-label="Cage tablet" onClick={(e) => e.stopPropagation()}>
        <h2 className={styles.dialogTitle}>Cage tablet</h2>
        <div className={styles.dialogText}>
          Athletes tap their name on a tablet in the cage to say who&apos;s hitting. Connect it once and it follows every
          capture. It only shows names; there&apos;s no coach login on it.
        </div>

        {adding && !expired && (
          <div className={styles.codeBox}>
            <div>On the tablet, open <strong>{address}</strong> and type:</div>
            <div className={styles.code}>{adding.code.slice(0, 3)} {adding.code.slice(3)}</div>
            <div className={`${styles.small} ${styles.muted}`}>Works once, for the next {Math.max(1, Math.ceil((adding.expiresAt - now) / 60_000))} min.</div>
          </div>
        )}
        {expired && <div className={styles.problem} style={{ marginTop: 0, marginBottom: 12 }}>That code ran out. Get a new one.</div>}
        {connected && <div className={styles.okBox} style={{ marginTop: 0, marginBottom: 12 }}>{connected} is connected.</div>}
        {error && <div className={styles.errorBox} style={{ marginTop: 0, marginBottom: 12 }}>{error}</div>}

        {tablets && tablets.length > 0 && (
          <div className={styles.tabletList}>
            {tablets.map((t) => (
              <div key={t.id} className={styles.tabletRow}>
                <span className={`${styles.light} ${t.on ? styles.lightOn : ''}`} aria-hidden="true" />
                <div className={styles.tabletName}>
                  <strong>{t.name}</strong>
                  <span className={`${styles.small} ${styles.muted}`}>{t.on ? 'On' : t.lastSeenAt ? `Last on ${fmtWhen(t.lastSeenAt)}` : 'Off'}</span>
                </div>
                {removing === t.id ? (
                  <>
                    <button type="button" className="btn btn-outline btn-sm" onClick={() => setRemoving(null)} disabled={busy}>Keep</button>
                    <button type="button" className="btn btn-danger btn-sm" onClick={() => void remove(t.id)} disabled={busy}>Disconnect</button>
                  </>
                ) : (
                  <button type="button" className="btn btn-outline btn-sm" onClick={() => setRemoving(t.id)} disabled={busy}>Disconnect</button>
                )}
              </div>
            ))}
          </div>
        )}
        {tablets && tablets.length === 0 && !adding && <div className={styles.muted} style={{ marginBottom: 14, fontSize: 14 }}>No tablet connected yet.</div>}

        <div className={styles.dialogActions}>
          <button type="button" className="btn btn-outline" onClick={onClose}>Close</button>
          {(!adding || expired) && (
            <button type="button" className="btn btn-primary" onClick={() => void add()} disabled={busy}>
              {expired ? 'New code' : 'Add a tablet'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
