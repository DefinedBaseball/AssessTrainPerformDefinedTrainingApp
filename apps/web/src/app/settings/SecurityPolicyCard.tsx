'use client';

/* Settings -> Integrations -> Security Policy (Admin).

   The site's Content-Security-Policy makes browsers refuse anything it
   doesn't list -- so a script slipped into a page can't send a login
   anywhere. If something real gets blocked (a new video host, a new
   service), it shows here with how often, so it can be added. The list
   restarts whenever the API restarts (each deploy). */
import { useEffect, useState } from 'react';
import * as api from '@/lib/api';
import styles from './page.module.css';

function when(iso: string) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function SecurityPolicyCard() {
  const [rows, setRows] = useState<api.CspReport[] | null>(null);
  const [error, setError] = useState('');

  const load = () => {
    setError('');
    api.getCspReports().then(setRows).catch((e) => setError(e?.message || 'Could not load'));
  };
  useEffect(load, []);

  return (
    <div className={styles.card}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <h3 className={styles.cardTitle} style={{ margin: 0 }}>Security Policy</h3>
        <button type="button" className={styles.btnSecondary} onClick={load}>Refresh</button>
      </div>
      <p className={styles.cardDesc}>
        Browsers only let this site load from and send to the services it uses (Bunny video, Sentry, fonts), so a
        script slipped into a page can&apos;t send a login anywhere else. Anything a browser refused since the last
        deploy is listed here; an empty list means nothing real is being blocked.
      </p>
      {error && <div className={`${styles.feedback} ${styles.feedbackErr}`}>{error}</div>}
      {rows && rows.length === 0 && <div className={styles.empty}>Nothing blocked since the last deploy.</div>}
      {rows && rows.length > 0 && (
        <div style={{ display: 'grid', gap: 6 }}>
          {rows.slice(0, 50).map((r) => (
            <div key={`${r.directive} ${r.blocked}`} className={styles.row}>
              <div className={styles.rowLabel} style={{ minWidth: 0 }}>
                <span className={styles.rowTitle} style={{ wordBreak: 'break-all' }}>{r.blocked}</span>
                <span className={styles.rowSub} style={{ wordBreak: 'break-all' }}>
                  {r.directive} · {r.page || 'unknown page'} · {r.count}× · last {when(r.lastAt)}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
