'use client';

/* ─────────────────────────────────────────────────────────────────────────
   Settings → Integrations → Email Inbox (Admin).

   Coaches email a TrackMan Session Report PDF -- or a TrackMan pitch video --
   to the inbox address; the app reads the athlete's name off it (a video:
   off the picture) and adds it to their Pitching report. This card shows the
   address, who may send to it, every email received and where it went --
   with the fixes for the ones that didn't:
     • Needs athlete  → pick the athlete (a PDF: remembered for that name;
                        a video: just that video)
     • Held           → allow the sender (remembered), then it's placed
     • Error          → process again
   "Try it with a PDF" runs the same steps on a file, no email needed.
   ───────────────────────────────────────────────────────────────────────── */
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import * as api from '@/lib/api';
import styles from './page.module.css';

const pill = (bg: string, fg: string): React.CSSProperties => ({
  display: 'inline-block', padding: '1px 8px', borderRadius: 999, fontSize: 11, fontWeight: 700,
  letterSpacing: '0.04em', background: bg, color: fg, whiteSpace: 'nowrap',
});
const STATUS: Record<string, { label: string; style: React.CSSProperties }> = {
  processed:  { label: 'ON REPORT',      style: pill('rgba(22,163,74,0.18)', '#16a34a') },
  unmatched:  { label: 'NEEDS ATHLETE',  style: pill('rgba(234,179,8,0.22)', '#b45309') },
  held:       { label: 'HELD',           style: pill('rgba(234,179,8,0.22)', '#b45309') },
  duplicate:  { label: 'ALREADY ADDED',  style: pill('rgba(127,127,127,0.2)', 'var(--text-muted)') },
  ignored:    { label: 'IGNORED',        style: pill('rgba(127,127,127,0.2)', 'var(--text-muted)') },
  error:      { label: 'ERROR',          style: pill('rgba(239,68,68,0.18)', '#dc2626') },
  received:   { label: 'WORKING…',       style: pill('rgba(59,130,246,0.18)', '#2563eb') },
  processing: { label: 'WORKING…',       style: pill('rgba(59,130,246,0.18)', '#2563eb') },
};

/** Still being read, or interrupted (a restart mid-way) and needing a nudge. */
const STUCK_MS = 10 * 60_000;
const isBusy = (e: api.InboxEmailRow) => e.status === 'received' || e.status === 'processing';
const isStuck = (e: api.InboxEmailRow) => isBusy(e) && Date.now() - new Date(e.receivedAt).getTime() > STUCK_MS;

