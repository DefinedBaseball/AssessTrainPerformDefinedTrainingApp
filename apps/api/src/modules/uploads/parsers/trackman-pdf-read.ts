import {
  extractTrackmanPdf, buildTrackmanPdfResult, extractTrackmanLocations, extractTrackmanMovement, chartDotsForSummary,
} from './trackman-pdf-parser';
import { buildTrackmanPdfPerPitch, PdfPage } from './trackman-pdf-pitches';

/* ─────────────────────────────────────────────────────────────────────────
   One way to read a TrackMan "Player Session Report" PDF, shared by the
   upload on a report (POST /uploads/trackman-pdf) and the email inbox, so
   both give exactly the same pitches.

   1. One cheap pass over every page: text + the charts' vector dots/grid
      lines (no bitmap render, so no memory risk on the 512 MB server).
   2. Newer reports: a real per-pitch table + vector charts -> every pitch's
      actual metrics, and Movement / Location / Release straight off the report.
   3. Older summary-only reports: rebuilt from "Stats by pitch type". Chart dots
      come from the vector charts when present; otherwise the (opt-in,
      memory-gated) bitmap detector; otherwise empty -> synthetic scatter.
   ───────────────────────────────────────────────────────────────────────── */
export async function readTrackmanPdf(buffer: Buffer, when: Date, pages?: PdfPage[]) {
  const pg = pages ?? await extractTrackmanPdf(buffer);
  let result = buildTrackmanPdfPerPitch(pg, when);
  if (!result) {
    let { locationDots, movementDots } = chartDotsForSummary(pg);
    if (!locationDots.length) { try { locationDots = await extractTrackmanLocations(buffer); } catch { locationDots = []; } }
    if (!movementDots.length) { try { movementDots = await extractTrackmanMovement(buffer); } catch { movementDots = []; } }
    result = buildTrackmanPdfResult(pg[0]?.items ?? [], when, 'TrackMan PDF', locationDots, movementDots);
  }
  return { pages: pg, result };
}
