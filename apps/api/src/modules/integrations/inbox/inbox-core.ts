import { createHmac, timingSafeEqual } from 'crypto';

/* ─────────────────────────────────────────────────────────────────────────
   Email inbox -- the pure parts (no I/O), unit-tested.
   ───────────────────────────────────────────────────────────────────────── */

/** Webhooks older / newer than this are refused (replay protection). */
const TOLERANCE_SEC = 5 * 60;

/**
 * Resend signs webhooks the Svix way:
 *   signed  = "<svix-id>.<svix-timestamp>.<raw body>"
 *   key     = base64-decode(secret without its "whsec_" prefix)
 *   header  = "v1,<base64 HMAC-SHA256>" (space-separated when keys rotate)
 * The RAW body must be used -- re-serialised JSON won't match.
 */
export function verifyWebhookSignature(
  secret: string,
  h: { id?: string; timestamp?: string; signature?: string },
  rawBody: string,
  nowSec = Math.floor(Date.now() / 1000),
): boolean {
  if (!secret || !h.id || !h.timestamp || !h.signature) return false;
  const ts = Number(h.timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > TOLERANCE_SEC) return false;
  let key: Buffer;
  try {
    key = Buffer.from(secret.startsWith('whsec_') ? secret.slice(6) : secret, 'base64');
  } catch {
    return false;
  }
  if (!key.length) return false;
  const expected = createHmac('sha256', key).update(`${h.id}.${h.timestamp}.${rawBody}`).digest();
  for (const part of h.signature.split(' ')) {
    const [version, sig] = part.split(',', 2);
    if (version !== 'v1' || !sig) continue;
    let got: Buffer;
    try { got = Buffer.from(sig, 'base64'); } catch { continue; }
    if (got.length === expected.length && timingSafeEqual(got, expected)) return true;
  }
  return false;
}

/** The address part of "Name <a@b.com>" (lower-case), or ''. */
export function bareAddress(v: unknown): string {
  if (typeof v !== 'string') return '';
  const m = v.match(/<([^>]+)>/);
  return (m ? m[1] : v).trim().toLowerCase();
}

/** The display name of "Name <a@b.com>", or null. */
export function displayName(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m = v.match(/^\s*"?([^"<]+?)"?\s*</);
  return m ? m[1].trim() || null : null;
}

/** IntegrationAthleteLink provider for "name on a TrackMan report = athlete". */
export const TRACKMAN_EMAIL_PROVIDER = 'trackman-email';
/** The report made for an athlete who has no Pitching report yet. */
export const INBOX_REPORT_TITLE = 'TrackMan Session';

/** Files we read: PDFs (TrackMan Session Reports) and TrackMan pitch videos.
 *  CSVs are kept for later. */
export function reportFileKind(filename: unknown, contentType: unknown): 'pdf' | 'csv' | 'video' | null {
  const name = typeof filename === 'string' ? filename.toLowerCase() : '';
  const type = typeof contentType === 'string' ? contentType.toLowerCase() : '';
  if (name.endsWith('.pdf') || type === 'application/pdf') return 'pdf';
  if (name.endsWith('.csv') || type === 'text/csv') return 'csv';
  if (/\.(mov|mp4|m4v)$/.test(name) || type === 'video/quicktime' || type === 'video/mp4' || type === 'video/x-m4v') return 'video';
  return null;
}

/** Resend's SPF / DKIM / DMARC results for the email. */
export interface MailAuth { spf?: string; dkim?: string; dmarc?: string }

/**
 * May this email be placed on a report without a coach approving it?
 * The From address must be allowed AND proven: a From line is easy to fake,
 * a passing DKIM / DMARC / SPF check is not.
 */
export function senderVerdict(
  from: string,
  allowed: Set<string>,
  auth: MailAuth | null | undefined,
): { ok: true } | { ok: false; reason: string } {
  if (!from) return { ok: false, reason: 'No sender address' };
  if (!allowed.has(from)) return { ok: false, reason: `${from} isn't an allowed sender` };
  const pass = (v?: string) => (v || '').toLowerCase() === 'pass';
  if (!auth || !(pass(auth.dkim) || pass(auth.dmarc) || pass(auth.spf))) {
    return { ok: false, reason: `Couldn't verify the email really came from ${from}` };
  }
  return { ok: true };
}

/** Is `to` (one of the recipients) the configured inbox address? No address set = any. */
export function addressedToInbox(to: string[], inbox: string[]): boolean {
  if (!inbox.length) return true;
  const want = new Set(inbox.map((a) => a.trim().toLowerCase()).filter(Boolean));
  return to.some((t) => want.has(bareAddress(t)));
}

/** One file on a report's upload slot. */
export interface SlotFile { name?: string; uploadId: string; rows?: number; metrics?: number; via?: string }

/** The files on a report upload slot, whichever shape it was saved in:
 *  multi-file ({ files }), id list ({ uploadIds }) or single ({ uploadId }). */
export function slotFiles(entry: unknown): SlotFile[] {
  if (!entry || typeof entry !== 'object') return [];
  const e = entry as Record<string, any>;
  if (Array.isArray(e.files) && e.files.length) return e.files.filter((f: any) => f && typeof f.uploadId === 'string' && f.uploadId);
  if (Array.isArray(e.uploadIds) && e.uploadIds.length) return e.uploadIds.filter((id: any) => typeof id === 'string' && id).map((uploadId: string) => ({ uploadId }));
  if (typeof e.uploadId === 'string' && e.uploadId) return [{ name: e.name, uploadId: e.uploadId, rows: e.rows, metrics: e.metrics }];
  return [];
}

/** The TrackMan PDF slot with `file` added beside what's already there
 *  (keep both -- nothing on the report is replaced). */
export function addPdfToSlot(existing: unknown, file: SlotFile) {
  const files = [...slotFiles(existing).filter((f) => f.uploadId !== file.uploadId), file];
  return {
    vendor: 'TrackMan',
    pdf: true,
    files,
    uploadIds: files.map((f) => f.uploadId),
    uploadId: files[0].uploadId,
    rows: files.reduce((n, f) => n + (f.rows || 0), 0),
    metrics: files.reduce((n, f) => n + (f.metrics || 0), 0),
  };
}