function when(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
/** "Jun 13" from "2026-06-13" (a calendar date, no time zone shift). */
function day(date?: string | null): string {
  if (!date) return '';
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

/** One line saying where an email went, or why it didn't. */
function outcomeText(e: api.InboxEmailRow): string {
  const r = e.result || {};
  if (e.kind === 'video') {
    switch (e.status) {
      case 'processed':
        return `${r.athlete ?? 'Athlete'} · ${r.title ?? 'TrackMan video'} · ${r.createdReport ? 'new Pitching report' : `added to their Pitching report of ${day(r.date)}`}${r.matchedBy === 'picked' ? ' · athlete picked' : ''}`;
      case 'unmatched': return r.reason || "Couldn't read a name on the video — pick the athlete";
      case 'held': return `${r.reason || 'Sender not allowed'} — allow them to add this video`;
      case 'duplicate': return `${r.athlete ?? 'Athlete'} · this video was already added`;
      case 'ignored': return r.note || 'Nothing to read in this email';
      case 'error': return r.error || 'Could not read this video';
      default: return isStuck(e) ? 'Interrupted while reading — process it again' : 'Reading the video…';
    }
  }
  switch (e.status) {
    case 'processed':
      return `${r.athlete ?? 'Athlete'} · ${r.pitches ?? '?'} pitches${e.sessionDate ? ` from ${day(e.sessionDate)}` : ''} · ${r.createdReport ? 'new Pitching report' : `added to their Pitching report of ${day(r.date)}`}${r.matchedBy === 'link' ? ' · saved link' : ''}`;
    case 'unmatched': return r.reason || `No athlete named "${e.athleteName ?? '?'}"`;
    case 'held': return `${r.reason || 'Sender not allowed'} — allow them to add this report`;
    case 'duplicate': return `${r.athlete ?? 'Athlete'} · this report was already added`;
    case 'ignored': return r.note || 'Nothing to read in this email';
    case 'error': return r.error || 'Could not read this report';
    default: return isStuck(e) ? 'Interrupted while reading — process it again' : 'Reading the report…';
  }
}

export function InboxCard() {
  const [data, setData] = useState<api.InboxOverview | null>(null);
  const [error, setError] = useState('');
  const [athletes, setAthletes] = useState<api.Player[]>([]);
  const [pick, setPick] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copied, setCopied] = useState('');
  const [testing, setTesting] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    api.getInbox().then(setData).catch((e) => setError(e?.message || 'Could not load the inbox'));
  }, []);
  useEffect(() => { load(); }, [load]);

  // Rows still being read in the background: check again shortly.
  const working = !!data?.emails.some((e) => isBusy(e) && !isStuck(e));
  useEffect(() => {
    if (!working) return;
    const t = setTimeout(load, 4000);
    return () => clearTimeout(t);
  }, [working, data, load]);

  const needsAthletes = !!data?.emails.some((e) => e.status === 'unmatched' && (e.athleteName || e.kind === 'video'));
  useEffect(() => {
    if (!needsAthletes || athletes.length) return;
    api.getPlayers()
      .then((ps) => setAthletes([...ps].sort((a, b) => `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`))))
      .catch(() => { /* picker stays empty */ });
  }, [needsAthletes, athletes.length]);

  const run = async (id: string, fn: () => Promise<unknown>, fail: string) => {
    setBusyId(id);
    setError('');
    try { await fn(); load(); } catch (e: any) { setError(e?.message || fail); } finally { setBusyId(null); }
  };

  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(text); setTimeout(() => setCopied(''), 1500); } catch { /* ignore */ }
  };

  const tryFile = async (file: File | undefined) => {
    if (!file) return;
    if (!window.confirm(
      `Read "${file.name}" exactly like an emailed report?

It will be ADDED to the most recent Pitching report of the athlete named on the PDF (or wait under "Needs athlete").`,
    )) {
      if (fileRef.current) fileRef.current.value = '';
      return;
    }
    setTesting(true);
    setError('');
    try { await api.testInboxUpload(file); load(); } catch (e: any) { setError(e?.message || 'Could not read that file'); } finally {
      setTesting(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  return (
    <div className={styles.card}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <h3 className={styles.cardTitle} style={{ margin: 0 }}>Email Inbox — TrackMan Reports + Videos</h3>
        <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input ref={fileRef} type="file" accept="application/pdf,.pdf" hidden onChange={(e) => tryFile(e.target.files?.[0])} />
          <button type="button" className={styles.btnSecondary} disabled={testing} onClick={() => fileRef.current?.click()}>
            {testing ? 'Reading…' : 'Try it with a PDF'}
          </button>
          <button type="button" className={styles.btnSecondary} onClick={load}>Refresh</button>
        </span>
      </div>
      <p className={styles.cardDesc}>
        Email a TrackMan Session Report PDF &mdash; or a TrackMan pitch video, one per email &mdash; to the address
        below. The app reads the athlete&rsquo;s name off it and adds it to that athlete&rsquo;s most recent Pitching
        report, beside anything already there &mdash; nothing is replaced. A new &ldquo;TrackMan Session&rdquo; report is
        made only if they don&rsquo;t have one. Lots of videos at once? Use Videos &rarr; TrackMan on the iPad instead.
      </p>

      {data && (
        <div style={{ display: 'grid', gap: 8, fontSize: 13, marginBottom: 12 }}>
          {data.addresses.length > 0 ? (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <strong>Send reports to:</strong>
              {data.addresses.map((a) => (
                <span key={a} style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                  <code style={{ wordBreak: 'break-all' }}>{a}</code>
                  <button type="button" className={styles.btnSecondary} style={{ padding: '2px 8px' }} onClick={() => copy(a)}>
                    {copied === a ? 'Copied ✓' : 'Copy'}
                  </button>
                </span>
              ))}
            </div>
          ) : (
            <div style={{ color: '#b45309' }}>No inbox address set yet (INBOX_ADDRESS on the server).</div>
          )}
          {!data.configured && (
            <div style={{ color: '#b45309' }}>
              Not receiving yet: {!data.webhookReady && 'the Resend webhook secret (RESEND_INBOUND_SECRET)'}
              {!data.webhookReady && !data.apiKeyReady && ' and '}
              {!data.apiKeyReady && 'the Resend API key (RESEND_API_KEY)'} {' '}need setting on the server.
              &ldquo;Try it with a PDF&rdquo; works now.
            </div>
          )}
          <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>
            <strong style={{ color: 'var(--text)' }}>Who can send:</strong> every coach&rsquo;s login email
            ({data.coachSenders.length}){data.extraSenders.length ? ', plus the addresses below' : ''}. Anyone else is held
            until an Admin allows them.
          </div>
          {data.extraSenders.length > 0 && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {data.extraSenders.map((s) => (
                <span key={s} style={{ display: 'inline-flex', gap: 6, alignItems: 'center', border: '1px solid var(--border)', borderRadius: 999, padding: '2px 4px 2px 10px', fontSize: 12 }}>
                  {s}
                  <button type="button" aria-label={`Stop allowing ${s}`} className={styles.btnSecondary} style={{ padding: '0 8px' }}
                    disabled={busyId === s}
                    onClick={() => { if (window.confirm(`Stop allowing ${s}? Their new emails will be held.`)) void run(s, () => api.removeInboxSender(s), 'Could not remove that sender'); }}>
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {error && <div style={{ color: '#e5484d', fontSize: 13, marginBottom: 10 }}>{error}</div>}

      {data === null ? <div className={styles.cardDesc}>Loading…</div>
        : data.emails.length === 0 ? <div className={styles.cardDesc}>No reports received yet.</div>
          : (
            <div style={{ display: 'grid', gap: 6 }}>
              {data.emails.map((e) => (
                <div key={e.id} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: '8px 12px', display: 'grid', gap: 6 }}>
                  <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 700, minWidth: 0, wordBreak: 'break-word' }}>
                      {e.athleteName || e.filename || e.subject || 'Email'}
                    </span>
                    {e.kind === 'video' && <span style={pill('rgba(240,128,48,0.18)', '#c2410c')}>VIDEO</span>}
                    {STATUS[e.status] && <span style={STATUS[e.status].style}>{STATUS[e.status].label}</span>}
                    <span style={{ fontSize: 12, color: 'var(--text-muted)', minWidth: 0, wordBreak: 'break-word' }}>
                      {when(e.receivedAt)} · from {e.fromName ? `${e.fromName} ` : ''}&lt;{e.fromAddress}&gt;{e.filename ? ` · ${e.filename}` : ''}
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12.5 }}>
                    <span style={{ color: e.status === 'error' ? '#dc2626' : 'var(--text)', flex: '1 1 240px', minWidth: 0 }}>
                      {outcomeText(e)}
                      {e.status === 'processed' && e.result?.warning && (
                        <span style={{ display: 'block', color: '#b45309', marginTop: 2 }}>⚠ {e.result.warning}</span>
                      )}
                    </span>
                    {(e.status === 'processed' || e.status === 'duplicate') && e.playerId && (
                      <Link href={`/athletes/${e.playerId}?tab=pitching`} className={styles.btnSecondary}>Open report</Link>
                    )}
                    {e.status === 'unmatched' && (e.athleteName || e.kind === 'video') && (() => {
                      /* A video the name was nearly read off: that athlete is picked already. */
                      const chosen = pick[e.id] ?? (e.kind === 'video' ? e.result?.suggestedPlayerId ?? '' : '');
                      return (
                        <>
                          <select aria-label={`Athlete for "${e.athleteName || e.filename || 'this email'}"`} className={styles.input} style={{ maxWidth: 220 }}
                            value={chosen} onChange={(ev) => setPick((m) => ({ ...m, [e.id]: ev.target.value }))}>
                            <option value="">Pick athlete…</option>
                            {athletes.map((a) => <option key={a.id} value={a.id}>{a.lastName}, {a.firstName}</option>)}
                          </select>
                          <button type="button" className={styles.btn} disabled={busyId === e.id || !chosen}
                            onClick={() => run(e.id, () => api.linkInboxEmail(e.id, chosen), 'Could not link that athlete')}>
                            {busyId === e.id ? 'Adding…' : e.kind === 'video' ? 'Add to athlete' : 'Link'}
                          </button>
                        </>
                      );
                    })()}
                    {e.status === 'held' && (
                      <button type="button" className={styles.btn} disabled={busyId === e.id}
                        onClick={() => { if (window.confirm(`Allow ${e.fromAddress} to send reports from now on?`)) void run(e.id, () => api.allowInboxSender(e.id), 'Could not allow that sender'); }}>
                        {busyId === e.id ? 'Working…' : 'Allow sender'}
                      </button>
                    )}
                    {(e.status === 'error' || (e.status === 'unmatched' && !e.athleteName && e.kind !== 'video') || isStuck(e)) && (
                      <button type="button" className={styles.btnSecondary} disabled={busyId === e.id}
                        onClick={() => run(e.id, () => api.processInboxEmail(e.id), 'Could not process that email')}>
                        {busyId === e.id ? 'Working…' : 'Process again'}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
    </div>
  );
}
