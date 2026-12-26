/* The cage tablet's own small client (see app/cage). It signs in with the
   tablet's key, never a user login, so it stays apart from lib/api. */

const KEY = 'cage_key';

export interface CageAthlete { id: string; name: string }
export interface CageSession {
  id: string;
  /** The HitTrax PC is reading the HitTrax screen. */
  reading: boolean;
  paused: boolean;
  current: CageAthlete | null;
  athletes: CageAthlete[];
}
export interface CageState { screen: string; session: CageSession | null }

export class CageError extends Error {
  /** HTTP status; 0 = never reached the server. */
  constructor(message: string, readonly status: number) { super(message); }
  /** Worth sending again: no connection, the server restarting, or too many at once. */
  get temporary(): boolean { return this.status === 0 || this.status === 429 || this.status >= 500; }
}

export function cageKey(): string | null {
  try { return localStorage.getItem(KEY); } catch { return null; }
}
export function setCageKey(key: string | null) {
  try { if (key) localStorage.setItem(KEY, key); else localStorage.removeItem(KEY); } catch { /* private mode */ }
}

async function call<T>(path: string, body?: unknown, timeoutMs = 8000): Promise<T> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), timeoutMs);
  try {
    let res: Response;
    try {
      res = await fetch(`/api/cage/${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json', ...(cageKey() ? { 'x-cage-key': cageKey()! } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: stop.signal,
        cache: 'no-store',
      });
    } catch {
      throw new CageError('No connection.', 0);
    }
    const text = await res.text().catch(() => '');
    let json: unknown = null;
    try { json = JSON.parse(text); } catch { /* not JSON: an error page */ }
    if (!res.ok) {
      const m = (json as { message?: unknown } | null)?.message;
      throw new CageError(typeof m === 'string' && res.status !== 429 ? m : 'Something went wrong. Try again.', res.status);
    }
    if (json == null) throw new CageError('No connection.', 0);
    return json as T;
  } finally {
    clearTimeout(timer);
  }
}

export const pairTablet = (code: string) => call<{ key: string; name: string }>('pair', { code });
export const cageState = () => call<CageState>('state');
export const cagePick = (session: string, playerId: string | null, ageMs: number) => call<CageState>('pick', { session, playerId, ageMs });
export const cageSearch = (q: string) => call<{ results: CageAthlete[] }>('search', { q });
