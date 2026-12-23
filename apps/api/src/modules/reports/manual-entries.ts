/* ─────────────────────────────────────────────────────────────────────────
   Manual entries: numbers a coach types into a Hitting / Pitching report,
   one dated entry per save (content.manualEntries). Entries are kept, never
   overwritten -- each is its own trend point and its own row on
   Data -> Player Data.

   The report itself still reads one typed block per device
   (content.manualSwingMetrics ...), as do its PDF, the trend sync and the
   leaderboards. That block is worked out from the device's entries here:
   Max readings keep the best entry, everything else is the entries' average
   -- so nothing that reads the block had to change.

   Reports typed before entries existed only have the block ("legacy"). It
   counts as one entry dated the report's own day, and becomes a real one the
   first time an entry is added, edited or restored beside it.

   Pure (no database) so it is unit-tested.
   ───────────────────────────────────────────────────────────────────────── */
import { FIELDS, TypedField, typedNumber } from './typed-limits';
import { MANUAL_MAX_KEYS, ZERO_MEANS_BLANK, aggRuleFor } from './report-metrics.util';
import { METRIC_LIMITS, describeRange, isPossibleReading } from '../../common/metric-limits';

export type ManualKind = 'blast' | 'fullswing' | 'hittrax' | 'trackman';

export interface ManualEntry {
  id: string;
  kind: ManualKind;
  /** The day the numbers were recorded, "YYYY-MM-DD" (a plain day, no zone). */
  date: string;
  values: Record<string, number>;
  /** When it was saved (ISO). */
  savedAt: string;
}

export interface ManualKindSpec {
  kind: ManualKind;
  reportType: 'HITTING' | 'PITCHING';
  /** The report content block its numbers show in. */
  block: string;
  name: string;
  /** Its flag in content.manualEntryModes (Hitting cards). */
  mode?: string;
}
export const MANUAL_KINDS: ManualKindSpec[] = [
  { kind: 'blast', reportType: 'HITTING', block: 'manualSwingMetrics', name: 'Blast Motion', mode: 'blast' },
  { kind: 'fullswing', reportType: 'HITTING', block: 'manualBattedBall', name: 'Full Swing', mode: 'fullswing' },
  { kind: 'hittrax', reportType: 'HITTING', block: 'manualHitTrax', name: 'HitTrax', mode: 'hittrax' },
  { kind: 'trackman', reportType: 'PITCHING', block: 'manualPitchMax', name: 'TrackMan' },
];
export const manualKind = (kind: unknown): ManualKindSpec | null => MANUAL_KINDS.find((k) => k.kind === kind) ?? null;

/** The id the upload window uses for a report's undated typed block. */
export const LEGACY_ID = 'legacy';
const MAX_ENTRIES = 1000;

/** The boxes a kind has: value key, the metric it is, its label. */
export function entryFields(spec: ManualKindSpec): { key: string; metric: string; label: string }[] {
  return (FIELDS[spec.reportType] ?? [])
    .filter((f: TypedField) => f.path.length === 2 && f.path[0] === spec.block)
    .map((f) => ({ key: f.path[1], metric: f.metric, label: f.label }));
}

/** A box's number, or null when it's blank (0 is blank where 0 can't be real). */
function boxNumber(metric: string, raw: unknown): number | null {
  const v = typedNumber(raw);
  return v == null || (v === 0 && ZERO_MEANS_BLANK.has(metric)) ? null : v;
}

/** The values worth keeping out of a typed block / a request body. */
function pickValues(spec: ManualKindSpec, raw: unknown): Record<string, number> {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: Record<string, number> = {};
  for (const f of entryFields(spec)) {
    const v = Object.prototype.hasOwnProperty.call(src, f.key) ? boxNumber(f.metric, src[f.key]) : null;
    if (v != null) out[f.key] = v;
  }
  return out;
}

/** "YYYY-MM-DD" that exists on the calendar, 2000 on. */
export function isDay(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || v < '2000-01-01') return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** The dated entries on a report (all kinds, or one), oldest first. Anything
 *  malformed is left out. */
