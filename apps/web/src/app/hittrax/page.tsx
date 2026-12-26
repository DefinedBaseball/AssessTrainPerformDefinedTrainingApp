'use client';

/* ─────────────────────────────────────────────────────────────────────
   /hittrax — HitTrax screen capture (Videos → HitTrax). Admin + Coach.

   Runs in Chrome on the HitTrax PC: the coach shares the HitTrax window,
   picks who's hitting, and every pitch HitTrax counts is noted against
   that athlete. At the end the session CSV is added, the coach checks the
   match, and Save puts each athlete's rows on their most recent Hitting
   report as their own session. Nothing reaches an athlete before Save.

   /hittrax          captures, newest first (Show older for more) + Start
   /hittrax?id=…     one capture: live reading, CSV + review, or saved
   (the id is read off window.location, so no Suspense boundary needed)
   ───────────────────────────────────────────────────────────────────── */

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useAuth } from '@/lib/auth-context';
import * as api from '@/lib/api';
import type { HitTraxCapture, HitTraxCaptureSummary } from '@/lib/api';
import eduStyles from '../education/page.module.css';
import dashStyles from '../page.module.css';
import theme from '../dashTheme.module.css';
import { EduHeader } from '../education/EduHeader';
import { CageTablets } from './CageTablets';
import { CaptureView } from './CaptureView';
import { ReviewView } from './ReviewView';
import { IconHitTrax, fmtWhen } from './ui';
import styles from './hittrax.module.css';

function readId(): string | null {
  if (typeof window === 'undefined') return null;
  return new URLSearchParams(window.location.search).get('id');
}

const STATUS_LABEL: Record<string, string> = { LIVE: 'Reading', WAITING_CSV: 'Needs CSV', SAVING: 'Saving', SAVED: 'Saved' };

/** Saved, but nobody's swing numbers went on their stats (yet). */
const videoOnly = (c: HitTraxCaptureSummary) => c.status === 'SAVED' && !!c.saved?.length && !c.saved.some((s) => s.uploadId);

export default function HitTraxPage() {
  const { user, isCoach, isViewer, isLoading } = useAuth();
  const router = useRouter();
  const [id, setId] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (isLoading) return;
    if (!user) { router.replace('/login'); return; }
    if (!isCoach || isViewer) router.replace('/videos');
  }, [user, isCoach, isViewer, isLoading, router]);

  /* Follow ?id= (also on back / forward). */
  useEffect(() => {
    const sync = () => { setId(readId()); setReady(true); };
    sync();
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);

  const open = useCallback((next: string | null) => {
    const url = next ? `/hittrax?id=${encodeURIComponent(next)}` : '/hittrax';
    window.history.pushState({}, '', url);
    setId(next);
  }, []);

  if (isLoading || !user || !isCoach || isViewer || !ready) return null;

  return (
    <div className={`${eduStyles.page} ${dashStyles.coachDash}`}>
      <EduHeader
        tone="light"
        chipInline
        icon={<IconHitTrax />}
        eyebrow="Screen Capture"
        title="HitTrax"
        accent="Capture"
        actions={
          id ? (
            <button type="button" className={`btn btn-outline ${theme.field}`} onClick={() => open(null)} style={{ whiteSpace: 'nowrap' }}>
              ← All captures
            </button>
          ) : (
            <Link href="/videos" className={`btn btn-outline ${theme.field}`} style={{ whiteSpace: 'nowrap' }}>
              ← Videos
            </Link>
          )
        }
      />
      {id ? <CaptureScreen key={id} id={id} onClose={() => open(null)} /> : <CaptureList onOpen={open} />}
    </div>
  );
}

/* ── One capture: loads it, then shows the screen for its status ── */

function CaptureScreen({ id, onClose }: { id: string; onClose: () => void }) {
  const [cap, setCap] = useState<HitTraxCapture | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try { setCap(await api.getHitTraxCapture(id)); }
    catch (e) { setError((e as Error).message || 'Couldn’t load this capture.'); }
  }, [id]);
  useEffect(() => { void load(); }, [load]);

  if (error) {
    return (
      <div className={`${theme.bubble} ${styles.pad}`}>
        <div className={styles.errorBox} style={{ marginTop: 0 }}>{error}</div>
        <div className={styles.row} style={{ marginTop: 12 }}>
          <button type="button" className="btn btn-primary" onClick={load}>Retry</button>
          <button type="button" className="btn btn-outline" onClick={onClose}>All captures</button>
        </div>
      </div>
    );
  }
  if (!cap) return <p className={theme.inner} style={{ color: 'var(--text-muted)', textAlign: 'center', padding: 48, margin: 0 }}>Loading capture…</p>;

  if (cap.status === 'LIVE') return <CaptureView capture={cap} onChange={setCap} />;
  return <ReviewView capture={cap} onChange={setCap} onClose={onClose} />;
}

/* ── Recent captures + Start ── */

