'use client';

/* Data -> Player Data -> Pitching -> Charts: every TrackMan session on its own
   set of the Pitching tab's Movement / Location / Release plots. */

import { useEffect, useMemo, useState } from 'react';
import * as api from '@/lib/api';
import { MovementPlot, PitchLocationPlot, ReleasePointPlot, getPitchColor } from '../athletes/[id]/tabs/PitchingTab';
import { SessionCharts } from './SessionCharts';
import styles from './page.module.css';

const num = (v: unknown, digits = 1) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : null);

export default function PitchCharts({ playerId, sessions, repeated }: {
  playerId: string;
  sessions: api.PlayerDataSession[];
  repeated: number;
}) {
  const [loaded, setLoaded] = useState<api.TrackmanPitch[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    setLoaded(null);
    setError('');
    api.getTrackmanPitches(playerId)
      // Stand-ins made from a PDF's averages aren't pitches that were thrown.
      .then((list) => { if (live) setLoaded(list.filter((p) => !p.pdfSource || p.pdfPerPitch)); })
      .catch((e) => { if (live) setError(e?.message || 'Could not load the pitches.'); });
    return () => { live = false; };
  }, [playerId]);

  const bySession = useMemo(() => new Map(sessions.map((s) => [s.id, (loaded ?? []).filter((p) => {
    const at = new Date(p.recordedAt).getTime();
    return (p.uploadId ?? 'none') === s.uploadId && at >= Date.parse(s.from) && at <= Date.parse(s.to);
  })])), [loaded, sessions]);

  if (error) return <div className={styles.card}><div className={`${styles.feedback} ${styles.feedbackErr}`}>{error}</div></div>;
  if (!loaded) return <div className={styles.card}><div className={styles.feedback}>Loading…</div></div>;
  return (
    <SessionCharts sessions={sessions} repeated={repeated} unit={['pitch', 'pitches']}>
      {(s) => <Charts pitches={bySession.get(s.id) ?? []} />}
    </SessionCharts>
  );
}

function Charts({ pitches }: { pitches: api.TrackmanPitch[] }) {
  const [type, setType] = useState('');
  const [selected, setSelected] = useState<api.TrackmanPitch | null>(null);

  const types = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of pitches) m.set(p.pitchType, (m.get(p.pitchType) ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1]);
  }, [pitches]);
  const shown = type ? pitches.filter((p) => p.pitchType === type) : pitches;
  const picked = selected && shown.some((p) => p.id === selected.id) ? selected : null;
  const fromPdf = pitches.some((p) => p.pdfSource);

  const readout: [string, string | null][] = picked ? [
    ['Velo', num(picked.relSpeed ?? picked.velocity)], ['Spin', num(picked.spinRate, 0)], ['IVB', num(picked.inducedVertBreak)],
    ['H Break', num(picked.horzBreak)], ['Extension', num(picked.extension)], ['Rel Height', num(picked.relHeight)], ['Tilt', picked.tilt || null],
  ] : [];
  const plots = [
    { title: 'Movement', view: 'Pitcher’s view', has: shown.some((p) => p.horzBreak != null && p.inducedVertBreak != null),
      node: <MovementPlot pitches={shown} selected={picked} onSelect={setSelected} /> },
    { title: 'Location', view: 'Catcher’s view', has: shown.some((p) => p.plateLocSide != null && p.plateLocHeight != null),
      // A PDF's location dots aren't tied to one pitch, so they can't be picked.
      node: <PitchLocationPlot pitches={shown} selected={fromPdf ? null : picked} onSelect={setSelected} interactive={!fromPdf} /> },
    { title: 'Release point', view: 'Pitcher’s view', has: shown.some((p) => p.relSide != null && p.relHeight != null),
      node: <ReleasePointPlot pitches={shown} selected={picked} onSelect={setSelected} /> },
  ];

  return (
    <>
      {types.length > 1 && (
        <div className={styles.subTabs} style={{ marginBottom: 10, flexWrap: 'wrap' }} role="group" aria-label="Pitch type">
          <button type="button" aria-pressed={!type} className={`${styles.subTab} ${!type ? styles.subTabActive : ''}`} onClick={() => setType('')}>All pitches</button>
          {types.map(([t, n]) => (
            <button key={t} type="button" aria-pressed={type === t} className={`${styles.subTab} ${type === t ? styles.subTabActive : ''}`} onClick={() => setType(t)}>
              <span className={styles.pdDot} style={{ background: getPitchColor(t) }} />{t} ({n})
            </button>
          ))}
        </div>
      )}
      <div className={styles.pdReadout} role="status">
        {picked ? (
          <>
            <strong><span className={styles.pdDot} style={{ background: getPitchColor(picked.pitchType) }} />{picked.pitchType}</strong>
            {readout.filter(([, v]) => v != null).map(([k, v]) => <span key={k}><span className={styles.pdMuted}>{k}</span> {v}</span>)}
          </>
        ) : <span className={styles.pdMuted}>Click a pitch on Movement or Release point to see its numbers.</span>}
      </div>
      <div className={styles.pdCharts}>
        {plots.map((p) => (
          <figure key={p.title} className={styles.pdChart}>
            <figcaption>{p.title} <span className={styles.pdMuted}>· {p.view}</span></figcaption>
            {p.has ? p.node : <p className={styles.cardDesc} style={{ padding: '32px 12px', textAlign: 'center' }}>No {p.title.toLowerCase()} data for these pitches.</p>}
          </figure>
        ))}
      </div>
      {fromPdf && (
        <p className={styles.cardDesc} style={{ marginTop: 10 }}>
          Pitches from a TrackMan PDF: the PDF lists no location per pitch, so Location shows the dots drawn on the report&rsquo;s own chart and they can&rsquo;t be clicked.
        </p>
      )}
    </>
  );
}