export function entriesOf(content: any, kind?: ManualKind): ManualEntry[] {
  const list: unknown[] = Array.isArray(content?.manualEntries) ? content.manualEntries : [];
  return list
    .filter((e): e is ManualEntry => {
      const x = e as ManualEntry;
      return !!x && typeof x === 'object' && typeof x.id === 'string' && !!manualKind(x.kind) && isDay(x.date)
        && !!x.values && typeof x.values === 'object' && (!kind || x.kind === kind);
    })
    .sort((a, b) => a.date.localeCompare(b.date) || String(a.savedAt).localeCompare(String(b.savedAt)));
}

/** The undated typed block's numbers, when the kind has no dated entries. */
export function legacyValues(content: any, spec: ManualKindSpec): Record<string, number> | null {
  if (entriesOf(content, spec.kind).length) return null;
  const values = pickValues(spec, content?.[spec.block]);
  return Object.keys(values).length ? values : null;
}

/** One typed block from its entries: the best of a Max reading, else the
 *  average. A number that can't be real never counts. */
function blockFrom(spec: ManualKindSpec, entries: ManualEntry[]): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (const f of entryFields(spec)) {
    const vals = entries
      .map((e) => boxNumber(f.metric, e.values[f.key]))
      .filter((v): v is number => v != null && isPossibleReading(f.metric, v));
    if (!vals.length) { out[f.key] = null; continue; }
    const best = MANUAL_MAX_KEYS.has(f.metric) || aggRuleFor(f.metric) === 'max';
    const v = best ? Math.max(...vals) : vals.reduce((a, b) => a + b, 0) / vals.length;
    out[f.key] = Math.round(v * 1000) / 1000;
  }
  return out;
}

/** Rebuild a kind's typed block + its Manual flag from its entries. */
function writeBlock(content: any, spec: ManualKindSpec) {
  const entries = entriesOf(content, spec.kind);
  const block = blockFrom(spec, entries);
  if (spec.kind === 'trackman') {
    // Max velos are kept only where there is one, as the report always has.
    const kept = Object.fromEntries(Object.entries(block).filter(([, v]) => v != null));
    if (Object.keys(kept).length) content[spec.block] = kept;
    else delete content[spec.block];
    return;
  }
  content[spec.block] = block;
  if (spec.mode) {
    const modes = content.manualEntryModes && typeof content.manualEntryModes === 'object' ? content.manualEntryModes : {};
    content.manualEntryModes = { ...modes, [spec.mode]: entries.length > 0 };
  }
}

/**
 * A report save from the browser can't change dated entries (only the entry
 * routes can), nor write over the block they make: both come from what is
 * stored. Kinds with no entries are left exactly as sent.
 */
export function keepEntries(next: any, stored: any): any {
  const had = Array.isArray(stored?.manualEntries) && stored.manualEntries.length > 0;
  if (had) next.manualEntries = stored.manualEntries;
  else delete next.manualEntries;
  if (had) for (const spec of MANUAL_KINDS) if (entriesOf(next, spec.kind).length) writeBlock(next, spec);
  return next;
}

/** The undated block becomes a real entry (dated the report's day), so
 *  adding beside it never loses it. */
function adoptLegacy(content: any, spec: ManualKindSpec, reportDay: string, newId: () => string, now: string): string | null {
  const values = legacyValues(content, spec);
  if (!values) return null;
  const id = newId();
  content.manualEntries = [
    ...(Array.isArray(content.manualEntries) ? content.manualEntries : []),
    { id, kind: spec.kind, date: reportDay, values, savedAt: now } satisfies ManualEntry,
  ];
  return id;
}

export class ManualEntryError extends Error {}

export interface EntryCtx {
  /** The report's own day, for its undated numbers. */
  reportDay: string;
  newId: () => string;
  now?: Date;
}

/** A request body checked field by field. Throws ManualEntryError with a
 *  message for the coach. */