function CaptureList({ onOpen }: { onOpen: (id: string) => void }) {
  const [caps, setCaps] = useState<HitTraxCaptureSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /* More (older) captures to load: the last page came back full. */
  const [more, setMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [starting, setStarting] = useState(false);
  const [chrome, setChrome] = useState(true);
  const [showTablets, setShowTablets] = useState(false);

  useEffect(() => {
    const nav = navigator as Navigator & { userAgentData?: { brands?: { brand: string }[] } };
    const brands = nav.userAgentData?.brands?.map((b) => b.brand) ?? [];
    setChrome(brands.some((b) => /Chrom/i.test(b)) || /Chrome\//.test(navigator.userAgent));
  }, []);

  const load = useCallback(async () => {
    setError(null);
    try {
      const page = await api.listHitTraxCaptures();
      setCaps(page);
      setMore(page.length >= api.HITTRAX_LIST_PAGE);
    } catch (e) { setError((e as Error).message || 'Couldn’t load captures.'); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const loadOlder = async () => {
    const last = caps?.[caps.length - 1];
    if (!last) return;
    setLoadingMore(true);
    setError(null);
    try {
      const page = await api.listHitTraxCaptures(last.id);
      setCaps((c) => {
        const have = new Set((c ?? []).map((x) => x.id));
        return [...(c ?? []), ...page.filter((x) => !have.has(x.id))];
      });
      setMore(page.length >= api.HITTRAX_LIST_PAGE);
    } catch (e) {
      setError((e as Error).message || 'Couldn’t load older captures.');
    } finally {
      setLoadingMore(false);
    }
  };

  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      let timeZone: string | null = null;
      try { timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch { /* old browser */ }
      const cap = await api.startHitTraxCapture({
        tzOffsetMin: new Date().getTimezoneOffset(),
        timeZone,
        clientNow: Date.now(),
      });
      onOpen(cap.id);
    } catch (e) {
      setError((e as Error).message || 'Couldn’t start a capture.');
    } finally {
      setStarting(false);
    }
  };

  const open = caps?.filter((c) => c.status === 'LIVE' || c.status === 'WAITING_CSV' || c.status === 'SAVING') ?? [];

  return (
    <div className={theme.stack}>
      <div className={`${theme.bubble} ${styles.pad}`}>
        <div className={styles.startBox}>
          <div className={styles.startText}>
            <strong>On the HitTrax PC, in Chrome.</strong> Start a capture, share the HitTrax window, then pick who&apos;s
            hitting — every pitch HitTrax counts goes to that athlete. When the session&apos;s done, press Finish and add
            the session CSV from HitTrax. Nothing reaches an athlete until you check the match and press Save.
          </div>
          <button type="button" className="btn btn-outline btn-lg" onClick={() => setShowTablets(true)}>Cage tablet</button>
          <button type="button" className="btn btn-primary btn-lg" onClick={start} disabled={starting}>
            {starting ? 'Starting…' : 'Start capture'}
          </button>
        </div>
        {!chrome && (
          <div className={styles.problem}>This needs Google Chrome (it reads the shared HitTrax window). Open this page in Chrome on the HitTrax PC.</div>
        )}
        {open.length > 0 && (
          <div className={styles.problem}>
            {open.length === 1 ? 'A capture is still open' : `${open.length} captures are still open`} — continue {open.length === 1 ? 'it' : 'them'} below
            rather than starting a new one, unless it&apos;s a different session.
          </div>
        )}
        {error && <div className={styles.errorBox}>{error}</div>}
      </div>
      {showTablets && <CageTablets onClose={() => setShowTablets(false)} />}

      <div className={`${theme.inner}`}>
        {caps == null ? (
          <p className={styles.muted} style={{ textAlign: 'center', padding: 36, margin: 0 }}>Loading captures…</p>
        ) : caps.length === 0 ? (
          <p className={styles.muted} style={{ textAlign: 'center', padding: 36, margin: 0 }}>No captures yet.</p>
        ) : (
          <div className={styles.capList}>
            {caps.map((c) => (
              <button key={c.id} type="button" className={styles.capRow} onClick={() => onOpen(c.id)}>
                <span className={styles.capWhen}>{fmtWhen(c.startedAt)}</span>
                <span className={styles.muted}>{c.createdBy || '—'}</span>
                <span>{c.pitches} pitch{c.pitches === 1 ? '' : 'es'}</span>
                <span>{c.athletes} athlete{c.athletes === 1 ? '' : 's'}</span>
                <span
                  className={`${styles.badge} ${
                    c.status === 'LIVE' ? styles.badgeLive : c.status === 'SAVED' ? styles.badgeSaved : styles.badgeWait
                  }`}
                  title={videoOnly(c) ? 'Saved without data: no swing numbers on anyone’s stats' : undefined}
                >
                  {videoOnly(c) ? 'Saved · video only' : STATUS_LABEL[c.status] || c.status}
                </span>
              </button>
            ))}
          </div>
        )}
        {more && (
          <div style={{ textAlign: 'center', padding: '12px 0 4px' }}>
            <button type="button" className="btn btn-outline btn-sm" onClick={loadOlder} disabled={loadingMore}>
              {loadingMore ? 'Loading…' : 'Show older sessions'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
