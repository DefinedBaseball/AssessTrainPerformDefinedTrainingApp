'use client';

/* Small shared pieces for /hittrax (kept out of page.tsx: a Next page may
   only export its default component). */

import styles from './hittrax.module.css';

export function IconHitTrax() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4.5" width="18" height="12" rx="1.5" />
      <path d="M9 20h6" />
      <path d="M12 16.5V20" />
      <path d="M6.5 13.5c2.5-4.5 6.5-6 11-5" />
      <circle cx="17.5" cy="8.5" r="1.3" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** A star: filled when on, hollow when off. */
export function StarIcon({ on }: { on: boolean }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill={on ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
      <path d="M12 2.8l2.85 5.78 6.38.93-4.62 4.5 1.09 6.35L12 17.36l-5.7 3 1.09-6.35-4.62-4.5 6.38-.93z" />
    </svg>
  );
}

export function fmtWhen(at: string | number, opts?: Intl.DateTimeFormatOptions): string {
  return new Date(at).toLocaleString(undefined, opts ?? { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function fmtTime(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
}

export function ConfirmDialog({
  title, text, confirm, cancel = 'Cancel', danger = false, busy = false, onConfirm, onCancel,
}: {
  title: string;
  text: React.ReactNode;
  confirm: string;
  cancel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className={styles.overlay} onClick={busy ? undefined : onCancel}>
      <div className={styles.dialog} role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <h2 className={styles.dialogTitle}>{title}</h2>
        <div className={styles.dialogText}>{text}</div>
        <div className={styles.dialogActions}>
          <button type="button" className="btn btn-outline" onClick={onCancel} disabled={busy}>{cancel}</button>
          <button type="button" className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} onClick={onConfirm} disabled={busy}>
            {busy ? 'Working…' : confirm}
          </button>
        </div>
      </div>
    </div>
  );
}