export function cleanEntry(reportType: string, body: any, now = new Date()): { spec: ManualKindSpec; id: string | null; date: string; values: Record<string, number> } {
  const spec = manualKind(body?.kind);
  if (!spec || spec.reportType !== reportType) throw new ManualEntryError('That kind of entry doesn\'t go on this report.');
  if (!isDay(body?.date)) throw new ManualEntryError('Pick the date these numbers are from.');
  // The latest day it is anywhere right now, so no time zone is ever refused.
  const latest = new Date(now.getTime() + 14 * 3_600_000).toISOString().slice(0, 10);
  if (body.date > latest) throw new ManualEntryError('That date is in the future.');
  const values = pickValues(spec, body?.values);
  if (!Object.keys(values).length) throw new ManualEntryError('Type at least one number first.');
  const bad = entryFields(spec).filter((f) => {
    const lim = METRIC_LIMITS[f.metric];
    const v = values[f.key];
    return v != null && lim && (v < lim.min || v > lim.max);
  });
  if (bad.length) {
    throw new ManualEntryError(`Check ${bad.length === 1 ? 'this number' : 'these numbers'} — ${bad.map((f) => `${f.label} ${values[f.key]} isn't possible (${describeRange(f.metric)})`).join('; ')}. Nothing was saved.`);
  }
  const id = typeof body?.id === 'string' && body.id.length > 0 && body.id.length <= 100 ? body.id : null;
  return { spec, id, date: body.date, values };
}

/** Add an entry, or change the one `id` names ('legacy' = the undated
 *  numbers). Returns the new content and the entry's id. */
export function saveEntry(reportType: string, content: any, body: any, ctx: EntryCtx): { content: any; id: string } {
  const now = ctx.now ?? new Date();
  const { spec, id, date, values } = cleanEntry(reportType, body, now);
  const next = JSON.parse(JSON.stringify(content ?? {}));
  const savedAt = now.toISOString();
  const adopted = adoptLegacy(next, spec, ctx.reportDay, ctx.newId, savedAt);
  const list: any[] = Array.isArray(next.manualEntries) ? next.manualEntries : [];
  let entryId: string;
  if (id) {
    const target = id === LEGACY_ID ? adopted : id;
    const i = list.findIndex((e) => e?.id === target && e?.kind === spec.kind);
    if (!target || i < 0) throw new ManualEntryError('That entry was changed or removed since — close this window and open it again.');
    list[i] = { ...list[i], date, values, savedAt };
    entryId = target;
  } else {
    if (list.length >= MAX_ENTRIES) throw new ManualEntryError('This report is full of manual entries — start a new report.');
    entryId = ctx.newId();
    list.push({ id: entryId, kind: spec.kind, date, values, savedAt } satisfies ManualEntry);
  }
  next.manualEntries = list;
  writeBlock(next, spec);
  return { content: next, id: entryId };
}

/** Take an entry out. Null when it isn't there. */
export function removeEntry(content: any, entryId: string): { content: any; entry: ManualEntry } | null {
  const next = JSON.parse(JSON.stringify(content ?? {}));
  const list: any[] = Array.isArray(next.manualEntries) ? next.manualEntries : [];
  const i = list.findIndex((e) => e?.id === entryId);
  const spec = i >= 0 ? manualKind(list[i].kind) : null;
  if (!spec) return null;
  const [entry] = list.splice(i, 1);
  if (list.length) next.manualEntries = list;
  else delete next.manualEntries;
  writeBlock(next, spec);
  return { content: next, entry };
}

/** Put a removed entry back (beside whatever is there now). Null when an
 *  entry with its id is already on the report. */
export function restoreEntry(content: any, entry: ManualEntry, ctx: EntryCtx): any | null {
  const spec = manualKind(entry?.kind);
  if (!spec) return null;
  const next = JSON.parse(JSON.stringify(content ?? {}));
  const list = () => (Array.isArray(next.manualEntries) ? next.manualEntries : []);
  if (list().some((e: any) => e?.id === entry.id)) return null;
  adoptLegacy(next, spec, ctx.reportDay, ctx.newId, (ctx.now ?? new Date()).toISOString());
  next.manualEntries = [...list(), entry];
  writeBlock(next, spec);
  return next;
}
