'use client';

/* ─────────────────────────────────────────────────────────────────────
   /cage — the tablet in the cage. Athletes tap their name to say who's
   hitting and the HitTrax capture on the HitTrax PC switches to them.

   No login: a coach connects the tablet once with a 6-digit code (HitTrax
   page → Cage tablet). After that it follows whichever capture is running,
   showing a search box and a button for each of the session's athletes.
   ───────────────────────────────────────────────────────────────────── */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useAcademy } from '@/lib/academy';
import {
  cageKey, cagePick, cageSearch, cageState, pairTablet, setCageKey, CageError, type CageAthlete, type CageSession,
} from '@/lib/cage';
import styles from './cage.module.css';

const POLL_MS = 1500;
/** No session on: the tablet may sit like this all day, so ask less often. */
const WAITING_POLL_MS = 5000;
/** Keep resending a tap this long while the connection is down. */
const TAP_GIVE_UP_MS = 20_000;
const TAP_RETRY_MS = 1000;
/** Someone typed a name and walked off: back to the buttons. */
const SEARCH_IDLE_MS = 20_000;

type Tap = { session: string; who: CageAthlete | null; at: number };

export default function CagePage() {
  /** undefined = not looked yet (first paint). */
  const [key, setKey] = useState<string | null | undefined>(undefined);
  const [dropped, setDropped] = useState(false);

  useEffect(() => { setKey(cageKey()); }, []);
  useStayAwake();
  useVisibleHeight();

  if (key === undefined) return <div className={styles.page} />;
  if (!key) {
    return <Connect dropped={dropped} onConnected={(k) => { setCageKey(k); setDropped(false); setKey(k); }} />;
  }
  return <CageScreen onDropped={() => { setCageKey(null); setDropped(true); setKey(null); }} />;
}

/** Keeps the screen on (where the browser allows it). */
function useStayAwake() {
  useEffect(() => {
    type Lock = { release(): Promise<void> };
    const wake = (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<Lock> } }).wakeLock;
    if (!wake) return;
    let lock: Lock | null = null;
    let gone = false;
    const hold = () => {
      if (document.visibilityState !== 'visible') return;
      wake.request('screen').then((l) => { if (gone) void l.release(); else lock = l; }).catch(() => { /* low battery, or not allowed */ });
    };
    hold();
    document.addEventListener('visibilitychange', hold);
    return () => { gone = true; document.removeEventListener('visibilitychange', hold); void lock?.release().catch(() => undefined); };
  }, []);
}

/** --seen = the height not covered by the on-screen keyboard, so the search
 *  results end above it and every one can be scrolled to. */
function useVisibleHeight() {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    const set = () => root.style.setProperty('--seen', `${Math.round(vv.height)}px`);
    set();
    vv.addEventListener('resize', set);
    return () => { vv.removeEventListener('resize', set); root.style.removeProperty('--seen'); };
  }, []);
}

/* ── Connecting the tablet ── */

