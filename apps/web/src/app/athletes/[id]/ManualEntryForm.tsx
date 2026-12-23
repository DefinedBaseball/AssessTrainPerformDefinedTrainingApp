'use client';

/* Manual entry on one Upload Data card: the number boxes, the date they're
   from, and that card's own Save. Every save is a separate dated entry on the
   report -- a point on the trend charts and a row on Data -> Player Data --
   listed underneath, where it can be changed or removed. */

import { useState } from 'react';
import { rem } from '@/lib/rem';
import { useTheme } from '@/lib/theme-context';
import { ManualMetricBubbles } from './report-uploads';
import type { ManualEntryView } from './helpers';

export type EntryField = { key: string; label: string; unit: string; step?: number };
/** What's typed but not saved yet. `id` = the saved entry being changed. */
export interface EntryDraft { id: string | null; date: string; values: Record<string, number | null> }

export const draftHasNumbers = (d: EntryDraft | undefined) => !!d && Object.values(d.values).some((v) => v != null);

/** "2026-12-22" -> "Dec 22, 2026" (a plain day: never shifted by a zone). */
export const entryDay = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });

const btn = (primary = false): React.CSSProperties => ({
  padding: '6px 14px', borderRadius: 8, fontSize: rem(12.5), fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap',
  border: `1px solid ${primary ? 'var(--text)' : 'var(--border)'}`,
  background: primary ? 'var(--text)' : 'transparent',
  color: primary ? 'var(--bg, #0e1116)' : 'var(--text-secondary)',
});

export function ManualEntryForm({ name, fields, draft, today, entries, saving, message, onDraft, onSave, onCancelEdit, onRemove }: {
  /** The device, for labels ("Blast Motion"). */
  name: string;
  fields: EntryField[];
  draft: EntryDraft;
  /** The latest date that can be picked, "YYYY-MM-DD". */
  today: string;
  entries: ManualEntryView[];
  saving: boolean;
  message: { ok: boolean; text: string } | null;
  onDraft: (d: EntryDraft) => void;
  onSave: () => void;
  onCancelEdit: () => void;
  onRemove: (e: ManualEntryView) => void;
}) {
  const { theme } = useTheme();
  const [confirming, setConfirming] = useState<string | null>(null);
  const summary = (e: ManualEntryView) => {
    const got = fields.filter((f) => typeof e.values[f.key] === 'number');
    const unit = (u: string) => (!u ? '' : u === '%' || u === '°' ? u : ` ${u}`);
    const first = got.slice(0, 3).map((f) => `${f.label} ${e.values[f.key]}${unit(f.unit)}`).join(' · ');
    return got.length > 3 ? `${first} · +${got.length - 3} more` : first;
  };
  const canSave = draftHasNumbers(draft) && !!draft.date && !saving;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingBottom: 12 }}>
      <ManualMetricBubbles
        fields={fields}
        values={draft.values}
        onChange={(key, raw) => {
          const n = raw === '' ? null : Number(raw);
          onDraft({ ...draft, values: { ...draft.values, [key]: n == null || Number.isFinite(n) ? n : draft.values[key as string] } });
        }}
      />
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '0 10px' }}>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: rem(12), fontWeight: 600, color: 'var(--text-secondary)' }}>
          Date
          <input
            type="date"
            aria-label={`${name} entry date`}
            value={draft.date}
            min="2000-01-01"
            max={today}
            onChange={(e) => onDraft({ ...draft, date: e.target.value })}
            style={{
              padding: '5px 8px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--card)',
              color: 'var(--text)', fontSize: rem(13), colorScheme: theme === 'light' ? 'light' : 'dark',
            }}
          />
        </label>
        <button type="button" disabled={!canSave} onClick={onSave} style={{ ...btn(true), opacity: canSave ? 1 : 0.5, cursor: canSave ? 'pointer' : 'not-allowed' }}>
          {saving ? 'Saving…' : draft.id ? 'Save changes' : 'Save entry'}
        </button>
        {draft.id && <button type="button" disabled={saving} onClick={onCancelEdit} style={btn()}>Cancel</button>}
      </div>
      {message && (
        <div role={message.ok ? 'status' : 'alert'} style={{ fontSize: rem(12), fontWeight: 600, color: message.ok ? 'var(--text)' : 'var(--red, #ef4444)', padding: '0 10px' }}>
          {message.ok ? '✓ ' : ''}{message.text}
        </div>
      )}
      {entries.length > 0 && (
        <div style={{ borderTop: '1px solid var(--border)', padding: '8px 10px 0', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontSize: rem(11), fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-muted)' }}>
            Saved entries ({entries.length})
          </div>
          {entries.map((e) => (
            <div key={e.id} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 150px', minWidth: 0 }}>
                <div style={{ fontSize: rem(12.5), fontWeight: 700, color: 'var(--text)' }}>
                  {entryDay(e.date)}{e.undated ? ' (report date)' : ''}{draft.id === e.id ? ' · editing' : ''}
                </div>
                <div style={{ fontSize: rem(11.5), color: 'var(--text-muted)' }}>{summary(e)}</div>
              </div>
              {confirming === e.id ? (
                <span style={{ display: 'inline-flex', gap: 6 }}>
                  <button type="button" disabled={saving} onClick={() => { setConfirming(null); onRemove(e); }} style={btn(true)}>Remove</button>
                  <button type="button" onClick={() => setConfirming(null)} style={btn()}>Keep</button>
                </span>
              ) : (
                <span style={{ display: 'inline-flex', gap: 6 }}>
                  <button type="button" disabled={saving} aria-label={`Edit the ${entryDay(e.date)} ${name} entry`} style={btn()}
                    onClick={() => onDraft({ id: e.id, date: e.date, values: { ...e.values } })}>Edit</button>
                  <button type="button" disabled={saving} aria-label={`Remove the ${entryDay(e.date)} ${name} entry`} style={btn()} onClick={() => setConfirming(e.id)}>Remove</button>
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
