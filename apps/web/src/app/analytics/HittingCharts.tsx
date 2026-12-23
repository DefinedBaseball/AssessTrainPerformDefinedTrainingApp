'use client';

/* Data -> Player Data -> Hitting -> Charts: every HitTrax / Full Swing session
   on its own set of the Hitting report's charts (Spray Chart, Strike Zone,
   Contact Point) -- only the ones that session has readings for. */

import { useMemo } from 'react';
import type * as api from '@/lib/api';
import { PointOfImpactView } from '../athletes/[id]/components/PointOfImpactView';
import { SprayChartView } from '../athletes/[id]/components/SprayChartView';
import { StrikeZoneDamageView } from '../athletes/[id]/components/StrikeZoneDamageView';
import { SessionCharts } from './SessionCharts';
import styles from './page.module.css';

export default function HittingCharts({ playerId, sessions, repeated }: {
  playerId: string;
  sessions: api.PlayerDataSession[];
  repeated: number;
}) {
  return (
    <SessionCharts sessions={sessions} repeated={repeated} unit={['batted ball', 'batted balls']}>
      {(s) => <Charts playerId={playerId} session={s} />}
    </SessionCharts>
  );
}

function Charts({ playerId, session }: { playerId: string; session: api.PlayerDataSession }) {
  const { uploadId, poiUploadId, from, to, charts } = session;
  // A POI file on its own has no batted-ball file beside it.
  const files = useMemo(() => (uploadId === poiUploadId ? [] : [uploadId]), [uploadId, poiUploadId]);
  const poiFiles = useMemo(() => (poiUploadId ? [poiUploadId] : []), [poiUploadId]);
  const range = useMemo(() => ({ from, to }), [from, to]);

  return (
    <div className={styles.pdCharts}>
      {charts.includes('spray') && (
        <figure className={styles.pdChart}>
          <figcaption>Spray Chart <span className={styles.pdMuted}>· click a ball for its numbers</span></figcaption>
          <SprayChartView playerId={playerId} reportUploadIds={files} range={range} includeLiveAtBats={false} compact noOuterChrome hideColorBar hideFilters />
        </figure>
      )}
      {charts.includes('zone') && (
        <figure className={styles.pdChart}>
          <figcaption>Strike Zone <span className={styles.pdMuted}>· average exit velo by zone</span></figcaption>
          <StrikeZoneDamageView playerId={playerId} reportUploadIds={files} range={range} />
        </figure>
      )}
      {charts.includes('contact') && (
        <figure className={styles.pdChart}>
          <figcaption>Contact Point <span className={styles.pdMuted}>· Point of Impact, from above</span></figcaption>
          <PointOfImpactView playerId={playerId} hittraxUploadIds={files} poiUploadIds={poiFiles} range={range} />
        </figure>
      )}
    </div>
  );
}