function Connect({ dropped, onConnected }: { dropped: boolean; onConnected: (key: string) => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (digits: string) => {
    setBusy(true);
    setError(null);
    try {
      onConnected((await pairTablet(digits)).key);
    } catch (e) {
      const err = e as CageError;
      setError(err.status === 429 ? 'Too many tries. Wait a minute, then try again.'
        : err.status === 0 ? 'No connection. Check the tablet’s Wi-Fi.' : err.message);
      setCode('');
      setBusy(false);
    }
  };
  const type = (raw: string) => {
    const digits = raw.replace(/\D/g, '').slice(0, 6);
    setCode(digits);
    if (digits.length === 6 && !busy) void send(digits);
  };

  return (
    <div className={`${styles.page} ${styles.center}`}>
      <h1 className={styles.bigTitle}>Connect this tablet</h1>
      <p className={styles.lead}>
        {dropped ? 'This tablet was disconnected. ' : ''}
        On the HitTrax computer, open HitTrax Capture, press <strong>Cage tablet</strong>, then <strong>Add a tablet</strong>. Type the code it shows.
      </p>
      <input
        className={styles.codeInput} value={code} onChange={(e) => type(e.target.value)} readOnly={busy}
        inputMode="numeric" pattern="[0-9]*" autoComplete="off" placeholder="000000" aria-label="6-digit code"
      />
      <p className={styles.connectNote} role="status">{busy ? 'Connecting…' : error}</p>
    </div>
  );
}

/* ── The connected screen ── */

function CageScreen({ onDropped }: { onDropped: () => void }) {
  const { academy } = useAcademy();
  const [session, setSession] = useState<CageSession | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [offline, setOffline] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  /** A tap on its way to the server; shown as done, with "Saving". */
  const [tap, setTap] = useState<Tap | null>(null);
  const tapRef = useRef<Tap | null>(null);
  /** Bumped by every tap and every answer to one: an older poll is ignored. */
  const turn = useRef(0);
  const misses = useRef(0);
  const droppedRef = useRef(onDropped);
  droppedRef.current = onDropped;

  const reached = useCallback(() => { misses.current = 0; setOffline(false); }, []);
  const missed = useCallback((e: CageError) => {
    if (e.status === 401) { droppedRef.current(); return; }
    misses.current += 1;
    if (misses.current >= 2) setOffline(true);
  }, []);

  /* ── Follow the session ── */
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      clearTimeout(timer);
      const mine = turn.current;
      let wait = POLL_MS;
      try {
        const s = await cageState();
        if (stop) return;
        reached();
        if (!s.session) wait = WAITING_POLL_MS;
        if (mine === turn.current) { setSession(s.session); setLoaded(true); }
      } catch (e) {
        if (stop) return;
        missed(e as CageError);
      }
      if (!stop) timer = setTimeout(poll, wait);
    };
    void poll();
    return () => { stop = true; clearTimeout(timer); };
  }, [reached, missed]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(t);
  }, [notice]);

  /* ── A tap ── */
  const choose = useCallback((who: CageAthlete | null, now: CageSession) => {
    if (now.paused) return;
    const up = tapRef.current ? tapRef.current.who : now.current;
    if ((up?.id ?? null) === (who?.id ?? null)) return;
    const mine: Tap = { session: now.id, who, at: Date.now() };
    tapRef.current = mine;
    turn.current += 1;
    setTap(mine);
    setNotice(null);
    const finish = (message: string | null) => {
      tapRef.current = null;
      turn.current += 1;
      setTap(null);
      if (message) setNotice(message);
    };
    const send = async () => {
      if (tapRef.current !== mine) return; // someone else tapped since
      try {
        const s = await cagePick(mine.session, who?.id ?? null, Date.now() - mine.at);
        if (tapRef.current !== mine) return;
        reached();
        setSession(s.session);
        finish(null);
      } catch (e) {
        const err = e as CageError;
        if (tapRef.current !== mine) return;
        if (err.status === 401) { droppedRef.current(); return; }
        if (!err.temporary) { finish(err.message); return; }
        if (Date.now() - mine.at > TAP_GIVE_UP_MS) {
          setOffline(true);
          finish('That tap didn’t go through. Tell your coach who’s hitting.');
          return;
        }
        setTimeout(() => { void send(); }, TAP_RETRY_MS);
      }
    };
    void send();
  }, [reached]);
  useEffect(() => () => { tapRef.current = null; }, []);

  if (!session) {
    return (
      <div className={`${styles.page} ${styles.center}`}>
        <FullScreenButton corner />
        <p className={styles.eyebrow}>{academy.name}</p>
        <h1 className={styles.bigTitle}>{!loaded ? (offline ? 'No connection' : 'Connecting…') : 'Waiting for a session'}</h1>
        <p className={styles.lead}>
          {offline ? 'Check the tablet’s Wi-Fi. This keeps trying.' : loaded ? 'Names show up here when your coach starts a HitTrax capture.' : ''}
        </p>
      </div>
    );
  }

  const current = tap ? tap.who : session.current;
  const athletes = current && !session.athletes.some((a) => a.id === current.id) ? [...session.athletes, current] : session.athletes;
  const off = session.paused;

  return (
    <div className={styles.page}>
      <div className={styles.top}>
        <Search disabled={off} currentId={current?.id ?? null} onChoose={(a) => choose(a, session)} />
        <FullScreenButton />
      </div>

      {offline && <div className={styles.warn} role="alert">No connection. Check the Wi-Fi, or tell your coach who&apos;s hitting.</div>}
      {!offline && notice && <div className={styles.warn} role="alert">{notice}</div>}

      <div className={`${styles.now} ${current ? styles.nowOn : ''}`}>
        <div className={styles.nowText}>
          <span className={styles.eyebrow}>{off ? 'Paused by your coach' : tap ? 'Saving…' : 'Now hitting'}</span>
          <span className={styles.nowName} aria-live="polite">{off ? 'Hang on' : current ? current.name : 'Nobody'}</span>
          {!off && !session.reading && <span className={styles.nowNote}>HitTrax isn&apos;t being read right now. Let your coach know.</span>}
        </div>
        {current && !off && <button type="button" className={styles.nobody} onClick={() => choose(null, session)}>Nobody</button>}
      </div>

      <div className={styles.scroll}>
        {athletes.length === 0 ? (
          <p className={styles.empty}>Search for your name above to get started.</p>
        ) : (
          <div className={styles.grid}>
            {athletes.map((a) => {
              const [first, ...rest] = a.name.split(' ');
              const on = a.id === current?.id;
              return (
                <button
                  key={a.id} type="button" disabled={off} aria-pressed={on}
                  className={`${styles.athlete} ${on ? styles.athleteOn : ''}`} onClick={() => choose(a, session)}
                >
                  <span className={styles.first}>{first}</span>
                  <span className={styles.last}>{rest.join(' ')}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/* ── Search: any athlete, by name ── */

function Search({ disabled, currentId, onChoose }: { disabled: boolean; currentId: string | null; onChoose: (a: CageAthlete) => void }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<{ q: string; results: CageAthlete[]; failed?: boolean } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const typed = q.trim();
  const ready = typed.length >= 2;

  useEffect(() => {
    if (!ready) { setFound(null); return; }
    let stale = false;
    const t = setTimeout(() => {
      cageSearch(typed)
        .then((r) => { if (!stale) setFound({ q: typed, results: r.results }); })
        .catch(() => { if (!stale) setFound({ q: typed, results: [], failed: true }); });
    }, 180);
    return () => { stale = true; clearTimeout(t); };
  }, [typed, ready]);

  useEffect(() => {
    if (!q) return;
    const t = setTimeout(() => { setQ(''); input.current?.blur(); }, SEARCH_IDLE_MS);
    return () => clearTimeout(t);
  }, [q]);

  const choose = (a: CageAthlete) => { setQ(''); setFound(null); input.current?.blur(); onChoose(a); };
  const results = found?.results ?? [];

  return (
    <form
      className={styles.searchWrap} role="search"
      onSubmit={(e) => { e.preventDefault(); if (found?.q === typed && results.length === 1) choose(results[0]); }}
    >
      <svg className={styles.searchIcon} viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M16.5 16.5L21 21" /></svg>
      <input
        ref={input} className={styles.search} type="text" value={q} onChange={(e) => setQ(e.target.value)} disabled={disabled}
        placeholder="Search your name" aria-label="Search your name" autoComplete="off" autoCorrect="off" autoCapitalize="words" spellCheck={false} enterKeyHint="search"
      />
      {q && <button type="button" className={styles.clear} onClick={() => { setQ(''); input.current?.focus(); }} aria-label="Clear">×</button>}
      {typed && !disabled && (
        <div className={styles.results}>
          {!ready ? <div className={styles.resultNote}>Keep typing…</div>
            : !found ? <div className={styles.resultNote}>Searching…</div>
              : found.failed ? <div className={styles.resultNote}>Couldn&apos;t search. Check the Wi-Fi and try again.</div>
                : results.length === 0 ? <div className={styles.resultNote}>No athlete matches “{found.q}”.</div>
                  : results.map((a) => (
                    <button key={a.id} type="button" className={styles.result} onClick={() => choose(a)}>
                      {a.name}{a.id === currentId && <span className={styles.resultTag}>Hitting now</span>}
                    </button>
                  ))}
        </div>
      )}
    </form>
  );
}

function FullScreenButton({ corner = false }: { corner?: boolean }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const check = () => setShow(!!document.documentElement.requestFullscreen && !document.fullscreenElement);
    check();
    document.addEventListener('fullscreenchange', check);
    return () => document.removeEventListener('fullscreenchange', check);
  }, []);
  if (!show) return null;
  return (
    <button
      type="button" className={`${styles.full} ${corner ? styles.fullCorner : ''}`} aria-label="Full screen"
      onClick={() => { void document.documentElement.requestFullscreen().catch(() => undefined); }}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>
    </button>
  );
}
