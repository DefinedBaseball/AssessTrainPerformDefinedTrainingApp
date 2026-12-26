/**
 * API Unit Tests
 *
 * Pure-function tests that don't need a running server or database.
 * Same custom runner pattern as api.test.ts.
 *
 * Run: npm run test:unit
 */

import { signJwt, verifyJwt } from '../src/modules/auth/jwt.util';
import { assertPlayerOwnership, AuthenticatedRequest } from '../src/modules/auth/jwt.guard';
import { detectParser, getParserBySource, getRegisteredSources } from '../src/modules/uploads/parsers/parser-registry';
import { BlastMotionParser } from '../src/modules/uploads/parsers/blast-motion-parser';
import { TrackmanParser } from '../src/modules/uploads/parsers/trackman-parser';
import { parseFtIn, parseTilt, alignDots, buildColorMap, parsePitchTable, readTrackmanCharts, PdfPage } from '../src/modules/uploads/parsers/trackman-pdf-pitches';
import { HitTraxParser } from '../src/modules/uploads/parsers/hittrax-parser';
import { HitTraxPoiParser, isPossiblePoi } from '../src/modules/uploads/parsers/hittrax-poi-parser';
import { SendLimiter } from '../src/modules/auth/send-limiter';
import { parseMoveSession, sessionLocalDay, localDate, mergeMoveSession, isMoveFileUrl, parseMovePath } from '../src/modules/integrations/move/move-session';
import { isMoveOnly, pickReportForDay } from '../src/modules/integrations/move/move.processor';
import { parseMeasureId, cleanDataRequest, cleanStudy } from '../src/modules/studies/study-measures';
import { aggregateDaily } from '../src/modules/analytics/analytics.service';
import { tmPitchValue, cleanDataSet } from '../src/modules/analytics/player-data';
import { aggregateForceDecks, aggregateDynamo, aggregateSmartSpeed, dynamoTestCode, dynamoTestLabel, smartSpeedTestCode, weighInLbs, localDay, ianaFromVald, dayAtOffset, matchProfile, cleanFilters, passesTags, AVG_SUFFIX } from '../src/modules/lifting/vald-mapping';
import { decideRendition, withRendition, isPlay720, describeSource } from '../src/modules/videos/bunny-renditions';
import { startOfToday } from '../src/modules/videos/day-start';
import { takePresignSlot, resetPresignSlots } from '../src/modules/videos/presign-cap';
import { seasonStart } from '../src/modules/leaderboards/leaderboards.service';
import { ageGroupOn, buildPercentileRows } from '../src/modules/analytics/academy-percentiles';
import { verifyWebhookSignature, senderVerdict, bareAddress, displayName, reportFileKind, addressedToInbox, slotFiles, addPdfToSlot } from '../src/modules/integrations/inbox/inbox-core';
import { readTrackmanHeader, parseTrackmanDate, normName } from '../src/modules/uploads/parsers/trackman-pdf-header';
import { parseDeviceDate, zoneOffsetMin } from '../src/modules/uploads/parsers/wall-clock';
import { hitTraxDateToMs, isoWithOffset, parseHitTraxCsv, matchCapture, athleteCsv, selectionAt } from '../src/modules/hittrax/hittrax-match';
import { addFileToHitTraxSlot, sessionLabel, cleanPitch, rowsByPlayerOf, assignRows } from '../src/modules/hittrax/hittrax.service';
import { activeCaptures, addPick, Beat, BEAT_MS, cleanPairCode, hashScreenKey, lineupOf, newPairCode, newScreenKey, nextBeat, PAIR_MS, searchNames, WrongCodeCap } from '../src/modules/hittrax/cage-core';
import { athleteAt, mergePicks, movedSwings } from '../../web/src/lib/hittrax/picks';
import { createHmac } from 'crypto';
import { schoolKey } from '../src/modules/high-schools/high-schools.service';
import { MN_HIGH_SCHOOLS } from '../src/modules/high-schools/mn-high-schools.data';
import { collegeKey } from '../src/modules/colleges/colleges.service';
import { NCAA_COLLEGES } from '../src/modules/colleges/ncaa-colleges.data';
import { isPossibleReading, cleanPitchFields, describeReading, describeRange, withPossible, POSSIBLE_ONLY, keepPossible } from '../src/common/metric-limits';
import { matchName, decideAthlete, readPitchType, readSpeed, majority, videoTitle, normRead, readVideo, pixelBox, inkRgba, NAME_BOX, SPEED_BOX, PITCH_BOX } from '../src/modules/integrations/trackman-video/trackman-video-read';
import type { FrameReader } from '../src/modules/integrations/trackman-video/trackman-video-read';
import { ffmpegInput } from '../src/modules/integrations/trackman-video/trackman-video-frames';
import { readFileSync } from 'fs';
import * as path from 'path';
import { typedValueProblems } from '../src/modules/reports/typed-limits';
import {
  trackmanAggregates, metricTables, contentTables, removeFromContent, restoreToContent, recomputeBox, captureRowFor,
  tableForRows, BOX_GROUPS, PointConflict, MetricRow, BuildCtx, cleanRef, describeContentRef,
} from '../src/modules/player-data/player-data-build';
import { ManualEntryError, entriesOf, keepEntries, saveEntry } from '../src/modules/reports/manual-entries';
import { buildTrendPoints, sessionUploadIds } from '../src/modules/reports/trend-points';
import { Reading, Session, expandDays, findRepeats, sessionsToCompare, splitByDay } from '../src/modules/reports/sessions';
import { chartSessions } from '../src/modules/player-data/chart-sessions';
import { pushAggregates } from '../src/modules/uploads/parsers/trackman-pdf-pitches';
import { extractReportMetrics } from '../src/modules/reports/report-metrics.util';
import { defaultLiftingConfig, validateLiftingConfig, validateMetrics, LIFTING_CATALOG, mergeCatalog, humanizeMetricKey, humanizeTestCode, validatePlayerIds } from '../src/modules/lifting/lifting-catalog';

interface TestResult {
  name: string;
  pass: boolean;
  detail: string;
}

const results: TestResult[] = [];

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    results.push({ name, pass: true, detail: 'OK' });
  } catch (err: any) {
    results.push({ name, pass: false, detail: err.message });
  }
}

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}

function assertEqual<T>(actual: T, expected: T, msg: string) {
  if (actual !== expected) {
    throw new Error(`${msg}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

// ─── JWT Tests ───────────────────────────────────────────────────────────

async function jwtTests() {
  await test('signJwt returns a 3-part token', () => {
    const token = signJwt({ sub: 'u1', email: 'a@b.com', role: 'COACH', playerId: null });
    assertEqual(token.split('.').length, 3, 'JWT should have header.body.signature');
  });

  await test('verifyJwt round-trips a valid token', () => {
    const token = signJwt({ sub: 'u1', email: 'a@b.com', role: 'COACH', playerId: 'p1' });
    const payload = verifyJwt(token);
    assert(payload !== null, 'Payload should not be null');
    assertEqual(payload!.sub, 'u1', 'sub');
    assertEqual(payload!.email, 'a@b.com', 'email');
    assertEqual(payload!.role, 'COACH', 'role');
    assertEqual(payload!.playerId, 'p1', 'playerId');
    assert(typeof payload!.iat === 'number', 'iat is a number');
    assert(typeof payload!.exp === 'number', 'exp is a number');
    assert(payload!.exp > payload!.iat, 'exp > iat');
  });

  await test('verifyJwt returns null for tampered token', () => {
    const token = signJwt({ sub: 'u1', email: 'a@b.com', role: 'COACH', playerId: null });
    // Flip the role in the body and re-encode
    const [h, b, s] = token.split('.');
    const decoded = JSON.parse(Buffer.from(b.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    decoded.role = 'PLAYER';
    const tamperedBody = Buffer.from(JSON.stringify(decoded)).toString('base64')
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const tampered = `${h}.${tamperedBody}.${s}`;
    const result = verifyJwt(tampered);
    assertEqual(result, null, 'Tampered token should fail verification');
  });

  await test('verifyJwt returns null for malformed token', () => {
    assertEqual(verifyJwt(''), null, 'empty string');
    assertEqual(verifyJwt('not.a.jwt'), null, 'three dots, garbage');
    assertEqual(verifyJwt('only.two'), null, 'two parts');
  });

  await test('verifyJwt returns null for expired token', () => {
    // Manually craft a token with exp in the past
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64')
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const expired = { sub: 'u1', email: 'x', role: 'COACH', playerId: null, iat: 1, exp: 2 };
    const body = Buffer.from(JSON.stringify(expired)).toString('base64')
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    // Re-sign properly so the signature passes but exp check fails
    const crypto = require('crypto');
    const secret = process.env.JWT_SECRET || 'dev-secret-change-in-production-please-use-aws-secrets-manager';
    const sig = crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest('base64')
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const token = `${header}.${body}.${sig}`;
    assertEqual(verifyJwt(token), null, 'Expired token rejected');
  });
}

// ─── Parser Registry Tests ──────────────────────────────────────────────

async function parserRegistryTests() {
  await test('getRegisteredSources returns all 6 parsers', () => {
    const sources = getRegisteredSources();
    assertEqual(sources.length, 6, '6 parsers');
    assert(sources.includes('BLAST_MOTION'), 'has BLAST_MOTION');
    assert(sources.includes('TRACKMAN'), 'has TRACKMAN');
    assert(sources.includes('HITTRAX'), 'has HITTRAX');
    assert(sources.includes('HITTRAX_POI'), 'has HITTRAX_POI');
    assert(sources.includes('VALD'), 'has VALD');
    assert(sources.includes('FULL_SWING'), 'has FULL_SWING');
  });

  await test('HitTrax POI parser is never auto-detected (same headers as HitTrax)', () => {
    const headers = ['#', 'AB', 'Date', 'Velo', 'LA', 'Dist', 'Res', 'Type', 'Horiz. Angle', 'POI X', 'POI Y', 'POI Z'];
    const detected = detectParser(headers);
    assert(detected?.parser.source === 'HITTRAX', `detected ${detected?.parser.source}`);
  });

  await test('getParserBySource is case-insensitive', () => {
    assert(getParserBySource('BLAST_MOTION') !== null, 'BLAST_MOTION');
    assert(getParserBySource('blast_motion') !== null, 'lowercase');
    assert(getParserBySource('Blast_Motion') !== null, 'mixed case');
    assertEqual(getParserBySource('UNKNOWN_VENDOR'), null, 'unknown returns null');
  });

  await test('detectParser identifies Blast Motion CSV', () => {
    const headers = ['Player Name', 'Date', 'Bat Speed (mph)', 'Attack Angle (deg)', 'Time to Contact (s)', 'On Plane Efficiency (%)'];
    const result = detectParser(headers);
    assert(result !== null, 'Should detect a parser');
    assertEqual(result!.parser.source, 'BLAST_MOTION', 'detected source');
    assert(result!.confidence >= 0.3, 'confidence above threshold');
  });

  await test('detectParser returns null for unknown CSV', () => {
    const headers = ['col1', 'col2', 'col3'];
    const result = detectParser(headers);
    assertEqual(result, null, 'No parser detected');
  });
}

// ─── Blast Motion Parser Tests ──────────────────────────────────────────

async function blastParserTests() {
  await test('Blast parser extracts metrics from a valid row', () => {
    const parser = new BlastMotionParser();
    const rows = [
      {
        'Player Name': 'John Smith',
        'Date': '2026-04-01',
        'Bat Speed (mph)': '72.5',
        'Attack Angle (deg)': '12.3',
      },
    ];
    const result = parser.parse(rows, new Date('2026-04-01'));
    assertEqual(result.totalRows, 1, 'totalRows');
    assertEqual(result.errors.length, 0, 'no errors');
    /* Bat Speed expands into TWO session-summary metrics
       (`max_bat_speed` AND `avg_bat_speed`) — see parser comment
       "Bat speed produces both max_bat_speed (top swing) and
       avg_bat_speed (mean across every swing)". Attack Angle emits
       one metric. So a row with Bat Speed + Attack Angle = 3 emits. */
    assertEqual(result.success.length, 3, '3 metrics extracted (max+avg bat speed, attack angle)');
    const maxBatSpeed = result.success.find(m => m.metricType === 'max_bat_speed');
    assert(maxBatSpeed !== undefined, 'max bat speed metric exists');
    assertEqual(maxBatSpeed!.value, 72.5, 'max bat speed value');
    assertEqual(maxBatSpeed!.unit, 'mph', 'max bat speed unit');
    assertEqual(maxBatSpeed!.playerName, 'John Smith', 'player name');
    const avgBatSpeed = result.success.find(m => m.metricType === 'avg_bat_speed');
    assert(avgBatSpeed !== undefined, 'avg bat speed metric exists');
    assertEqual(avgBatSpeed!.value, 72.5, 'avg bat speed value (single-row mean = the value itself)');
    const attackAngle = result.success.find(m => m.metricType === 'attack_angle');
    assert(attackAngle !== undefined, 'attack angle metric exists');
    assertEqual(attackAngle!.value, 12.3, 'attack angle value');
  });

  await test('Blast parser falls back to placeholder name for rows with no player name', () => {
    /* The current Blast parser is "session-summary first": it pools
       every numeric reading across every row into per-metric buckets
       and emits ONE summary metric per bucket at the end. When no
       row provides a player name, the parser falls back to the
       sentinel `_blast_upload_` (a placeholder the upload service
       later resolves to the report's `playerId`). It does NOT
       error out — the session is still valuable even when the CSV
       header didn't carry a name. This test pins that behavior. */
    const parser = new BlastMotionParser();
    const rows = [
      { 'Player Name': '', 'Bat Speed (mph)': '70.0' },
    ];
    const result = parser.parse(rows, new Date());
    assertEqual(result.errors.length, 0, 'no errors for missing player name');
    /* Bat Speed → 2 metrics (max + avg). */
    assertEqual(result.success.length, 2, 'both max_bat_speed + avg_bat_speed emitted');
    assertEqual(result.success[0].playerName, '_blast_upload_', 'placeholder name used');
  });

  await test('Blast parser skips non-numeric values', () => {
    const parser = new BlastMotionParser();
    const rows = [
      { 'Player Name': 'X', 'Bat Speed (mph)': 'not-a-number', 'Attack Angle (deg)': '10' },
    ];
    const result = parser.parse(rows, new Date());
    assertEqual(result.success.length, 1, 'only the numeric metric extracted');
    assertEqual(result.success[0].metricType, 'attack_angle', 'kept the valid one');
  });

  await test('Blast parser detectConfidence recognizes its own headers', () => {
    const parser = new BlastMotionParser();
    const headers = ['Player Name', 'Bat Speed (mph)', 'Attack Angle (deg)', 'On Plane Efficiency (%)'];
    const conf = parser.detectConfidence(headers);
    assert(conf >= 0.3, `expected >= 0.3, got ${conf}`);
  });

  await test('Blast parser detectConfidence rejects unrelated headers', () => {
    const parser = new BlastMotionParser();
    const conf = parser.detectConfidence(['name', 'age', 'email']);
    assertEqual(conf, 0, 'zero confidence for unrelated headers');
  });
}

// ─── Trackman Parser Tests ──────────────────────────────────────────────

async function trackmanParserTests() {
  await test('Trackman parser is registered', () => {
    const p = getParserBySource('TRACKMAN');
    assert(p !== null, 'Trackman registered');
    assert(p instanceof TrackmanParser, 'correct class');
  });

  await test('Trackman detectConfidence rejects unrelated headers', () => {
    const parser = new TrackmanParser();
    assertEqual(parser.detectConfidence(['unrelated', 'columns']), 0, 'zero confidence');
  });
}

// ─── HitTrax Parser Tests ───────────────────────────────────────────────

/* Two rows from a real HitTrax export (Cole Miller, 2026-11-03): a single
   (Strike Zone 8) and a take (Velo 0, no contact). */
const HITTRAX_ROWS: Record<string, string>[] = [
  { '#': '2', 'Date': '11/3/2026 19:33:21.413', 'Strike Zone': '8', 'Velo': '92.4', 'LA': '2.3', 'Dist': '72', 'Res': '1B-8', 'Type': 'GB',
    'Horiz. Angle': '10', 'POI X': '0.54', 'POI Y': '24.14', 'POI Z': '26.06', 'Spray Chart X': '12.4', 'Spray Chart Z': '73.6', 'Batting': 'Right' },
  { '#': '3', 'Date': '11/3/2026 19:33:29.024', 'Strike Zone': '7', 'Velo': '0', 'LA': '0', 'Dist': '0', 'Res': '', 'Type': '',
    'Horiz. Angle': '0', 'POI X': '0', 'POI Y': '0', 'POI Z': '0', 'Spray Chart X': '0', 'Spray Chart Z': '0', 'Batting': 'Right' },
];

async function hittraxParserTests() {
  await test('HitTrax parser is registered', () => {
    const p = getParserBySource('HITTRAX');
    assert(p !== null, 'HitTrax registered');
    assert(p instanceof HitTraxParser, 'correct class');
  });

  await test('HitTrax upload also saves Point of Impact (POI Z - 17)', () => {
    const out = new HitTraxParser().parse(HITTRAX_ROWS, new Date('2026-11-03'));
    const poi = out.success.filter((m) => m.metricType === 'poi_depth');
    assertEqual(poi.length, 1, 'one contact -> one POI point (the take is skipped)');
    assertEqual(poi[0].value, 9.06, 'depth in front of the plate');
    assertEqual(poi[0].rawData.x, 0.54, 'side to side');
    assertEqual(poi[0].rawData.res, '1B-8', 'result kept for the chart');
    const ev = out.success.find((m) => m.metricType === 'max_exit_velo');
    assertEqual(ev?.recordedAt.getTime(), poi[0].recordedAt.getTime(), 'shares the swing stamp');
  });

  await test('HitTrax POI card and HitTrax card read a swing identically', () => {
    const a = new HitTraxParser().parse(HITTRAX_ROWS, new Date('2026-11-03')).success.find((m) => m.metricType === 'poi_depth')!;
    const b = new HitTraxPoiParser().parse(HITTRAX_ROWS, new Date('2026-11-03')).success[0];
    assertEqual(JSON.stringify([a.value, a.rawData, a.recordedAt.getTime()]), JSON.stringify([b.value, b.rawData, b.recordedAt.getTime()]), 'same reading');
  });

  await test('HitTrax contact point that cannot be real is dropped, the swing is kept', () => {
    /* Real row from a 2026-12-10 export: POI Z -121.85 (139" behind the
       plate) with the ball 25" below the ground; EV / LA / Dist are fine. */
    const bad = { ...HITTRAX_ROWS[0], 'Velo': '82.1', 'LA': '23.3', 'Dist': '274', 'Res': 'F8', 'POI X': '-4.31', 'POI Y': '-25.11', 'POI Z': '-121.85' };
    for (const parser of [new HitTraxParser(), new HitTraxPoiParser()]) {
      const out = parser.parse([bad], new Date('2026-12-10'));
      assert(!out.success.some((m) => m.metricType === 'poi_depth'), `${parser.source}: no POI point`);
    }
    const kept = new HitTraxParser().parse([bad], new Date('2026-12-10')).success;
    assertEqual(kept.find((m) => m.metricType === 'max_exit_velo')?.value, 82.1, 'exit velo still saved');
    assert(isPossiblePoi(9.06, 0.54, 24.14), 'a normal contact passes');
    assert(!isPossiblePoi(-5500, 0, 20), '5,500" behind the plate fails');
    assert(!isPossiblePoi(10, 0, -25), 'below the ground fails');
    assert(!isPossiblePoi(10, 80, 20), 'far off to the side fails');
  });

  await test('HitTrax export without POI columns still parses (no POI points)', () => {
    const rows = HITTRAX_ROWS.map(({ ['POI X']: _x, ['POI Y']: _y, ['POI Z']: _z, ...rest }) => rest);
    const out = new HitTraxParser().parse(rows, new Date('2026-11-03'));
    assert(out.success.some((m) => m.metricType === 'max_exit_velo'), 'batted ball kept');
    assert(!out.success.some((m) => m.metricType === 'poi_depth'), 'no POI');
  });
}

async function sendLimiterTests() {
  await test('reset emails: one a minute per address', () => {
    const lim = new SendLimiter(60_000, 5);
    assert(lim.allow('a@x.com', 0), 'first send');
    assert(!lim.allow('a@x.com', 30_000), 'blocked inside the minute');
    assert(lim.allow('b@x.com', 30_000), 'other addresses unaffected');
    assert(lim.allow('a@x.com', 61_000), 'allowed after a minute');
  });

  await test('reset emails: five a day per address', () => {
    const lim = new SendLimiter(60_000, 5);
    for (let i = 0; i < 5; i++) assert(lim.allow('a@x.com', i * 120_000), `send ${i + 1}`);
    assert(!lim.allow('a@x.com', 6 * 120_000), 'sixth refused');
    assert(lim.allow('a@x.com', 24 * 60 * 60 * 1000 + 1), 'allowed again a day after the first');
  });
}

// ─── assertPlayerOwnership Tests ────────────────────────────────────────
// Pure-function tests for the ownership gate that protects every player-
// scoped GET endpoint. If anyone refactors and forgets the call, these
// catch the regression without needing a live server.

function mockReq(role: 'COACH' | 'PLAYER', playerId: string | null): AuthenticatedRequest {
  return {
    user: {
      sub: 'user-1',
      email: 'a@b.com',
      role,
      playerId,
      iat: 0,
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
  } as any;
}

function expectThrows(fn: () => void, msg: string) {
  let threw = false;
  try { fn(); } catch { threw = true; }
  if (!threw) throw new Error(`Expected to throw: ${msg}`);
}

async function ownershipTests() {
  await test('coach can access any player', () => {
    assertPlayerOwnership(mockReq('COACH', null), 'player-anything');
    assertPlayerOwnership(mockReq('COACH', 'their-own-link'), 'player-different');
  });

  await test('player can access their own playerId', () => {
    assertPlayerOwnership(mockReq('PLAYER', 'p-mine'), 'p-mine');
  });

  await test('player blocked from another player\'s id', () => {
    expectThrows(
      () => assertPlayerOwnership(mockReq('PLAYER', 'p-mine'), 'p-someone-else'),
      'cross-player access',
    );
  });

  await test('player without linked playerId is blocked even from a matching id', () => {
    // playerId === null on the JWT means the user role is PLAYER but no
    // Player record was linked. Should never pass — falsy guard catches
    // null === null lookalikes.
    expectThrows(
      () => assertPlayerOwnership(mockReq('PLAYER', null), 'any-id'),
      'unlinked player',
    );
  });

  await test('missing user object throws unauthorized', () => {
    expectThrows(
      () => assertPlayerOwnership({} as any, 'any-id'),
      'no user on request',
    );
  });
}


// ─── MOVE Catching Sensor sessions ─────────────────────────────────────

/* Trimmed copy of the first real test delivery (2026-11-13). */
function moveFixture(over: Record<string, unknown> = {}) {
  const c = (n: number, extra: Record<string, unknown> = {}) => ({
    catchId: `c_${n}`, number: n, withdrawn: false, contactAt: `2026-11-14T02:43:1${n}.000Z`,
    metrics: { gloveSpeedMph: 8 + n / 10, timeToStickSec: 0.2 - n / 100, junk: 'x' },
    reach: false,
    files: { video: { url: `https://example.test/v${n}`, contentType: 'video/quicktime', bytes: 100, expiresAt: '2026-11-21T03:08:06.630Z' } },
    ...extra,
  });
  return {
    schema: 'move.session.v1',
    sessionId: 'move_abc_r1', baseSessionId: 'move_abc', revision: 1,
    player: { externalId: 'DEFINED-TEST-1', moveId: 'MoveUser1' },
    session: { moveSessionId: '20261113_204311', firstCatchAt: '2026-11-14T02:43:11.680Z', lastCatchAt: '2026-11-14T02:43:40.566Z', catchCount: 2 },
    catches: [c(1), c(2, { withdrawn: true })],
    ...over,
  };
}

async function moveSessionTests() {
  await test('MOVE: reads a session, keeps numeric metrics only', () => {
    const s = parseMoveSession(moveFixture());
    assertEqual(s.baseSessionId, 'move_abc', 'base id');
    assertEqual(s.revision, 1, 'revision');
    assertEqual(s.externalId, 'DEFINED-TEST-1', 'externalId');
    assertEqual(s.catches.length, 2, 'catch count');
    assertEqual(s.catches[1].withdrawn, true, 'withdrawn kept');
    assert(!('junk' in s.catches[0].metrics), 'non-numeric metric dropped');
    assertEqual(s.catches[0].video?.url, 'https://example.test/v1', 'video url');
  });

  await test('MOVE: rejects other schemas and missing athlete', () => {
    expectThrows(() => parseMoveSession(moveFixture({ schema: 'other.v1' })), 'schema');
    expectThrows(() => parseMoveSession(moveFixture({ player: {} })), 'no athlete');
    expectThrows(() => parseMoveSession(moveFixture({ catches: 'nope' })), 'no catches');
  });

  await test('MOVE: non-https file links are ignored', () => {
    const s = parseMoveSession(moveFixture({ catches: [{ catchId: 'x', metrics: {}, files: { video: { url: 'http://insecure.test/v' } } }] }));
    assertEqual(s.catches[0].video, null, 'http dropped');
  });

  await test('MOVE: local date + offset come from the device session name', () => {
    const d = sessionLocalDay(parseMoveSession(moveFixture()));
    assertEqual(d.date, '2026-11-13', 'evening session stays on the 13th, not UTC 14th');
    assertEqual(d.offsetMinutes, -360, 'UTC-6');
    assertEqual(localDate(new Date('2026-11-14T05:59:00Z'), d), '2026-11-13', 'still the 13th locally');
    assertEqual(localDate(new Date('2026-11-14T06:01:00Z'), d), '2026-11-14', 'midnight local');
  });

  await test('MOVE: without a session name the time zone decides the date', () => {
    const d = sessionLocalDay({ moveSessionId: null, firstCatchAt: '2026-11-14T02:43:11.680Z' }, 'America/Chicago');
    assertEqual(d.date, '2026-11-13', 'Chicago date');
  });

  await test('MOVE: a newer revision replaces, an older one is refused', () => {
    const r1 = parseMoveSession(moveFixture());
    const r2 = parseMoveSession(moveFixture({ sessionId: 'move_abc_r2', revision: 2 }));
    const first = mergeMoveSession(undefined, r1, 'd1')!;
    const second = mergeMoveSession(first, r2, 'd2')!;
    assertEqual(second.sessions.length, 1, 'one session per base id');
    assertEqual(second.sessions[0].revision, 2, 'r2 kept');
    assertEqual(mergeMoveSession(second, r1, 'd3'), null, 'older revision refused');
    const other = parseMoveSession(moveFixture({ sessionId: 'move_xyz_r1', baseSessionId: 'move_xyz' }));
    assertEqual(mergeMoveSession(second, other, 'd4')!.sessions.length, 2, 'different sessions both kept');
  });

  await test('MOVE: only MOVE file links are ever fetched', () => {
    assert(isMoveFileUrl('https://us-central1-move-catching-sensor.cloudfunctions.net/orgFile/abc'), 'MOVE host ok');
    assert(!isMoveFileUrl('http://us-central1-move-catching-sensor.cloudfunctions.net/orgFile/abc'), 'http refused');
    assert(!isMoveFileUrl('https://evil.test/move-catching-sensor.cloudfunctions.net'), 'other host refused');
    assert(!isMoveFileUrl('https://x.cloudfunctions.net.evil.test/a'), 'look-alike refused');
    assert(!isMoveFileUrl('https://169.254.169.254/latest'), 'metadata IP refused');
  });

  await test('MOVE: 3D path files are checked and trimmed', () => {
    const p = parseMovePath({ v: 6, ta: 1, contact: 2, stick: 3, t: [0, 0.1, 0.2, 0.3],
      p: [[0, 0.765, 0.482], [0.01, 0.7, 0.5], [0.02, 0.9, 0.3], [0.123456789, 1, 0.2]],
      q: [[0, 0, 0, 1], [0, 0, 0, 1], [0, 0, 0, 1], [0, 0, 0, 1]], sm: { t: [], m: [] } });
    assertEqual(p.contact, 2, 'contact index');
    assertEqual(p.p[3][0], 0.1235, 'rounded to 0.1 mm');
    assert(!('sm' in p), 'extra blocks dropped');
    const clamped = parseMovePath({ t: [0, 1], p: [[0, 0, 0], [1, 1, 1]], ta: 9, contact: -1, stick: 'x' });
    assertEqual(clamped.stick, 1, 'bad stick -> last sample');
    assert(clamped.ta <= clamped.contact && clamped.contact <= clamped.stick, 'markers in order');
    expectThrows(() => parseMovePath({ t: [0, 1], p: [[0, 0, 0]] }), 'length mismatch');
    expectThrows(() => parseMovePath({ t: [0, 1], p: [[0, 0], [1, 1]] }), 'not 3D');
    expectThrows(() => parseMovePath(null), 'not an object');
  });

  await test('MOVE: only untouched auto-made reports count as MOVE-only', () => {
    const base = { title: 'MOVE Session', notes: null, videoIds: null };
    assert(isMoveOnly({ ...base, content: JSON.stringify({ moveReceiving: { sessions: [] } }) }), 'plain MOVE report');
    assert(!isMoveOnly({ ...base, content: JSON.stringify({ moveReceiving: {}, catchingAssessment: {} }) }), 'coach data added');
    assert(!isMoveOnly({ ...base, notes: 'note', content: JSON.stringify({ moveReceiving: {} }) }), 'notes added');
    assert(!isMoveOnly({ ...base, videoIds: 'v1', content: JSON.stringify({ moveReceiving: {} }) }), 'video added');
    assert(!isMoveOnly({ ...base, title: 'Nov bullpen', content: JSON.stringify({ moveReceiving: {} }) }), 'renamed by a coach');
    assert(!isMoveOnly({ ...base, content: 'not json' }), 'unreadable content kept');
  });

  await test('MOVE: sessions join the coach report, never a MOVE-only one', () => {
    const day = { date: '2026-11-14', offsetMinutes: -360, tz: null };
    const r = (id: string, iso: string, moveOnly = false) => ({
      id, createdAt: new Date(iso), title: moveOnly ? 'MOVE Session' : 'Catching', notes: null, videoIds: null,
      content: JSON.stringify(moveOnly ? { moveReceiving: {} } : { catchingAssessment: {} }),
    });
    const sameDay = r('same', '2026-11-14T18:00:00Z');
    const moveOnlySameDay = r('mo', '2026-11-14T17:00:00Z', true);
    const older = r('older', '2026-11-01T18:00:00Z');
    const newer = r('newer', '2026-11-20T18:00:00Z');
    assertEqual(pickReportForDay([moveOnlySameDay, sameDay, older], day)?.id, 'same', 'coach report that day');
    assertEqual(pickReportForDay([moveOnlySameDay, older], day)?.id, 'older', 'latest coach report before, not the MOVE-only one');
    assertEqual(pickReportForDay([newer, older], day)?.id, 'older', 'on-or-before beats a later report');
    assertEqual(pickReportForDay([newer], day)?.id, 'newer', 'only a later coach report: use it');
    assertEqual(pickReportForDay([moveOnlySameDay], day)?.id, 'mo', 'no coach report: the MOVE one');
    assertEqual(pickReportForDay([], day), null, 'nothing: caller creates one');
  });
}


// ─── Lifting Dashboard layout ───────────────────────────────────────────

async function liftingTests() {
  await test('Lifting: default layout is valid and matches the strength coach list', () => {
    const d = defaultLiftingConfig();
    const v = validateLiftingConfig(d);
    assertEqual(v.bubbles.map((b) => b.title).join(','), 'Body Weight,CMJ,SJ,Single Leg Jump,Plyo Push-up,Push-up,Grip Strength,IR (Standing),ER (Standing),IR (90/90),ER (90/90),6 lb Med Ball', 'bubble order');
    assertEqual(v.bubbles[1].kpis.length, 4, 'CMJ has 4 KPIs');
    assertEqual(v.bubbles[1].kpis[0].metric, 'JUMP_HEIGHT_INCHES_IMP_MOM', 'CMJ jump height = Imp-Mom inches');
    assertEqual(v.bubbles[1].kpis[3].metric, 'PEAK_TAKEOFF_FORCE_ASYM', 'asymmetry = takeoff peak force');
    const ratio = v.bubbles.find((b) => b.id === 'er-9090')!.kpis.find((k) => k.ratio);
    assert(!!ratio && ratio.ratio!.den.test === 'IR_9090' && ratio.ratio!.num.metric === 'PEAK_FORCE_LEFT', 'ER:IR ratio uses the same position + arm');
    for (const b of v.bubbles) {
      const cat = LIFTING_CATALOG.find((t) => t.code === b.test);
      assert(!!cat, `catalog has ${b.test}`);
      for (const k of b.kpis) if (k.metric) assert(cat!.metrics.some((m) => m.key === k.metric), `${b.test}.${k.metric} in catalog`);
    }
  });

  await test('Lifting: layout edits are checked', () => {
    expectThrows(() => validateLiftingConfig({ bubbles: 'x' }), 'no list');
    expectThrows(() => validateLiftingConfig({ bubbles: [{ title: '', test: 'CMJ', kpis: [{ label: 'a', metric: 'x' }] }] }), 'no name');
    expectThrows(() => validateLiftingConfig({ bubbles: [{ title: 'A', test: 'cm j!', kpis: [{ label: 'a', metric: 'x' }] }] }), 'bad test');
    expectThrows(() => validateLiftingConfig({ bubbles: [{ title: 'A', test: 'CMJ', kpis: [] }] }), 'no boxes');
    expectThrows(() => validateLiftingConfig({ bubbles: [{ title: 'A', test: 'CMJ', kpis: [{ label: 'a', metric: '1bad' }] }] }), 'bad metric');
    const ok = validateLiftingConfig({ bubbles: [{ title: ' Jump ', test: 'cmj', kpis: [{ label: 'JH', metric: 'jumpHeight', digits: 9, factor: -1, better: 'up' }] }] });
    assertEqual(ok.bubbles[0].test, 'CMJ', 'test code upper-cased');
    assertEqual(ok.bubbles[0].title, 'Jump', 'name trimmed');
    assertEqual(ok.bubbles[0].kpis[0].digits, 1, 'bad digits -> 1');
    assertEqual(ok.bubbles[0].kpis[0].factor, 1, 'bad factor -> 1');
    assertEqual(ok.bubbles[0].kpis[0].better, null, 'bad direction -> none');
  });

  await test('Lifting: anything saved results hold can be picked', () => {
    for (const t of LIFTING_CATALOG) {
      assertEqual(new Set(t.metrics.map((m) => m.key)).size, t.metrics.length, `${t.code} has no duplicate keys`);
    }
    const seen = new Map<string, Set<string>>([
      ['CMJ', new Set(['jumpHeight', 'lowerLimbStiffnessX'])],
      ['ISO_SQUAT', new Set(['peakForce', 'rfd0to100msLeft'])],
    ]);
    const merged = mergeCatalog(LIFTING_CATALOG, seen);
    const cmj = merged.find((t) => t.code === 'CMJ')!;
    assertEqual(cmj.metrics.filter((m) => m.key === 'jumpHeight').length, 1, 'known metric not repeated');
    assertEqual(cmj.metrics[cmj.metrics.length - 1].key, 'lowerLimbStiffnessX', 'new metric added at the end');
    const iso = merged.find((t) => t.code === 'ISO_SQUAT')!;
    assertEqual(iso.label, 'Iso Squat', 'new test named');
    assertEqual(iso.source, 'other', 'new test marked other');
    assertEqual(LIFTING_CATALOG.find((t) => t.code === 'CMJ')!.metrics.some((m) => m.key === 'lowerLimbStiffnessX'), false, 'base catalog untouched');
    assertEqual(humanizeMetricKey('eccentricBrakingRfdLeft'), 'Eccentric Braking RFD (Left)', 'side + acronym');
    assertEqual(humanizeMetricKey('peakPowerAsym'), 'Peak Power Asymmetry', 'asymmetry');
    assertEqual(humanizeMetricKey('rfd0to100ms'), 'RFD 0 to 100 ms', 'digits split');
    assertEqual(humanizeTestCode('SHOULDER_IR'), 'Shoulder IR', 'test code');
  });

  await test('Lifting: many-athlete changes need a clean list', () => {
    assertEqual(validatePlayerIds([' a1 ', 'a1', 'b-2', 7]).join(','), 'a1,b-2', 'trimmed, de-duplicated, non-strings dropped');
    expectThrows(() => validatePlayerIds([]), 'empty');
    expectThrows(() => validatePlayerIds('a1'), 'not a list');
    expectThrows(() => validatePlayerIds(['a b']), 'bad id');
    expectThrows(() => validatePlayerIds(Array.from({ length: 301 }, (_, i) => `p${i}`)), 'too many');
  });

  await test('Lifting: typed results need real numbers', () => {
    assertEqual(JSON.stringify(validateMetrics({ velocity: '62.5', blank: '' })), '{"velocity":62.5}', 'string number kept, blank skipped');
    expectThrows(() => validateMetrics({}), 'nothing entered');
    expectThrows(() => validateMetrics({ velocity: 'fast' }), 'not a number');
    expectThrows(() => validateMetrics({ 'bad key': 1 }), 'bad key');
  });
}

// ─── Bunny 1080p renditions ─────────────────────────────────────────────

async function renditionTests() {
  await test('Renditions: only a finished encode with 1080p moves up', () => {
    assertEqual(decideRendition(null).state, 'pending', 'no info yet');
    assertEqual(decideRendition({ status: 3, encodeProgress: 60 }).state, 'pending', 'transcoding');
    assertEqual(decideRendition({ status: 5 }).state, 'failed', 'encode error');
    const order = (d: ReturnType<typeof decideRendition>) => (d.state === 'ready' ? d.candidates.join(',') : d.state);
    assertEqual(order(decideRendition({ status: 4, availableResolutions: '240p,360p,480p,720p,1080p' })), '1080p,720p,480p,360p,240p', 'best first');
    assertEqual(order(decideRendition({ status: 4, availableResolutions: '240p,360p,720p' })), '720p,360p,240p', '720p source: 720p first');
    assertEqual(order(decideRendition({ status: 4, availableResolutions: '240p,360p' })), '360p,240p', 'small source: no 720p at all');
    assertEqual(order(decideRendition({ status: 8, encodeProgress: 100, availableResolutions: '720p, 1080P' })), '1080p,720p', 'done by progress, case/space tolerant');
  });

  await test('Renditions: link rewrite + detection', () => {
    const u = 'https://vz-abc.b-cdn.net/11111111-2222-3333-4444-555555555555/play_720p.mp4';
    assertEqual(withRendition(u, '1080p'), 'https://vz-abc.b-cdn.net/11111111-2222-3333-4444-555555555555/play_1080p.mp4', '720 -> 1080');
    assertEqual(withRendition(u, '360p').endsWith('/play_360p.mp4'), true, '720 -> 360');
    assert(isPlay720(u), 'detects 720p');
    assert(!isPlay720(withRendition(u, '1080p')), '1080p is not 720p');
    assertEqual(describeSource({ width: 1080, height: 1920, framerate: 29.97 }), '1080x1920 @ 29.97fps', 'source text');
  });
}

// ─── VALD import ────────────────────────────────────────────────────────

async function valdTests() {
  const defs = new Map<string, any>([
    ['JUMP_HEIGHT_INCHES_IMP_MOM', { resultIdString: 'JUMP_HEIGHT_INCHES_IMP_MOM', resultName: 'Jump Height (Imp-Mom) in Inches', resultUnitName: 'in', numberOfDecimalPlaces: 1, trendDirection: 'Positive' }],
    ['CONTRACTION_TIME', { resultIdString: 'CONTRACTION_TIME', resultName: 'Contraction Time', resultUnitName: 'ms', numberOfDecimalPlaces: 0, trendDirection: 'Negative' }],
    ['PEAK_TAKEOFF_FORCE', { resultIdString: 'PEAK_TAKEOFF_FORCE', resultName: 'Takeoff Peak Force', resultUnitName: 'N', numberOfDecimalPlaces: 0, trendDirection: 'Positive' }],
  ]);
  const r = (result: string, value: number, limb = 'Trial') => ({ value, limb, definition: { result } });

  await test('VALD: a session keeps its best and average per result', () => {
    const { metrics, meta } = aggregateForceDecks([
      { limb: 'Trial', results: [r('JUMP_HEIGHT_INCHES_IMP_MOM', 16), r('CONTRACTION_TIME', 0.8), r('PEAK_TAKEOFF_FORCE', 1.5, 'Asym')] },
      { limb: 'Trial', results: [r('JUMP_HEIGHT_INCHES_IMP_MOM', 18), r('CONTRACTION_TIME', 0.7), r('PEAK_TAKEOFF_FORCE', -0.5, 'Asym')] },
    ], defs);
    assertEqual(metrics.JUMP_HEIGHT_INCHES_IMP_MOM, 18, 'best jump = highest');
    assertEqual(metrics['JUMP_HEIGHT_INCHES_IMP_MOM' + AVG_SUFFIX], 17, 'average jump');
    assertEqual(metrics.CONTRACTION_TIME, 700, 'lower-is-better result: best = lowest');
    assertEqual(metrics.PEAK_TAKEOFF_FORCE_ASYM, -0.5, 'asymmetry best = closest to 0');
    assertEqual(meta.PEAK_TAKEOFF_FORCE_ASYM.unit, '%', 'asymmetry in %');
    assertEqual(meta.JUMP_HEIGHT_INCHES_IMP_MOM.unit, 'in', 'VALD unit kept');
    assertEqual(meta.CONTRACTION_TIME.better, 'low', 'VALD direction kept');
  });

  await test('VALD: values put into the unit VALD names (ms, lbs, RSI)', () => {
    const d = new Map<string, any>([
      ['CONTRACTION_TIME', { resultIdString: 'CONTRACTION_TIME', resultName: 'Contraction Time', resultUnitName: 'ms', numberOfDecimalPlaces: 0, trendDirection: 'Negative' }],
      ['BODY_WEIGHT_LBS', { resultIdString: 'BODY_WEIGHT_LBS', resultName: 'Bodyweight in Pounds', resultUnitName: 'lbs', numberOfDecimalPlaces: 1, trendDirection: null }],
      ['RSI_MODIFIED', { resultIdString: 'RSI_MODIFIED', resultName: 'RSI-modified', resultUnitName: 'm/s', numberOfDecimalPlaces: 2, trendDirection: 'Positive' }],
      ['TAKEOFF_VELOCITY', { resultIdString: 'TAKEOFF_VELOCITY', resultName: 'Takeoff Velocity', resultUnitName: 'm/s', numberOfDecimalPlaces: 2, trendDirection: 'Positive' }],
    ]);
    const { metrics } = aggregateForceDecks([{ limb: 'Trial', results: [r('CONTRACTION_TIME', 0.806), r('BODY_WEIGHT_LBS', 66.1), r('RSI_MODIFIED', 67.5), r('TAKEOFF_VELOCITY', 2.9), r('CONTRACTION_TIME', 3.2, 'Asym')] }], d);
    assertEqual(metrics.CONTRACTION_TIME, 806, 'seconds -> ms');
    assertEqual(Math.round(metrics.BODY_WEIGHT_LBS), 146, 'kg -> lb');
    assertEqual(metrics.RSI_MODIFIED, 0.675, 'RSI cm/s -> m/s');
    assertEqual(metrics.TAKEOFF_VELOCITY, 2.9, 'a real m/s value left alone');
    assertEqual(metrics.CONTRACTION_TIME_ASYM, 3.2, 'asymmetry % left alone');
  });

  await test('VALD: single-leg trials split by leg', () => {
    const { metrics } = aggregateForceDecks([
      { limb: 'Left', results: [r('JUMP_HEIGHT_INCHES_IMP_MOM', 8)] },
      { limb: 'Right', results: [r('JUMP_HEIGHT_INCHES_IMP_MOM', 7)] },
      { limb: 'Right', results: [r('JUMP_HEIGHT_INCHES_IMP_MOM', 9)] },
    ], defs);
    assertEqual(metrics.JUMP_HEIGHT_INCHES_IMP_MOM_LEFT, 8, 'left leg');
    assertEqual(metrics.JUMP_HEIGHT_INCHES_IMP_MOM_RIGHT, 9, 'right leg best');
    assertEqual(metrics['JUMP_HEIGHT_INCHES_IMP_MOM_RIGHT' + AVG_SUFFIX], 8, 'right leg average');
    assert(!('JUMP_HEIGHT_INCHES_IMP_MOM' in metrics), 'no both-legs value');
  });

  await test('VALD: DynaMo positions, sides and skipped zeros', () => {
    assertEqual(dynamoTestCode({ movement: 'InternalRotation', position: 'StandingElbow90Degrees' }), 'IR_STANDING', 'IR standing');
    assertEqual(dynamoTestCode({ movement: 'InternalRotation', position: 'SupineElbow90Degrees90DegreeShoulderAbduction' }), 'IR_9090', 'IR 90/90 supine');
    assertEqual(dynamoTestCode({ movement: 'ExternalRotation', position: 'SeatedElbow90Degrees90DegreeShoulderAbduction' }), 'ER_9090', 'ER 90/90 seated');
    assertEqual(dynamoTestCode({ movement: 'ExternalRotation', position: 'SeatedElbow90Degrees90DegreeShoulderAbduction', testCategory: 'RangeofMotion' }), 'ER_9090_ROM', 'ROM test');
    assertEqual(dynamoTestCode({ movement: 'GripSqueeze', position: 'p90DegreesElbowFlexion' }), 'GRIP', 'grip');
    const [g] = aggregateDynamo({
      id: 't', athleteId: 'a', movement: 'GripSqueeze', position: 'p90DegreesElbowFlexion',
      repetitionTypeSummaries: [
        { laterality: 'RightSide', maxForceNewtons: 381.9, avgForceNewtons: 377, maxRangeOfMotionDegrees: 0 },
        { laterality: 'LeftSide', maxForceNewtons: 394.4, avgForceNewtons: 377.5 },
      ],
      asymmetries: [{ movement: 'GripSqueeze', valuePercentage: -3.2 }],
    });
    assertEqual(g.metrics.PEAK_FORCE_RIGHT, 381.9, 'right best');
    assertEqual(g.metrics['PEAK_FORCE_LEFT' + AVG_SUFFIX], 377.5, 'left average');
    assertEqual(g.metrics.PEAK_FORCE_ASYM, -3.2, 'asymmetry');
    assert(!('RANGE_OF_MOTION_RIGHT' in g.metrics), 'unmeasured (0) left out');
  });

  await test('VALD: combined IR + ER test splits into IR and ER sessions', () => {
    const sessions = aggregateDynamo({
      id: 't', athleteId: 'a', testCategory: 'Strength', bodyRegion: 'Shoulder', movement: 'InternalRotationExternalRotation', position: 'StandingElbow90Degrees',
      repetitionTypeSummaries: [
        { movement: 'InternalRotation', laterality: 'LeftSide', maxForceNewtons: 207, avgForceNewtons: 206 },
        { movement: 'ExternalRotation', laterality: 'RightSide', maxForceNewtons: 123.6, avgForceNewtons: 113.6 },
        { movement: 'ExternalRotation', laterality: 'LeftSide', maxForceNewtons: 142.7, avgForceNewtons: 142.7 },
        { movement: 'InternalRotation', laterality: 'RightSide', maxForceNewtons: 240.2, avgForceNewtons: 227.7 },
      ],
      asymmetries: [{ movement: 'InternalRotation', valuePercentage: 13.8 }, { movement: 'ExternalRotation', valuePercentage: -13.4 }],
      ratios: [
        { laterality: 'RightSide', numeratorMovement: 'InternalRotation', denominatorMovement: 'ExternalRotation', value: 1.94 },
        { laterality: 'RightSide', numeratorMovement: 'ExternalRotation', denominatorMovement: 'InternalRotation', value: 0.51 },
      ],
    });
    assertEqual(sessions.map((x) => `${x.code}${x.idSuffix}`).join(','), 'IR_STANDING:IR,ER_STANDING:ER', 'two sessions');
    const [ir, er] = sessions;
    assertEqual(ir.metrics.PEAK_FORCE_RIGHT, 240.2, 'IR right = the IR rep, not ER');
    assertEqual(er.metrics.PEAK_FORCE_RIGHT, 123.6, 'ER right');
    assertEqual(er.metrics.PEAK_FORCE_LEFT, 142.7, 'ER left');
    assertEqual(ir.metrics.PEAK_FORCE_ASYM, 13.8, 'IR asymmetry');
    assertEqual(er.metrics.PEAK_FORCE_ASYM, -13.4, 'ER asymmetry');
    assertEqual(er.metrics.ER_IR_RATIO_RIGHT, 0.51, 'VALD ER:IR ratio on the ER session');
    assertEqual(ir.metrics.IR_ER_RATIO_RIGHT, 1.94, 'VALD IR:ER ratio on the IR session');
    assertEqual(ir.label, 'Shoulder IR (Standing)', 'label');
  });

  await test('VALD: flexion tests are named by body region', () => {
    assertEqual(dynamoTestCode({ bodyRegion: 'Knee', movement: 'Flexion', position: 'Seated', testCategory: 'Strength' }), 'KNEE_FLEXION_SEATED', 'knee flexion seated');
    assertEqual(dynamoTestCode({ bodyRegion: 'Knee', movement: 'Flexion', position: 'Prone', testCategory: 'Strength' }), 'KNEE_FLEXION_PRONE', 'knee flexion prone');
    assertEqual(dynamoTestCode({ bodyRegion: 'Shoulder', movement: 'Flexion', position: 'Standing', testCategory: 'RangeofMotion' }), 'SHOULDER_FLEXION_STANDING_ROM', 'shoulder flexion ROM');
    assertEqual(dynamoTestLabel('KNEE_FLEXION_SEATED'), 'Knee Flexion (Seated)', 'knee label');
    assertEqual(dynamoTestCode({ movement: 'InternalRotation', position: 'SeatedElbow90Degrees' }), 'IR_SEATED', 'IR seated (arm at side)');
    assertEqual(dynamoTestLabel('ER_SEATED'), 'Shoulder ER (Seated)', 'seated label');
    assertEqual(dynamoTestLabel('HIP_EXTENSION_PRONE', { bodyRegion: 'Hip', movement: 'Extension', position: 'Prone', testCategory: 'Strength' }), 'Hip Extension (Prone)', 'unknown test named from its fields');
  });

  await test('VALD: SmartSpeed sessions, junk velocity and weigh-ins', () => {
    const rep = (total: number, v: number, splits: number[] = [total]) => ({
      id: 'r', profileId: 'p', testDateUtc: '2026-08-27T22:14:45.785', testName: '10yd Sprint', isValid: true,
      runningSummaryFields: {
        totalTimeSeconds: total,
        velocityFields: { peakVelocityMetersPerSecond: v, meanVelocityMetersPerSecond: v },
        gateSummaryFields: { splitOne: splits[0] ?? 0, splitTwo: splits[1] ?? 0, splitThree: 0, splitFour: 0 },
      },
    });
    assertEqual(smartSpeedTestCode('10yd Sprint'), 'SS_10YD_SPRINT', 'code');
    const a = aggregateSmartSpeed([rep(0.951, 9.6), rep(0.927, 9.9), { ...rep(0.8, 11), isValid: false }]);
    assertEqual(a.metrics.TOTAL_TIME, 0.927, 'best = fastest valid rep');
    assertEqual(a.metrics['TOTAL_TIME' + AVG_SUFFIX], 0.939, 'average time');
    assertEqual(a.metrics.PEAK_VELOCITY, 9.9, 'best velocity');
    assertEqual(a.metrics.REPS, 2, 'invalid rep left out');
    assert(!('SPLIT_1' in a.metrics), 'one-split drill: no split boxes');
    const junk = aggregateSmartSpeed([rep(0.923, 99.1)]);
    assert(!('PEAK_VELOCITY' in junk.metrics), 'impossible velocity left out');
    const pa = aggregateSmartSpeed([rep(4.878, 0, [2.494, 2.384]), rep(4.93, 0, [2.623, 2.307])]);
    assertEqual(pa.metrics.SPLIT_2, 2.307, 'split 2 best');
    assert(!('PEAK_VELOCITY' in pa.metrics), 'no velocity recorded -> none');
    assertEqual(weighInLbs(81.6), 180, 'kg -> whole lb');
    assertEqual(weighInLbs(0), null, '0 = no weigh-in');
    assertEqual(weighInLbs(81.6, 'CMJ'), 180, 'jump = bodyweight');
    assertEqual(weighInLbs(28, 'PPU'), null, 'push-up weighs only the hands');
    assertEqual(localDay(new Date('2026-08-28T02:00:00Z'), 'America/Chicago'), '2026-08-27', 'evening session keeps its local day');
    assertEqual(ianaFromVald('Central Standard Time'), 'America/Chicago', 'VALD Windows time zone name');
    assertEqual(dayAtOffset('2026-06-16T01:30:00Z', -300), '2026-06-15', 'weigh-in day from the test offset');
  });

  await test('VALD: athletes match by External ID, else name + birthday', () => {
    const roster = [
      { id: 'p1', firstName: 'Mason', lastName: 'Brown', birthDate: '2009-04-02', athleteCode: null },
      { id: 'p2', firstName: 'Tyler', lastName: 'Davis', birthDate: null, athleteCode: 'TD07' },
      { id: 'p3', firstName: 'Luke', lastName: 'Garcia', birthDate: '2010-01-01', athleteCode: null },
    ];
    assertEqual(JSON.stringify(matchProfile({ profileId: 'v', givenName: ' mason ', familyName: 'BROWN', dateOfBirth: '2009-04-02T00:00:00' }, roster)), '{"playerId":"p1","by":"nameBirthday"}', 'name + birthday (case / spaces ignored)');
    assertEqual(JSON.stringify(matchProfile({ profileId: 'v', givenName: 'T', familyName: 'D', externalId: 'td07' }, roster)), '{"playerId":"p2","by":"externalId"}', 'External ID wins');
    assertEqual((matchProfile({ profileId: 'v', givenName: 'Tyler', familyName: 'Davis', dateOfBirth: '2009-01-01T00:00:00' }, roster) as any).reason, 'birthday-missing-in-app', 'app has no birthday');
    assertEqual((matchProfile({ profileId: 'v', givenName: 'Luke', familyName: 'Garcia', dateOfBirth: '2011-01-01T00:00:00' }, roster) as any).reason, 'birthday-different', 'birthday differs');
    assertEqual((matchProfile({ profileId: 'v', givenName: 'Nobody', familyName: 'Here' }, roster) as any).reason, 'no-match', 'not on the roster');
  });

  await test('VALD: filters and tags', () => {
    const f = cleanFilters({ devices: ['dynamo', 'bogus'], excludedTestTypes: ['cmj'], groupIds: ['g1', 'g1', 'bad id!'], tagIds: 'x' });
    assertEqual(f.devices.join(','), 'dynamo', 'unknown device dropped');
    assertEqual(f.excludedTestTypes.join(','), 'CMJ', 'test types upper-cased');
    assertEqual(f.groupIds.join(','), 'g1', 'de-duplicated, bad ids dropped');
    assertEqual(f.tagIds.length, 0, 'non-list ignored');
    assertEqual(cleanFilters({}).devices.join(','), 'forcedecks,dynamo,smartspeed', 'every device by default');
    assert(passesTags([], []), 'no tag filter -> passes');
    assert(!passesTags([], ['t1']), 'untagged test fails a tag filter');
    assert(passesTags([{ attributeValueId: 't1' }], ['t1', 't2']), 'any chosen tag');
  });
}

// ─── Studies ────────────────────────────────────────────────────────────

async function studiesTests() {
  await test('Studies: measure ids', () => {
    assertEqual(JSON.stringify(parseMeasureId('report:max_exit_velo')), '{"kind":"report","key":"max_exit_velo"}', 'report metric');
    assertEqual(JSON.stringify(parseMeasureId('lift:CMJ:JUMP_HEIGHT_INCHES_IMP_MOM')), '{"kind":"lift","test":"CMJ","key":"JUMP_HEIGHT_INCHES_IMP_MOM","avg":false}', 'lifting best');
    assertEqual((parseMeasureId('lift:CMJ:PEAK_TAKEOFF_POWER:avg') as any).avg, true, 'lifting average');
    assertEqual(parseMeasureId('weight')?.kind, 'weight', 'body weight');
    assertEqual((parseMeasureId('checkin:sleep') as any).field, 'sleepRating', 'check-in');
    assertEqual(parseMeasureId('lift:cmj;drop:X'), null, 'junk refused');
    assertEqual(parseMeasureId({}), null, 'non-string refused');
  });

  await test('Chart Builder: one point per day (average / max)', () => {
    const pts = [
      { date: '2026-11-01T15:00:00.000Z', value: 90 },
      { date: '2026-11-01T15:05:00.000Z', value: 100 },
      { date: '2026-11-03T15:00:00.000Z', value: 95 },
    ];
    assertEqual(aggregateDaily(pts, 'AVG').map((p) => p.value).join(','), '95,95', 'daily average');
    assertEqual(aggregateDaily(pts, 'MAX').map((p) => p.value).join(','), '100,95', 'daily max');
    assertEqual(aggregateDaily(pts, null).length, 3, 'no aggregation keeps every reading');
  });

  await test('Chart Builder: TrackMan pitch values + Data Set checks', () => {
    const raw = { pitchType: 'Fastball', relSpeed: 88.4, spinRate: '2210' };
    assertEqual(tmPitchValue(raw, 'relSpeed|Fastball'), 88.4, 'fastball velo');
    assertEqual(tmPitchValue(raw, 'relSpeed|Slider'), null, 'other pitch type left out');
    assertEqual(tmPitchValue(raw, 'spinRate|ALL'), 2210, 'all pitches, text number');
    const d = cleanDataSet({
      name: ' MLB averages ', labelColumn: 'Level',
      columns: [{ key: 'ev', name: 'Exit Velo', unit: 'mph', link: { source: 'BATTED_BALL', metricType: 'max_exit_velo' } }, { key: 'bad key!', name: 'Spin' }],
      rows: [{ label: 'MLB', values: { ev: '88.6', c1: '2,300' } }, { label: '', values: { ev: 'n/a' } }],
    });
    assertEqual(d.name, 'MLB averages', 'name trimmed');
    assertEqual(d.columns[1].key, 'c1', 'bad column key replaced');
    assertEqual(d.rows[0].values.ev, 88.6, 'number from text');
    assertEqual(d.rows[0].values.c1, 2300, 'thousands comma');
    assertEqual(d.rows[1].values.ev, null, 'not a number -> blank');
    assertEqual(d.rows[1].label, 'Row 2', 'blank group named');
    let threw = false;
    try { cleanDataSet({ name: 'x', columns: [], rows: [] }); } catch { threw = true; }
    assert(threw, 'no columns refused');
  });

  await test('Studies: data request + saved study checks', () => {
    const r = cleanDataRequest({ measures: ['weight', 'weight', 'bogus', 'report:fb_max_velo'], from: '2026-01-01', to: 'nope' });
    assertEqual(r.ids.join(','), 'weight,report:fb_max_velo', 'deduped, junk dropped');
    assertEqual(r.to, null, 'bad date ignored');
    let threw = false;
    try { cleanDataRequest({ measures: [] }); } catch { threw = true; }
    assert(threw, 'no measures -> error');
    const st = cleanStudy({ title: '  Jump vs velo ', type: 'relationship', config: { x: { id: 'weight' } }, conclusion: ' ok ' });
    assertEqual(st.title, 'Jump vs velo', 'title trimmed');
    assertEqual(st.conclusion, 'ok', 'conclusion trimmed');
    threw = false;
    try { cleanStudy({ title: 'x', type: 'pie', config: {} }); } catch { threw = true; }
    assert(threw, 'unknown type refused');
  });
}

// ─── TrackMan PDF (per-pitch table + vector charts) ──────────────────────

async function trackmanPdfTests() {
  await test('TrackMan PDF ft/in values', () => {
    assertEqual(Math.round(parseFtIn(`2'1"`)! * 1000) / 1000, 2.083, `2'1"`);
    assertEqual(parseFtIn(`6'`), 6, `6'`);
    assertEqual(Math.round(parseFtIn(`10"`)! * 1000) / 1000, 0.833, `10"`);
    assertEqual(Math.round(parseFtIn(`-1'2"`)! * 1000) / 1000, -1.167, 'negative');
    assertEqual(parseFtIn('-'), null, 'blank dash');
    assertEqual(parseFtIn('5.5'), 5.5, 'plain number');
  });
  await test('TrackMan PDF tilt values', () => {
    assertEqual(parseTilt('12:45'), '12:45', '12:45');
    assertEqual(parseTilt('1:15'), '1:15', '1:15');
    assertEqual(parseTilt('0:30'), '12:30', '0 -> 12');
    assertEqual(parseTilt('-'), null, 'blank');
  });
  await test('TrackMan PDF chart dots align to pitches by type in order', () => {
    const pitches = ['FB', 'CB', 'O', 'O', 'SL', 'O'].map(pitchType => ({ pitchType }));
    const dots = [{ pitchType: 'FB', n: 1 }, { pitchType: 'O', n: 2 }, { pitchType: 'SL', n: 3 }, { pitchType: 'O', n: 4 }];
    const a = alignDots(pitches, dots);
    assertEqual(a.map(d => (d ? d.n : 0)).join(','), '1,0,2,0,3,4', 'skips pitches the chart left out');
    const full = pitches.map((p, i) => ({ pitchType: p.pitchType, n: i }));
    assertEqual(alignDots(pitches, full).map(d => d!.n).join(','), '0,1,2,3,4,5', '1:1 when complete');
  });
  await test('TrackMan PDF per-pitch table + chart calibration', () => {
    const t = (x: number, y: number, s: string, w = 6) => ({ x, y, t: s, w, h: 7 });
    const RED = '147,4,18', GREY = '147,147,147';
    const p1: PdfPage = {
      items: [t(20, 428, 'Fastball'), t(20, 450, 'Other'), t(235, 156, 'Movement'),
        t(297, 359, '-10'), t(397, 359, '10'), t(480, 202.5, '10'), t(480, 302.5, '-10')],
      dots: [{ x: 11, y: 425.5, d: 8.8, color: RED }, { x: 11, y: 447.5, d: 8.8, color: GREY },
        { x: 325, y: 225, d: 8.8, color: RED }, { x: 420, y: 180, d: 8.8, color: GREY }],
      lines: [{ x0: 300, y0: 166, x1: 300, y1: 368, color: '224,224,224' }, { x0: 400, y0: 166, x1: 400, y1: 368, color: '224,224,224' },
        { x0: 236, y0: 200, x1: 499, y1: 200, color: '224,224,224' }, { x0: 236, y0: 300, x1: 499, y1: 300, color: '224,224,224' }],
    };
    const p2: PdfPage = {
      items: [t(62, 90, 'Pitch Speed'), t(62, 100, 'mph'), t(144, 90, 'Total spin'), t(226, 90, 'Tilt'), t(307, 90, 'I. Vert. Mov'),
        t(389, 90, 'Horz. Mov'), t(471, 90, 'Extension'), t(553, 90, 'Release Height'), t(635, 90, 'Release Side'), t(717, 90, 'Spin efficiency'),
        t(18, 116, '#1'), t(62, 116, '51.3'), t(144, 116, '1430'), t(226, 116, '12:30'), t(307, 116, '29.0'), t(389, 116, '8.1'),
        t(471, 116, `2'1"`), t(553, 116, `6'9"`), t(635, 116, `10"`), t(717, 116, '96%'),
        t(18, 138, '#2'), t(62, 138, '70.0'), t(144, 138, '-'), t(226, 138, '-'), t(307, 138, '18.7'), t(389, 138, '12.2'),
        t(471, 138, '-'), t(553, 138, `6'2"`), t(635, 138, `1'4"`), t(717, 138, '-')],
      dots: [{ x: 10, y: 113.6, d: 6.6, color: RED }, { x: 10, y: 135.6, d: 6.6, color: GREY }],
      lines: [],
    };
    const cm = buildColorMap([p1, p2]);
    assertEqual(cm[RED], 'Fastball', 'red = Fastball'); assertEqual(cm[GREY], 'Other', 'grey = Other');
    const rows = parsePitchTable([p1, p2], cm);
    assertEqual(rows.length, 2, 'two pitches');
    assertEqual(rows[0].pitchType, 'Fastball', 'row 1 type from its dot');
    assertEqual(rows[0].relSpeed, 51.3, 'speed'); assertEqual(rows[0].spinRate, 1430, 'spin'); assertEqual(rows[0].tilt, '12:30', 'tilt');
    assertEqual(rows[0].inducedVertBreak, 29, 'ivb'); assertEqual(rows[0].horzBreak, 8.1, 'hb'); assertEqual(rows[0].extension, 2.08, 'ext');
    assertEqual(rows[0].relHeight, 6.75, 'rel h'); assertEqual(rows[0].relSide, 0.83, 'rel side'); assertEqual(rows[0].spinEfficiency, 96, 'spin eff');
    assertEqual(rows[1].pitchType, 'Other', 'row 2 grey'); assertEqual(rows[1].spinRate, null, 'blank spin'); assertEqual(rows[1].extension, null, 'blank ext');
    const ch = readTrackmanCharts([p1, p2], cm);
    assertEqual(ch.movement.length, 2, 'two movement dots');
    assertEqual(ch.movement[0].x, -5, 'x calibrated'); assertEqual(ch.movement[0].y, 5, 'y calibrated');
    assertEqual(ch.movement[1].pitchType, 'Other', 'dot type');
  });
}

// ─── Runner ─────────────────────────────────────────────────────────────

async function dayStartTests() {
  console.log('-- Athlete daily upload window --');
  await test('startOfToday: academy-zone midnight (Chicago, CST)', () => {
    // 2026-11-30 15:20:05 UTC = 09:20:05 in Chicago (UTC-6) -> midnight = 06:00 UTC
    const d = startOfToday('America/Chicago', new Date('2026-11-30T15:20:05.250Z'));
    assert(d.toISOString() === '2026-11-30T06:00:00.000Z', d.toISOString());
  });
  await test('startOfToday: just after local midnight stays on the new day', () => {
    // 06:00:30 UTC = 00:00:30 Chicago
    const d = startOfToday('America/Chicago', new Date('2026-11-30T06:00:30.000Z'));
    assert(d.toISOString() === '2026-11-30T06:00:00.000Z', d.toISOString());
  });
  await test('startOfToday: late evening local is still the same local day', () => {
    // 2026-12-01 05:30 UTC = 2026-11-30 23:30 Chicago -> midnight 2026-11-30 06:00 UTC
    const d = startOfToday('America/Chicago', new Date('2026-12-01T05:30:00.000Z'));
    assert(d.toISOString() === '2026-11-30T06:00:00.000Z', d.toISOString());
  });
  await test('startOfToday: summer time (Chicago, CDT)', () => {
    const d = startOfToday('America/Chicago', new Date('2026-07-04T12:00:00.000Z'));
    assert(d.toISOString() === '2026-07-04T05:00:00.000Z', d.toISOString());
  });
  await test('startOfToday: no / bad zone = last 24 hours', () => {
    const now = new Date('2026-11-30T15:00:00.000Z');
    assert(startOfToday('', now).toISOString() === '2026-11-29T15:00:00.000Z', 'empty');
    assert(startOfToday('Not/AZone', now).toISOString() === '2026-11-29T15:00:00.000Z', 'invalid');
  });
}

async function cageTests() {
  console.log('-- Cage tablet --');
  const T = 1_800_000_000_000;
  await test('Cage: a swing between the tap and the page hearing about it goes to the tapped athlete', () => {
    // A is up; B taps at T+10s; the page hears at T+11s. Swings read at 9.0, 10.4, 10.9 all went to A.
    const mine = [{ at: T, playerId: 'A' }];
    const m = mergePicks(mine, [{ at: T + 10_000, playerId: 'B' }]);
    assertEqual(m.from, T + 10_000, 'from');
    const swings = [
      { localId: 1, at: T + 9_000, playerId: 'A' },
      { localId: 2, at: T + 10_400, playerId: 'A' },
      { localId: 3, at: T + 10_900, playerId: 'A' },
    ];
    assertEqual(JSON.stringify(movedSwings(swings, m.picks, m.from!, new Set([3]))), JSON.stringify([[2, 'B']]), 'only the later one, and not one moved by hand');
    // Hearing the same tap again changes nothing.
    assertEqual(mergePicks(m.picks, [{ at: T + 10_000, playerId: 'B' }]).from, null, 'heard once');
  });
  await test('Cage: a late tap never overrules a newer pick made on the page', () => {
    const page = [{ at: T, playerId: 'A' }, { at: T + 12_000, playerId: 'C' }];
    const m = mergePicks(page, [{ at: T + 10_000, playerId: 'B' }]);
    assertEqual(m.picks.map((p) => p.playerId).join(''), 'ABC', 'time order');
    assertEqual(athleteAt(m.picks, T + 11_000), 'B', 'between');
    assertEqual(athleteAt(m.picks, T + 12_000), 'C', 'page pick wins from then on');
    assertEqual(athleteAt(m.picks, T - 1), null, 'before anyone');
    const moved = movedSwings([{ localId: 1, at: T + 11_000, playerId: 'A' }, { localId: 2, at: T + 13_000, playerId: 'C' }], m.picks, m.from!, new Set());
    assertEqual(JSON.stringify(moved), JSON.stringify([[1, 'B']]), 'only the gap');
  });
  await test('Cage: picks stay in time order; a tap made now is always the newest', () => {
    const sel = [{ at: T, playerId: 'A' }];
    const now = addPick(sel, { at: T - 300, playerId: 'B', by: 'cage' }, true);
    assertEqual(now[1].playerId + ':' + (now[1].at - T), 'B:1', 'clock a hair behind');
    const late = addPick(sel, { at: T - 8_000, playerId: 'B', by: 'cage' }, false);
    assertEqual(late.map((s) => s.playerId).join(''), 'BA', 'resent tap keeps its own time');
    assertEqual(sel.length, 1, 'input untouched');
  });
  await test('Cage: session athletes, old captures fall back to who was picked', () => {
    const picks = [{ at: 1, playerId: 'A' }, { at: 2, playerId: null }, { at: 3, playerId: 'B' }, { at: 4, playerId: 'A' }];
    assertEqual(lineupOf(null, picks).join(), 'A,B', 'never set');
    assertEqual(lineupOf('["C","A","C"]', picks).join(), 'C,A', 'set, once each');
    assertEqual(lineupOf('[]', picks).join(), '', 'emptied on purpose');
    assertEqual(lineupOf('nonsense', picks).join(), 'A,B', 'unreadable');
  });
  await test('Cage: the tablet follows the capture being read, not a forgotten one', () => {
    const b = (o: Partial<Beat>): Beat => ({ at: T, skew: 0, sharing: false, paused: false, startedAt: T, ...o });
    const beats: [string, Beat][] = [
      ['newer-idle', b({ startedAt: T + 5 })], ['reading', b({ sharing: true })], ['closed', b({ at: T - BEAT_MS - 1, sharing: true, startedAt: T + 9 })],
    ];
    assertEqual(activeCaptures(beats, T).join(), 'reading,newer-idle', 'order');
    const live = b({ sharing: true, paused: true });
    assert(nextBeat(live, b({ at: T + 1000 })) === live, 'a second page open on it cannot overrule');
    assert(nextBeat(live, b({ at: T + 9000 })).sharing === false, 'once the reader is gone it can');
    assert(nextBeat(live, b({ at: T + 500, sharing: true })).paused === false, 'resume counts at once');
  });
  await test('Cage: name search needs two letters, best match first, a few at a time', () => {
    const people = ['Jack Ryan', 'Ryan Moss', 'Bryan Oak', 'Sam Lee'].map((name) => ({ name }));
    assertEqual(searchNames(people, 'r').length, 0, 'one letter');
    assertEqual(searchNames(people, ' RYAN ').map((p) => p.name).join(), 'Ryan Moss,Jack Ryan,Bryan Oak', 'order');
    assertEqual(searchNames(people, 'jack  r').length, 1, 'full name, extra space');
    const marks = [{ name: "Pat O'Brien" }, { name: 'José Núñez' }, { name: 'Sam O’Neil' }, { name: 'A.J. Lane' }];
    for (const [typed, want] of [['obrien', "Pat O'Brien"], ["o'br", "Pat O'Brien"], ['jose n', 'José Núñez'], ['oneil', 'Sam O’Neil'], ['aj', 'A.J. Lane']]) {
      assertEqual(searchNames(marks, typed).map((p) => p.name).join(), want, `typed "${typed}"`);
    }
    assertEqual(searchNames(Array.from({ length: 40 }, (_, i) => ({ name: `Alex ${i}` })), 'alex').length, 8, 'capped');
  });
  await test('Cage: codes and keys', () => {
    assertEqual(cleanPairCode('012 345'), '012345', 'spaces');
    assertEqual(cleanPairCode('12345'), null, 'short');
    assertEqual(cleanPairCode({ contains: '1' }), null, 'not text');
    for (let i = 0; i < 200; i++) assert(/^\d{6}$/.test(newPairCode()), 'six digits');
    const key = newScreenKey();
    assert(key.length >= 40 && key !== newScreenKey(), 'long and never the same');
    assert(hashScreenKey(key) !== key && hashScreenKey(key).length === 64, 'only the hash is stored');
    const cap = new WrongCodeCap(3);
    for (let i = 0; i < 3; i++) { assert(!cap.blocked(T), 'open'); cap.miss(T); }
    assert(cap.blocked(T + 1000), 'blocked after too many');
    assert(!cap.blocked(T + PAIR_MS), 'opens again');
  });
}

async function hittraxTests() {
  console.log('-- HitTrax capture --');
  const CST = 360; // getTimezoneOffset() for UTC-6
  await test('HitTrax CSV date → PC-local instant', () => {
    assertEqual(hitTraxDateToMs('12/2/2026 16:54:17.007', CST), Date.UTC(2026, 11, 2, 22, 54, 17, 7), 'm/d/y CST');
    assertEqual(hitTraxDateToMs('12/2/2026 4:54:17 PM', CST), Date.UTC(2026, 11, 2, 22, 54, 17, 0), '12h clock');
    assertEqual(hitTraxDateToMs('2026-12-02 16:54:17.5', 0), Date.UTC(2026, 11, 2, 16, 54, 17, 500), 'iso-ish UTC');
    assertEqual(hitTraxDateToMs('not a date', 0), null, 'junk');
    assertEqual(isoWithOffset(Date.UTC(2026, 11, 2, 22, 54, 17, 7), CST), '2026-12-02T16:54:17.007-06:00', 'iso offset');
    assertEqual(isoWithOffset(Date.UTC(2026, 11, 2, 22, 54, 17, 7), -330), '2026-12-03T04:24:17.007+05:30', 'iso +05:30');
  });
  await test('HitTrax upload dates read in the academy time zone, not the server zone', () => {
    const t = (raw: string, tz?: string | null) => parseDeviceDate(raw, tz)?.toISOString() ?? null;
    assertEqual(t('12/2/2026 16:21:55.920', 'America/Chicago'), '2026-12-02T22:21:55.920Z', 'CST winter');
    assertEqual(t('7/2/2026 16:21:55.920', 'America/Chicago'), '2026-07-02T21:21:55.920Z', 'CDT summer');
    assertEqual(t('12/2/2026 4:21:55 PM', 'America/Chicago'), '2026-12-02T22:21:55.000Z', '12h clock');
    assertEqual(t('12/2/2026 12:05:00 AM', 'America/Chicago'), '2026-12-02T06:05:00.000Z', '12 AM');
    assertEqual(t('2026-12-02T16:21:55.920-06:00', 'America/New_York'), '2026-12-02T22:21:55.920Z', 'zone given wins');
    assertEqual(t('2026-12-02 16:21:55', 'Europe/London'), '2026-12-02T16:21:55.000Z', 'iso-ish');
    assertEqual(t('3/8/2026 3:30:00', 'America/Chicago'), '2026-03-08T08:30:00.000Z', 'just after spring-forward');
    assertEqual(t('', 'America/Chicago'), null, 'blank');
    assertEqual(t('garbage', 'America/Chicago'), null, 'junk');
    assertEqual(zoneOffsetMin(Date.UTC(2026, 11, 2, 12), 'America/Chicago'), -360, 'offset');
    // No academy zone: the old reading (whatever the server's zone is).
    assertEqual(t('12/2/2026 16:21:55.920', null), new Date('12/2/2026 16:21:55.920').toISOString(), 'no zone = old');
    // Through the parser.
    const rows = [{ '#': '1', Date: '12/2/2026 16:21:55.920', Velo: '80.1', LA: '10', Dist: '200', Type: 'LD', Pitch: '50' }];
    const at = new HitTraxParser().parse(rows, new Date(0), { timeZone: 'America/Chicago' }).success[0].recordedAt.toISOString();
    assertEqual(at, '2026-12-02T22:21:55.920Z', 'parser uses the zone');
  });
  const head = '#, AB, Date, Time Stamp, Pitch, Strike Zone, P. Type, Velo, LA, Dist, Res, Type, Horiz. Angle, Pts, User';
  const line = (n: number, t: string, pitch: number, velo: number, la: string, dist: string, res = '', type = 'LD') =>
    `${n}, 1, 12/2/2026 ${t}, 0:0:0, ${pitch}, 5, 0, ${velo}, ${la}, ${dist}, ${res}, ${velo ? type : ''}, 0, 3, Connor Olson`;
  const csv = [head,
    line(1, '16:00:00.000', 0.0, 60.1, '10.0', '100'),        // tee: no P
    line(2, '16:00:10.000', 50.2, 80.5, '12.4', '200'),       // P1
    line(3, '16:00:20.000', 50.1, 0, '', '', 'Whiff'),        // P2 no contact (marked)
    line(4, '16:00:30.000', 50.3, 70.0, '-5.0', '20'),        // P3
    line(5, '16:00:40.000', 0.0, 55.5, '30.0', '150'),        // tee mid-session
    line(6, '16:00:50.000', 50.0, 90.0, '20.0', '300'),       // P4 (not seen live)
    line(7, '16:01:00.000', 50.0, 88.8, '15.0', '250'),       // P5 (removed live)
  ].join('\n');
  await test('HitTrax CSV parse: P counts only pitched rows', () => {
    const p = parseHitTraxCsv(csv, CST);
    assertEqual(p.rows.map(r => r.p).join(','), ',1,2,3,,4,5', 'P sequence');
    assertEqual(p.rows[2].res, 'Whiff', 'res');
    let threw = false;
    try { parseHitTraxCsv('a,b,c\n1,2,3', CST); } catch { threw = true; }
    assert(threw, 'non-HitTrax CSV rejected');
  });
  await test('HitTrax match: counter + time, tee, unseen, removed', () => {
    const p = parseHitTraxCsv(csv, CST);
    const t0 = Date.UTC(2026, 11, 2, 22, 0, 0);
    const skew = 400; // live clock reads 0.4 s after the CSV
    const live = [
      { localId: 1, p: 1, at: t0 + 10_000 + skew, kind: 'contact', ev: 80.5, la: 12, playerId: 'A', removed: false },
      { localId: 2, p: 2, at: t0 + 20_000 + skew, kind: 'noContact', ev: null, la: null, playerId: 'A', removed: false },
      { localId: 3, p: 3, at: t0 + 30_000 + skew, kind: 'contact', ev: 70.0, la: -5, playerId: 'B', removed: false },
      { localId: 4, p: null, at: t0 + 40_500, kind: 'tee', ev: 55.5, la: 30, playerId: 'B', removed: false },
      { localId: 6, p: 5, at: t0 + 60_000 + skew, kind: 'contact', ev: 88.8, la: 15, playerId: 'B', removed: true },
    ];
    const sel = [{ at: t0 + 5_000, playerId: 'A' }, { at: t0 + 25_000, playerId: 'B' }];
    const m = matchCapture(p.rows, live, sel, { from: t0 + 5_000, to: t0 + 65_000 });
    assertEqual(m.offsetMs, skew, 'clock offset');
    assertEqual(m.rows.map(r => r.n).join(','), '2,3,4,5,6,7', 'rows in window (tee row 1 is before the capture)');
    const by = (n: number) => m.rows.find(r => r.n === n)!;
    assertEqual(by(2).playerId, 'A', 'P1 → A'); assertEqual(by(2).how, 'counter', 'by counter');
    assertEqual(by(4).playerId, 'B', 'P3 → B');
    assertEqual(by(5).how, 'tee', 'tee matched'); assertEqual(by(5).playerId, 'B', 'tee → B');
    assertEqual(by(6).how, 'selection', 'unseen → selection'); assertEqual(by(6).playerId, 'B', 'unseen → selected athlete');
    assert(!!by(6).warn, 'unseen warns');
    assertEqual(by(7).playerId, null, 'removed → nobody');
    assertEqual(m.unmatchedLocalIds.length, 0, 'every live pitch matched');
    assertEqual(selectionAt(sel, t0), null, 'nobody before first pick');
    assert(m.rows.every(r => r.starred === false), 'nothing starred');
  });
  await test('HitTrax match: a star in the live list reaches the CSV row (not when removed)', () => {
    const p = parseHitTraxCsv(csv, CST);
    const t0 = Date.UTC(2026, 11, 2, 22, 0, 0);
    const live = [
      { localId: 1, p: 1, at: t0 + 10_000, kind: 'contact', ev: 80.5, la: 12, playerId: 'A', removed: false, starred: true },
      { localId: 3, p: 3, at: t0 + 30_000, kind: 'contact', ev: 70.0, la: -5, playerId: 'B', removed: false },
      { localId: 4, p: null, at: t0 + 40_000, kind: 'tee', ev: 55.5, la: 30, playerId: 'B', removed: false, starred: true },
      { localId: 6, p: 5, at: t0 + 60_000, kind: 'contact', ev: 88.8, la: 15, playerId: 'B', removed: true, starred: true },
    ];
    const m = matchCapture(p.rows, live, [{ at: t0, playerId: 'A' }], { from: t0 + 5_000, to: t0 + 65_000 });
    const starred = m.rows.filter(r => r.starred).map(r => r.n).join(',');
    assertEqual(starred, '2,5', 'P1 + the tee swing starred; the removed one is not');
  });
  await test('HitTrax match: counter off → by time, EV mismatch warns', () => {
    const p = parseHitTraxCsv(csv, CST);
    const t0 = Date.UTC(2026, 11, 2, 22, 0, 0);
    const live = [{ localId: 9, p: 99, at: t0 + 10_200, kind: 'contact', ev: 81.0, la: 12, playerId: 'A', removed: false }];
    const m = matchCapture(p.rows, live, [{ at: t0, playerId: 'A' }], { from: t0 + 9_000, to: t0 + 11_000 });
    const r = m.rows.find(x => x.n === 2)!;
    assertEqual(r.how, 'time', 'placed by time');
    assert(/81/.test(r.warn || '') || /counter/.test(r.warn || ''), 'warns');
  });
  await test('HitTrax match: CSV from another day says so', () => {
    const p = parseHitTraxCsv(csv, CST);
    const later = Date.UTC(2026, 11, 3, 22, 0, 0);
    const m = matchCapture(p.rows, [], [], { from: later, to: later + 60_000 });
    assertEqual(m.rows.length, 0, 'no rows');
    assert(m.warnings.some(w => /no rows/.test(w)), 'warning');
  });
  await test('HitTrax athlete CSV keeps columns, rewrites Date', () => {
    const p = parseHitTraxCsv(csv, CST);
    const out = athleteCsv(p, new Set([2, 4]), CST);
    const lines = out.trim().split(/\r?\n/);
    assertEqual(lines.length, 3, 'header + 2 rows');
    assert(lines[0].startsWith('#,AB,Date'), 'header kept');
    assert(lines[1].includes('2026-12-02T16:00:10.000-06:00'), 'date rewritten with offset');
    // The existing HitTrax parser (used by Save) reads the rewritten Date as the right instant.
    const [h, ...body] = lines.map(l => l.split(','));
    const recs = body.map(cells => Object.fromEntries(h.map((k, i) => [k, cells[i]])));
    const parsed = new HitTraxParser().parse(recs, new Date(0));
    const first = Math.min(...parsed.success.map(m => m.recordedAt.getTime()));
    assert(Math.abs(first - Date.UTC(2026, 11, 2, 22, 0, 10)) < 1000, `HitTrax parser time ${new Date(first).toISOString()}`);
  });
  await test('HitTrax report slot + label + pitch cleaning', () => {
    const a = addFileToHitTraxSlot({ vendor: 'HitTrax', uploadId: 'old', rows: 10, metrics: 40 }, { name: 'cap', uploadId: 'u1', rows: 5, metrics: 20, via: 'capture' });
    assertEqual(a.uploadIds.join(','), 'old,u1', 'kept the old file');
    assertEqual(a.rows, 15, 'rows summed');
    assertEqual(sessionLabel(Date.UTC(2026, 11, 3, 0, 39), Date.UTC(2026, 11, 3, 1, 6), 'America/Chicago'), 'Dec 2 · 6:39–7:06 PM', 'label');
    const c = cleanPitch({ localId: 3, p: 12, at: 1000, kind: 'contact', ev: 85.5, la: -100, playerId: 'x' }, 0, 2000);
    assertEqual(c.la, null, 'out-of-range LA dropped');
    assertEqual(c.starred, false, 'not starred unless sent');
    assertEqual(cleanPitch({ localId: 3, at: 1000, kind: 'contact', starred: true }, 0, 2000).starred, true, 'star kept');
    assertEqual(cleanPitch({ localId: 3, at: 1000, kind: 'contact', starred: 'yes' }, 0, 2000).starred, false, 'only true stars');
    let threw = false;
    try { cleanPitch({ localId: 1, at: 5000, kind: 'contact' }, 0, 2000); } catch { threw = true; }
    assert(threw, 'time outside capture rejected');
  });
  await test('HitTrax saved session: kept row athletes read back + put on the rows', () => {
    assertEqual(rowsByPlayerOf({ saved: [] }), null, 'saved before rows were kept');
    assertEqual(rowsByPlayerOf({ rowsByPlayer: [1, 2] }), null, 'not an object');
    const kept = rowsByPlayerOf({ rowsByPlayer: { a: [1, 3, 'x', 2.5], b: [2], c: 'junk', d: [] } })!;
    assertEqual(JSON.stringify(kept), JSON.stringify({ a: [1, 3], b: [2] }), 'only whole row numbers, empty athletes dropped');
    const rows = [1, 2, 3, 4].map((n) => ({ n, playerId: n === 4 ? 'a' : 'z' as string | null }));
    const out = assignRows(rows, kept);
    assertEqual(out.map((r) => r.playerId ?? '-').join(','), 'a,b,a,-', 'kept athlete per row; a row saved to nobody is nobody');
    assertEqual(rows[0].playerId, 'z', 'input rows not changed');
  });
}

async function inboxTests() {
  console.log('-- Email inbox --');
  const key = Buffer.from('a-test-signing-key-32-bytes-long!!');
  const secret = 'whsec_' + key.toString('base64');
  const body = '{"type":"email.received","data":{"email_id":"e1"}}';
  const sign = (id: string, ts: string, b: string) => 'v1,' + createHmac('sha256', key).update(`${id}.${ts}.${b}`).digest('base64');
  const now = 1_800_000_000;
  await test('webhook signature: valid passes', () => {
    assert(verifyWebhookSignature(secret, { id: 'msg_1', timestamp: String(now), signature: sign('msg_1', String(now), body) }, body, now), 'should pass');
  });
  await test('webhook signature: rotated keys (space-separated) pass', () => {
    const sig = 'v1,AAAA ' + sign('msg_1', String(now), body);
    assert(verifyWebhookSignature(secret, { id: 'msg_1', timestamp: String(now), signature: sig }, body, now), 'should pass');
  });
  await test('webhook signature: tampered body / wrong id / old timestamp / no secret fail', () => {
    const sig = sign('msg_1', String(now), body);
    assert(!verifyWebhookSignature(secret, { id: 'msg_1', timestamp: String(now), signature: sig }, body + ' ', now), 'body');
    assert(!verifyWebhookSignature(secret, { id: 'msg_2', timestamp: String(now), signature: sig }, body, now), 'id');
    assert(!verifyWebhookSignature(secret, { id: 'msg_1', timestamp: String(now), signature: sig }, body, now + 600), 'replay');
    assert(!verifyWebhookSignature('', { id: 'msg_1', timestamp: String(now), signature: sig }, body, now), 'no secret');
    assert(!verifyWebhookSignature(secret, { id: 'msg_1', timestamp: String(now), signature: 'v1,' }, body, now), 'empty sig');
  });
  await test('sender: must be allowed AND verified', () => {
    const allowed = new Set(['coach@definedbaseball.com']);
    assert(senderVerdict('coach@definedbaseball.com', allowed, { dkim: 'pass' }).ok, 'allowed + dkim');
    assert(!senderVerdict('coach@definedbaseball.com', allowed, { dkim: 'fail', spf: 'fail', dmarc: 'fail' }).ok, 'spoofed');
    assert(!senderVerdict('coach@definedbaseball.com', allowed, null).ok, 'no auth info');
    assert(!senderVerdict('stranger@x.com', allowed, { dkim: 'pass' }).ok, 'not allowed');
  });
  await test('addresses, names, file kinds', () => {
    assertEqual(bareAddress('Connor <Connor@DefinedBaseball.com>'), 'connor@definedbaseball.com', 'bare');
    assertEqual(displayName('"Connor Olson" <c@x.com>'), 'Connor Olson', 'display');
    assertEqual(reportFileKind('Report.PDF', ''), 'pdf', 'pdf by name');
    assertEqual(reportFileKind('x.bin', 'application/pdf'), 'pdf', 'pdf by type');
    assertEqual(reportFileKind('data.csv', ''), 'csv', 'csv');
    assertEqual(reportFileKind('photo.jpg', 'image/jpeg'), null, 'other');
    assertEqual(reportFileKind('Trackman Capture.MOV', ''), 'video', 'mov by name');
    assertEqual(reportFileKind('clip', 'video/mp4'), 'video', 'mp4 by type');
    assertEqual(reportFileKind('x.webm', 'video/webm'), null, 'other video types are not read');
    assert(addressedToInbox(['TrackMan <trackman@abc.resend.app>'], ['trackman@abc.resend.app']), 'to inbox');
    assert(!addressedToInbox(['other@abc.resend.app'], ['trackman@abc.resend.app']), 'other address');
    assert(addressedToInbox(['anything@abc.resend.app'], []), 'no filter = any');
  });
  await test('TrackMan date formats', () => {
    assertEqual(parseTrackmanDate('13 Jun 2026'), '2026-06-13', 'd Mon yyyy');
    assertEqual(parseTrackmanDate('June 13, 2026'), '2026-06-13', 'Month d, yyyy');
    assertEqual(parseTrackmanDate('Sept 3 2026'), '2026-09-03', 'Sept');
    assertEqual(parseTrackmanDate('2026-06-13'), '2026-06-13', 'iso');
    assertEqual(parseTrackmanDate('6/13/2026'), '2026-06-13', 'us');
    assertEqual(parseTrackmanDate('31 Feb 2026'), null, 'impossible');
    assertEqual(parseTrackmanDate('Pitching practice'), null, 'text');
  });
  await test('TrackMan header: athlete, session type, date', () => {
    const it = (x: number, y: number, t: string, w: number) => ({ x, y, t, w, h: 9 });
    const page = { items: [
      it(7, 14, 'Defined Baseball Academy', 120),
      it(7, 29, 'Connor Olson', 62), it(96, 29, 'Pitching practice', 58), it(161, 29, '13 Jun 2026', 50),
      it(460, 55, 'Total:', 20), it(480, 59, '27', 10),
    ], dots: [], lines: [] };
    const h = readTrackmanHeader([page]);
    assertEqual(h.athleteName, 'Connor Olson', 'name');
    assertEqual(h.sessionType, 'Pitching practice', 'type');
    assertEqual(h.sessionDate, '2026-06-13', 'date');
    // Word-by-word items join back into phrases.
    const split = { items: [
      it(7, 14, 'Defined Baseball Academy', 120),
      it(7, 29, 'Jack', 20), it(29, 29, 'Harrington', 48), it(110, 29, 'Bullpen', 34), it(170, 29, 'Jun 2, 2026', 48),
    ], dots: [], lines: [] };
    const h2 = readTrackmanHeader([split]);
    assertEqual(h2.athleteName, 'Jack Harrington', 'joined name');
    assertEqual(h2.sessionDate, '2026-06-02', 'date 2');
    assertEqual(readTrackmanHeader([{ items: [], dots: [], lines: [] }]).athleteName, null, 'empty');
  });
  await test('report PDF slot: keep both (old single, multi, empty)', () => {
    const f = { name: 'new.pdf', uploadId: 'u-new', rows: 27, metrics: 34, via: 'email' };
    const fromEmpty = addPdfToSlot(undefined, f);
    assertEqual(fromEmpty.files.length, 1, 'empty -> 1');
    assertEqual(fromEmpty.uploadIds.join(','), 'u-new', 'ids');
    const single = { vendor: 'TrackMan', uploadId: 'u-old', rows: 20, metrics: 25, pdf: true };
    const both = addPdfToSlot(single, f);
    assertEqual(both.uploadIds.join(','), 'u-old,u-new', 'old kept, new added');
    assertEqual(both.rows, 47, 'rows summed');
    assertEqual(both.uploadId, 'u-old', 'first stays first');
    const three = addPdfToSlot(both, { name: 'c.pdf', uploadId: 'u-3', rows: 1, metrics: 1 });
    assertEqual(three.files.length, 3, 'multi -> 3');
    assertEqual(addPdfToSlot(three, f).files.length, 3, 'same upload not added twice');
    assertEqual(slotFiles({ uploadIds: ['a', '', 'b'] }).map((x) => x.uploadId).join(','), 'a,b', 'id list shape');
    assertEqual(slotFiles(null).length, 0, 'nothing');
  });
  await test('name matching is loose on case, accents, punctuation, Last, First', () => {
    assertEqual(normName('Connor Olson'), normName('  connor   OLSON '), 'case/space');
    assertEqual(normName('José Peña'), 'jose pena', 'accents');
    assertEqual(normName("O'Brien, Liam"), 'liam obrien', 'last, first');
    assertEqual(normName('Smith-Jones Kai'), 'smith jones kai', 'hyphen');
  });
}

async function presignCapTests() {
  const throws = (fn: () => void) => { try { fn(); return false; } catch { return true; } };
  await test('presign cap: athletes get 12 upload links a day, then 429', () => {
    resetPresignSlots();
    const t0 = Date.UTC(2026, 11, 3, 15);
    for (let i = 0; i < 12; i++) takePresignSlot('p1', 'PLAYER', t0 + i);
    assert(throws(() => takePresignSlot('p1', 'PLAYER', t0 + 100)), '13th link refused');
    assert(!throws(() => takePresignSlot('p2', 'PLAYER', t0 + 100)), 'another athlete unaffected');
    assert(!throws(() => takePresignSlot('p1', 'PLAYER', t0 + 24 * 3600_000 + 1)), 'allowed again after 24h');
  });
  await test('presign cap: coaches get 150 an hour', () => {
    resetPresignSlots();
    const t0 = Date.UTC(2026, 11, 3, 15);
    for (let i = 0; i < 150; i++) takePresignSlot('c1', 'COACH', t0 + i);
    assert(throws(() => takePresignSlot('c1', 'COACH', t0 + 1000)), '151st refused');
    assert(!throws(() => takePresignSlot('c1', 'COACH', t0 + 3600_000 + 1)), 'allowed an hour later');
    resetPresignSlots();
  });
}

async function academyPercentileTests() {
  await test('ageGroupOn: birthday age, capped at 18 in HS, College Yr after grad', () => {
    const at = new Date('2026-12-03T12:00:00Z');
    assertEqual(ageGroupOn({ birthDate: '2012-03-01', gradYear: 2030 }, at), '14', '14-year-old');
    assertEqual(ageGroupOn({ birthDate: '2007-01-01', gradYear: 2027 }, at), '18', 'old senior capped at 18');
    assertEqual(ageGroupOn({ birthDate: null, gradYear: 2025 }, at), 'C2', '1.5 years out = College Yr 2');
    assertEqual(ageGroupOn({ birthDate: null, gradYear: 2028 }, at), '16', 'grad year alone estimates age');
    assertEqual(ageGroupOn({ birthDate: null, gradYear: null }, at), null, 'no age info');
    assertEqual(ageGroupOn({ birthDate: null, gradYear: 9001 }, at), null, 'College sentinel is not a class');
  });
  await test('buildPercentileRows: one best per athlete; times put the fastest at P90', () => {
    const at = new Date('2026-12-03T12:00:00Z');
    const ath = new Map([
      ['a', { birthDate: '2012-03-01', gradYear: null }],
      ['b', { birthDate: '2012-05-01', gradYear: null }],
      ['c', { birthDate: '2012-06-01', gradYear: null }],
    ]);
    const velo = buildPercentileRows([
      { playerId: 'a', value: 70, at }, { playerId: 'a', value: 80, at },
      { playerId: 'b', value: 60, at }, { playerId: 'c', value: 90, at },
    ], ath, false);
    assertEqual(velo.length, 1, 'one group');
    assertEqual(velo[0].athletes, 3, 'athlete a counted once');
    assertEqual(velo[0].pcts[2], 80, 'median of 60/80/90');
    const sprint = buildPercentileRows([
      { playerId: 'a', value: 7.5, at }, { playerId: 'b', value: 8.0, at }, { playerId: 'c', value: 7.0, at },
    ], ath, true);
    assert(sprint[0].pcts[4] < sprint[0].pcts[0], 'P90 is the fastest time');
  });
}

async function leaderboardTests() {
  await test('seasonStart: first Monday on or after Aug 13', () => {
    assertEqual(seasonStart(new Date('2026-12-03T12:00:00Z')).toISOString().slice(0, 10), '2026-08-17', '2026-27 season');
    assertEqual(seasonStart(new Date('2027-08-15T12:00:00Z')).toISOString().slice(0, 10), '2026-08-17', 'day before the 2027 start');
    assertEqual(seasonStart(new Date('2027-08-16T00:00:00Z')).toISOString().slice(0, 10), '2027-08-16', '2027-28 starts Aug 16');
    assertEqual(seasonStart(new Date('2029-09-01T00:00:00Z')).toISOString().slice(0, 10), '2029-08-13', '2029 starts Aug 13');
  });
}

// ─── High schools: spelling key + Minnesota list ────────────────
async function highSchoolTests() {
  await test('schoolKey: High School / HS / case / Saint / Area all match', () => {
    assertEqual(schoolKey('Rockford High School'), 'rockford', 'High School');
    assertEqual(schoolKey('Rockford HS'), 'rockford', 'HS');
    assertEqual(schoolKey('  rockford '), 'rockford', 'case + spaces');
    assertEqual(schoolKey('Saint Thomas Academy'), schoolKey('St. Thomas Academy'), 'Saint = St.');
    assertEqual(schoolKey('Blue Earth'), schoolKey('Blue Earth Area'), 'Area');
    assertEqual(schoolKey('St. Paul Highland Park Sr. HS'), 'st paul highland park', 'Sr. HS');
    assertEqual(schoolKey('Hill-Murray'), 'hill murray', 'hyphen');
  });
  await test('schoolKey keeps different schools apart', () => {
    assert(schoolKey('Lakeview') !== schoolKey('Lakeview Christian'), 'Lakeview vs Lakeview Christian');
    assert(schoolKey('Mankato East') !== schoolKey('Mankato West'), 'East vs West');
    assert(schoolKey('Areal') === 'areal', 'a word ending in -area is not cut');
  });
  await test('Minnesota list: names and spelling keys are unique', () => {
    assert(MN_HIGH_SCHOOLS.length >= 400, `expected 400+ schools, got ${MN_HIGH_SCHOOLS.length}`);
    const names = new Set(MN_HIGH_SCHOOLS.map((s) => s.name));
    assertEqual(names.size, MN_HIGH_SCHOOLS.length, 'duplicate name');
    const keys = new Map<string, string>();
    for (const s of MN_HIGH_SCHOOLS) {
      const k = schoolKey(s.name);
      assert(!keys.has(k), `"${s.name}" and "${keys.get(k)}" share the key "${k}"`);
      keys.set(k, s.name);
    }
  });
  await test('Minnesota list: conferences where certain; logos are local icons', () => {
    /* The MSHSL schools GoBound misses come without a conference (only
       MSHSL names one); everyone else has one. */
    const withConf = MN_HIGH_SCHOOLS.filter((s) => s.conference).length;
    assert(withConf >= 400, `expected 400+ schools with a conference, got ${withConf}`);
    for (const s of MN_HIGH_SCHOOLS) {
      if (!s.conference) assert(!s.conference2, `${s.name} has a second conference but no first`);
      assert(s.conference2 !== s.conference || !s.conference, `${s.name} lists one conference twice`);
      assert(!s.logoUrl || /^\/hs-logos\/[a-z0-9-]+\.webp$/.test(s.logoUrl), `${s.name} logo ${s.logoUrl}`);
    }
  });
}

// ─── Colleges: spelling key + the national NCAA list ────────────
async function collegeTests() {
  await test('collegeKey: Saint / St. / The / (State) / punctuation match', () => {
    assertEqual(collegeKey('Saint Mary\'s University of Minnesota'), collegeKey('St. Mary\'s University of Minnesota'), 'Saint = St.');
    assertEqual(collegeKey('The College of St. Scholastica'), collegeKey('College of St. Scholastica'), 'leading The');
    assertEqual(collegeKey('Bethel University (Minnesota)'), collegeKey('Bethel University'), 'state note');
    assertEqual(collegeKey('University of Northwestern-St. Paul'), collegeKey('University of Northwestern - St. Paul'), 'hyphen');
    assert(collegeKey('Concordia College') !== collegeKey('Concordia University'), 'College vs University');
    assert(collegeKey('Minnesota State University, Mankato') !== collegeKey('Minnesota State University Moorhead'), 'campuses');
  });
  await test('NCAA list: D1/D2/D3, unique names, conference + state on every school', () => {
    assert(NCAA_COLLEGES.length > 1000, `expected 1000+ schools, got ${NCAA_COLLEGES.length}`);
    const names = new Set(NCAA_COLLEGES.map((s) => s.name));
    assertEqual(names.size, NCAA_COLLEGES.length, 'duplicate name');
    for (const s of NCAA_COLLEGES) {
      assert(['NCAA D1', 'NCAA D2', 'NCAA D3'].includes(s.division), `${s.name} division ${s.division}`);
      assert(!!s.conference && !!s.state, `${s.name} missing conference / state`);
      assert(!s.logoUrl || /^\/college-logos\/[a-z0-9-]+\.webp$/.test(s.logoUrl), `${s.name} logo ${s.logoUrl}`);
    }
    const byName = new Map(NCAA_COLLEGES.map((s) => [s.name, s]));
    assertEqual(byName.get('University of Minnesota, Twin Cities')?.conference, 'Big Ten Conference', 'Gophers');
    assertEqual(byName.get('Dallas Baptist University')?.division, 'NCAA D1', 'DBU is D1 for baseball');
    /* A coach's "University of Minnesota" must match the Gophers, not be added twice. */
    const gophers = NCAA_COLLEGES.filter((s) => [s.name, ...(s.aka ?? [])].some((n) => collegeKey(n) === collegeKey('University of Minnesota')));
    assertEqual(gophers.map((s) => s.name).join(), 'University of Minnesota, Twin Cities', 'University of Minnesota alias');
  });
}

// ─── Possible ranges (common/metric-limits) ──────────────────────────────

async function metricLimitsTests() {
  await test('Possible ranges: real readings pass, impossible ones fail', () => {
    assert(isPossibleReading('max_exit_velo', 118.62), 'hardest real Full Swing EV on file');
    assert(!isPossibleReading('max_exit_velo', 950), '950 mph EV');
    assert(isPossibleReading('smash_factor', 2.04), 'real Full Swing smash 2.04');
    assert(isPossibleReading('launch_angle', -78.54), 'real HitTrax chopper');
    assert(!isPossibleReading('pop_time', 0.19), 'pop time 0.19 s');
    assert(!isPossibleReading('sprint_60', 68), '60 yd in 68 s (typo for 6.8)');
    assert(isPossibleReading('jump_height', 9999), 'metrics without a range are untouched');
    assert(!isPossibleReading('max_exit_velo', NaN), 'NaN');
    assertEqual(describeReading('max_exit_velo', 950), 'Exit Velo 950 mph', 'reading text');
    assertEqual(describeRange('pop_time'), '1.2 to 6 s', 'range text');
  });

  await test('TrackMan pitch: impossible field blanked, impossible velo drops the pitch', () => {
    const ok = cleanPitchFields({ relSpeed: 88, spinRate: 99999, horzBreak: 12, pitchType: 'Fastball' });
    assertEqual(ok?.pitch.spinRate, null, 'spin blanked');
    assertEqual(ok?.pitch.horzBreak, 12, 'break kept');
    assertEqual(ok?.blanked.join(), 'spinRate', 'blanked list');
    assertEqual(cleanPitchFields({ relSpeed: 880 }), null, 'velo 880 drops the pitch');
    assertEqual(cleanPitchFields({ relSpeed: 88, tilt: '1:30' })?.blanked.length, 0, 'text fields untouched');
  });

  await test('HitTrax upload: a ball with impossible exit velo is left out entirely', () => {
    const bad = { ...HITTRAX_ROWS[0], 'Velo': '950.2' };
    const out = new HitTraxParser().parse([bad, HITTRAX_ROWS[0]], new Date('2026-12-12'));
    const evs = out.success.filter((m) => m.metricType === 'max_exit_velo').map((m) => m.value);
    assert(!evs.includes(950.2), 'no 950 EV');
    assert(evs.length === 1, `the good ball is kept (${evs.length})`);
    assert(out.errors.some((e) => /950\.2 mph can't be real/.test(e.message)), 'reason given');
  });

  await test('Blast upload: one glitched swing cannot become the session max', () => {
    const rows = [
      { 'Player Name': 'John Smith', 'Date': '2026-04-01', 'Bat Speed (mph)': '72.5' },
      { 'Player Name': 'John Smith', 'Date': '2026-04-01', 'Bat Speed (mph)': '720' },
      { 'Player Name': 'John Smith', 'Date': '2026-04-01', 'Bat Speed (mph)': '70.5' },
    ];
    const out = new BlastMotionParser().parse(rows, new Date('2026-04-01'));
    assertEqual(out.success.find((m) => m.metricType === 'max_bat_speed')?.value, 72.5, 'max');
    assertEqual(out.success.find((m) => m.metricType === 'avg_bat_speed')?.value, 71.5, 'avg of the two real swings');
  });

  await test('TrackMan CSV: impossible pitch dropped, impossible spin blanked before averages', () => {
    const rows = [
      { 'Pitcher': 'Test, Arm', 'TaggedPitchType': 'Fastball', 'RelSpeed': '88', 'SpinRate': '2200' },
      { 'Pitcher': 'Test, Arm', 'TaggedPitchType': 'Fastball', 'RelSpeed': '880', 'SpinRate': '2250' },
      { 'Pitcher': 'Test, Arm', 'TaggedPitchType': 'Fastball', 'RelSpeed': '90', 'SpinRate': '45000' },
    ];
    const out = new TrackmanParser().parse(rows, new Date('2026-12-12'));
    const pitches = out.success.filter((m) => m.metricType === 'trackman_pitch');
    assertEqual(pitches.map((m) => m.value).join(), '88,90', 'pitches kept');
    assertEqual(out.success.find((m) => m.metricType === 'fb_max_velo')?.value, 90, 'max FB velo');
    assertEqual(out.success.find((m) => m.metricType === 'spin_rate')?.value, 2200, 'spin avg ignores 45,000');
  });

  await test('Upload save: impossible rows left out with a note naming them', () => {
    const row = (metricType: string, value: number, rawData = '') => ({ metricType, value, rawData });
    const { kept, note } = keepPossible([
      row('max_exit_velo', 95.1), row('max_exit_velo', 951), row('launch_angle', 12),
      row('trackman_pitch', 88, JSON.stringify({ relSpeed: 88, spinRate: 99999 })),
      row('max_exit_velo', NaN),
    ]);
    assertEqual(kept.map((m) => m.value).join(), '95.1,12,88', 'kept rows');
    assertEqual(JSON.parse(kept[2].rawData).spinRate, null, 'pitch spin blanked');
    assert(!!note && /1 × Exit Velo \(e\.g\. Exit Velo 951 mph; possible: 0 to 130 mph\)/.test(note), `note: ${note}`);
    assert(!!note && /1 impossible pitch field/.test(note), 'pitch note');
    assertEqual(keepPossible([row('max_exit_velo', 95)]).note, null, 'no note when all fine');
  });

  await test('Typed report numbers: impossible new values refused, old ones and blanks let through', () => {
    const hit = (ev: unknown) => ({ manualHitTrax: { max_exit_velo: ev } });
    assertEqual(typedValueProblems('HITTING', hit('950')).join(), "HitTrax Max Exit Velo 950 isn't possible (0 to 130 mph)", 'new report');
    assertEqual(typedValueProblems('HITTING', hit(95), hit(950)).length, 0, 'fixed value');
    assertEqual(typedValueProblems('HITTING', hit(950), hit(950)).length, 0, 'unchanged old value does not block other edits');
    assertEqual(typedValueProblems('HITTING', hit(''), undefined).length, 0, 'blank');
    assertEqual(typedValueProblems('HITTING', hit(0), undefined).length, 0, 'zero = blank');
    assertEqual(typedValueProblems('PITCHING', { manualPitchMax: { Fastball: 920 } })[0], "Fastball Max Velo 920 isn't possible (0 to 110 mph)", 'pitch max');
    assertEqual(typedValueProblems('CATCHING', { catchingAssessment: { throwing: { popTime2B: { best: '0.19' } } } })[0], "Pop Time 0.19 isn't possible (1.2 to 6 s)", 'pop time');
    assertEqual(typedValueProblems('INFIELD', { infieldAssessment: { manualSnapshot: { range: { primary: '68' } } } })[0], "60 Yard Dash 68 isn't possible (5 to 15 s)", 'sprint');
    assertEqual(typedValueProblems('STRENGTH', { strengthConditioning: { speed: { sixty: '6.9', ten: '1.6' } } }).length, 0, 'real times pass');
    const pop = (attempts: unknown[]) => ({ catchingAssessment: { throwing: { popTime2B: { attempts, best: 1.95 } } } });
    assertEqual(typedValueProblems('CATCHING', pop(['1.95', '', '21.0'])).join(), "Pop Time attempt 21 isn't possible (1.2 to 6 s)", 'one bad attempt');
    assertEqual(typedValueProblems('CATCHING', pop(['1.95', '2.01', '21.0']), pop(['1.95', '', '21.0'])).length, 0, 'old bad attempt, other box edited');
  });

  await test('Saved impossible typed numbers never reach a trend point', () => {
    const got = extractReportMetrics('HITTING', { manualHitTrax: { max_exit_velo: 950, avg_exit_velo: 88 } });
    assert(!got.some((m) => m.metricType === 'max_exit_velo'), 'no 950 trend point');
    assert(got.some((m) => m.metricType === 'avg_exit_velo' && m.value === 88), 'the good value still syncs');
    const fb = extractReportMetrics('PITCHING', { manualPitchMax: { Fastball: 920, Sinker: 88 } });
    assertEqual(fb.find((m) => m.metricType === 'fb_max_velo')?.value, 88, 'fastball family max skips 920');
  });

  await test('withPossible keeps the query and adds the range filter', () => {
    const w = withPossible({ playerId: 'p', AND: { source: 'X' } });
    assertEqual(w.playerId, 'p', 'where kept');
    assertEqual(w.AND.length, 2, 'existing AND kept');
    assertEqual(w.AND[1], POSSIBLE_ONLY, 'range filter added');
    const ev = POSSIBLE_ONLY.NOT.OR.find((c) => c.metricType === 'max_exit_velo');
    assertEqual(JSON.stringify(ev?.OR), JSON.stringify([{ value: { lt: 0 } }, { value: { gt: 130 } }]), 'exit velo bounds');
  });
}

// ─── Data -> Player Data ────────────────────────────────────────────────

const emptyCtx = (): BuildCtx => ({ uploads: new Map(), uploadCapture: new Map(), captures: new Map(), swingVideos: new Map() });
let pdSeq = 0;
/** Parser output -> the Metric rows the database would hold. */
function asRows(source: string, parsed: { metricType: string; value: number; unit: string; recordedAt: Date; rawData?: unknown }[], uploadId = 'u1'): MetricRow[] {
  return parsed.map((m) => ({
    id: `m${++pdSeq}`, source, metricType: m.metricType, value: m.value, unit: m.unit, recordedAt: m.recordedAt,
    rawData: m.rawData == null ? null : JSON.stringify(m.rawData), uploadId,
  }));
}

// ─── Dated manual entries + one trend point per session ─────────────────

async function manualEntryTests() {
  let seq = 0;
  const ctx = { reportDay: '2026-11-02', newId: () => `e${++seq}`, now: new Date('2026-12-22T18:00:00Z') };
  const report = (id: string, reportType: string, content: unknown, day = '2026-11-02'): any =>
    ({ id, title: 'Assessment', reportType, content: JSON.stringify(content), createdAt: new Date(`${day}T18:00:00Z`) });

  await test('Manual entries: each save is kept; the report shows the best Max and the average of the rest', () => {
    const one = saveEntry('HITTING', { coachNotes: 'x' }, { kind: 'blast', date: '2026-12-01', values: { max_bat_speed: 70.2, attack_angle: 8, plane_score: null } }, ctx);
    const two = saveEntry('HITTING', one.content, { kind: 'blast', date: '2026-12-15', values: { max_bat_speed: '68.4', attack_angle: 11 } }, ctx);
    assertEqual(entriesOf(two.content).map((e) => `${e.date}:${e.values.max_bat_speed}`).join(), '2026-12-01:70.2,2026-12-15:68.4', 'both kept with their dates');
    assertEqual(two.content.manualSwingMetrics.max_bat_speed, 70.2, 'best max');
    assertEqual(two.content.manualSwingMetrics.attack_angle, 9.5, 'average angle');
    assertEqual(two.content.manualSwingMetrics.plane_score, null, 'blank stays blank');
    assertEqual(two.content.manualEntryModes.blast, true, 'section shows');
    assertEqual(two.content.coachNotes, 'x', 'nothing else touched');
    const edited = saveEntry('HITTING', two.content, { id: one.id, kind: 'blast', date: '2026-12-02', values: { max_bat_speed: 66 } }, ctx);
    assertEqual(entriesOf(edited.content).length, 2, 'an edit replaces');
    assertEqual(edited.content.manualSwingMetrics.max_bat_speed, 68.4, 'worked out again');
    assertEqual(edited.content.manualSwingMetrics.attack_angle, 11, 'the edited entry has no angle now');
  });

  await test('Manual entries: numbers typed before dates existed become an entry on the report\'s day, never lost', () => {
    const old = { manualSwingMetrics: { max_bat_speed: '71', avg_bat_speed: 64, time_to_contact: 0 }, manualEntryModes: { blast: true, hittrax: true }, manualHitTrax: { max_exit_velo: 90 } };
    const { content } = saveEntry('HITTING', old, { kind: 'blast', date: '2026-12-15', values: { max_bat_speed: 69 } }, ctx);
    assertEqual(entriesOf(content, 'blast').map((e) => `${e.date}:${JSON.stringify(e.values)}`).join(' '),
      '2026-11-02:{"max_bat_speed":71,"avg_bat_speed":64} 2026-12-15:{"max_bat_speed":69}', 'old numbers kept, blank 0 left out');
    assertEqual(content.manualHitTrax.max_exit_velo, 90, 'other devices untouched');
    assertEqual(content.manualEntryModes.hittrax, true, 'other flags untouched');
    const e = saveEntry('HITTING', old, { id: 'legacy', kind: 'blast', date: '2026-10-30', values: { max_bat_speed: 72 } }, ctx);
    assertEqual(entriesOf(e.content).map((x) => `${x.date}:${x.values.max_bat_speed}`).join(), '2026-10-30:72', 'editing the undated numbers dates them');
  });

  await test('Manual entries: bad input is refused in plain words', () => {
    const tryIt = (type: string, body: any) => { try { saveEntry(type, {}, body, ctx); return ''; } catch (e) { return e instanceof ManualEntryError ? e.message : `!! ${e}`; } };
    const ok = { max_exit_velo: 90 };
    assertEqual(tryIt('HITTING', { kind: 'hittrax', date: '2026-12-01', values: { max_exit_velo: 950 } }), 'Check this number — HitTrax Max Exit Velo 950 isn\'t possible (0 to 130 mph). Nothing was saved.', 'impossible');
    assertEqual(tryIt('HITTING', { kind: 'hittrax', date: '2026-02-30', values: ok }), 'Pick the date these numbers are from.', 'no such day');
    assertEqual(tryIt('HITTING', { kind: 'hittrax', date: '2026-12-25', values: ok }), 'That date is in the future.', 'future');
    assertEqual(tryIt('HITTING', { kind: 'hittrax', date: '2026-12-23', values: ok }), '', 'already tomorrow somewhere');
    assertEqual(tryIt('HITTING', { kind: 'hittrax', date: '2026-12-01', values: { max_exit_velo: 0, junk: 4 } }), 'Type at least one number first.', 'nothing typed');
    assertEqual(tryIt('PITCHING', { kind: 'hittrax', date: '2026-12-01', values: ok }), 'That kind of entry doesn\'t go on this report.', 'wrong report');
    assert(tryIt('HITTING', { id: 'gone', kind: 'hittrax', date: '2026-12-01', values: ok }).startsWith('That entry was changed or removed'), 'edited after a delete');
  });

  await test('Manual entries: another save on the report can\'t drop them or their block', () => {
    const { content } = saveEntry('PITCHING', {}, { kind: 'trackman', date: '2026-12-01', values: { Fastball: 88, Slider: 77 } }, ctx);
    assertEqual(JSON.stringify(content.manualPitchMax), '{"Fastball":88,"Slider":77}', 'only typed pitches');
    const next = keepEntries({ manualPitchMax: null, manualEntries: [], notes: 'n' }, content);
    assertEqual(next.manualEntries.length, 1, 'entries kept');
    assertEqual(next.manualPitchMax.Fastball, 88, 'block kept');
    const plain = keepEntries({ manualPitchMax: { Fastball: 80 }, manualEntries: [{ junk: 1 }] }, {});
    assertEqual(plain.manualEntries, undefined, 'entries only come from the entry route');
    assertEqual(plain.manualPitchMax.Fastball, 80, 'a report with none is saved as sent');
  });

  await test('Player Data: manual entries are a row each on their day; delete and restore redo the report', () => {
    let c = saveEntry('HITTING', {}, { kind: 'hittrax', date: '2026-12-01', values: { max_exit_velo: 92.5, ld_pct: 40 } }, ctx).content;
    const b = saveEntry('HITTING', c, { kind: 'hittrax', date: '2026-12-10', values: { max_exit_velo: 95 } }, ctx);
    c = b.content;
    const t = contentTables([report('r1', 'HITTING', c)]).find((x) => x.key === 'TYPED_HITTRAX')!;
    assertEqual(t.points.map((p) => `${p.at}:${p.cells['Max Exit Velo']}`).join(), '2026-12-01:92.5,2026-12-10:95', 'dated rows');
    const ref = cleanRef(t.points[1].ref)!;
    const { content: after, undo } = removeFromContent('HITTING', c, ref);
    assertEqual(after.manualHitTrax.max_exit_velo, 92.5, 'best of what is left');
    assertEqual(describeContentRef('HITTING', c, ref, 'Assessment').label, 'HitTrax manual entry · Dec 10, 2026 · Assessment', 'named in Recently deleted');
    assertEqual(restoreToContent('HITTING', after, undo).manualHitTrax.max_exit_velo, 95, 'back');
    let twice = false;
    try { restoreToContent('HITTING', c, undo); } catch (e) { twice = e instanceof PointConflict; }
    assert(twice, 'never put back twice');
    const none = removeFromContent('HITTING', after, t.points[0].ref).content;
    assertEqual(none.manualEntries, undefined, 'last one gone');
    assertEqual(none.manualHitTrax.max_exit_velo, null, 'numbers cleared');
    assertEqual(none.manualEntryModes.hittrax, false, 'section off');
  });

  await test('Player Data: undated numbers deleted, then a dated entry saved: the restore comes back beside it', () => {
    const old = { manualHitTrax: { max_exit_velo: '98.2' }, manualEntryModes: { hittrax: true } };
    const gone = removeFromContent('HITTING', old, { kind: 'entry', reportId: 'r1', entryId: 'legacy', of: 'hittrax' });
    assertEqual(gone.content.manualHitTrax.max_exit_velo, null, 'cleared');
    const { content } = saveEntry('HITTING', gone.content, { kind: 'hittrax', date: '2026-12-10', values: { max_exit_velo: 95 } }, ctx);
    const back = restoreToContent('HITTING', content, gone.undo, ctx);
    assertEqual(entriesOf(back).map((e) => `${e.date}:${e.values.max_exit_velo}`).join(), '2026-11-02:98.2,2026-12-10:95', 'both');
    assertEqual(back.manualHitTrax.max_exit_velo, 98.2, 'best of both');
    const stale = contentTables([report('r1', 'HITTING', old)])[0].points[0].ref;
    let conflict = false;
    try { removeFromContent('HITTING', back, stale); } catch (e) { conflict = e instanceof PointConflict; }
    assert(conflict, 'an old page can\'t blank the entries\' summary');
    assertEqual(cleanRef({ kind: 'entry', reportId: 'r1', entryId: 'legacy' }), null, 'legacy needs its device');
  });

  await test('Player Data: a PDF pitch lists its metrics, not a location; a CSV pitch keeps both', () => {
    const raw = { pitchType: 'Fastball', relSpeed: 88.4, spinRate: 2210, plateLocHeight: 2.4, plateLocSide: 0.3 };
    const at = new Date('2026-12-01T12:00:00Z');
    const pitch = (extra: object, up: string) => asRows('TRACKMAN', [{ metricType: 'trackman_pitch', value: 88.4, unit: 'mph', recordedAt: at, rawData: { ...raw, ...extra } }], up);
    const pdf = metricTables(pitch({ pdfSource: true, pdfPerPitch: true }, 'p1'), emptyCtx())[0];
    assertEqual(pdf.points[0].cells.Spin, 2210, 'metrics');
    assertEqual(pdf.columns.some((c) => c.key.startsWith('Plate')), false, 'no location columns');
    const both = metricTables([...pitch({ pdfSource: true, pdfPerPitch: true }, 'p1'), ...pitch({}, 'c1')], emptyCtx())[0];
    assertEqual(both.points.map((p) => p.cells['Plate Height']).join('|'), '|2.4', 'only the CSV pitch has one');
  });

  await test('Trends: one point per upload and per manual entry, on its own day', () => {
    const g = (uploadId: string, source: string, at: string, ...metrics: [string, number, number][]): Session =>
      ({ id: uploadId, uploadId, source, day: at.slice(0, 10), from: new Date(at), to: new Date(at), metrics: metrics.map(([metricType, max, avg]) => ({ metricType, max, avg, min: 1, count: 9 })) });
    let content: any = { csvUploads: { hittrax: { uploadIds: ['h1', 'h2'] }, blast: { uploadId: 'b1' } } };
    content = saveEntry('HITTING', content, { kind: 'fullswing', date: '2026-12-05', values: { max_exit_velo: 97 } }, ctx).content;
    const reports = [report('r1', 'HITTING', content), report('r2', 'HITTING', { csvUploads: { hittrax: { uploadIds: ['h2'] } } }), report('r3', 'CATCHING', {})];
    const groups = [
      g('h1', 'HITTRAX', '2026-11-20T23:30:00Z', ['max_exit_velo', 94, 85], ['avg_exit_velo', 99, 99]),
      g('h2', 'HITTRAX', '2026-12-10T23:30:00Z', ['max_exit_velo', 96, 88]), g('b1', 'BLAST_MOTION', '2026-12-01T00:00:00Z', ['max_bat_speed', 70, 70]),
    ];
    const rows = [
      { source: 'REPORT_r1', metricType: 'max_exit_velo', value: 97, recordedAt: new Date('2026-11-02T18:00:00Z') },
      { source: 'REPORT_r1', metricType: 'squared_up_pct', value: 80, recordedAt: new Date('2026-11-02T18:00:00Z') },
      { source: 'REPORT_r3', metricType: 'pop_time', value: 2.01, recordedAt: new Date('2026-11-02T18:00:00Z') },
    ];
    assertEqual(sessionUploadIds(reports).join(), 'h1,h2,b1', 'every file once');
    const out = buildTrendPoints(['max_exit_velo', 'avg_exit_velo', 'max_bat_speed', 'pop_time', 'squared_up_pct'], reports, groups, rows);
    assertEqual(out.max_exit_velo.map((p) => `${p.recordedAt.slice(0, 10)}=${p.value} ${p.from}`).join(),
      '2026-11-20=94 HitTrax,2026-12-05=97 Manual entry · Full Swing,2026-12-10=96 HitTrax', 'a dot each; a file on two reports is one');
    assertEqual(out.avg_exit_velo.map((p) => p.value).join(), '85,88', 'mean of the swings');
    assertEqual(out.max_bat_speed[0].recordedAt, '2026-12-01', 'a date with no time stays that day');
    assertEqual(out.pop_time.length, 1, 'other reports: one per report');
    assertEqual(out.squared_up_pct.length, 1, 'nothing a report carries is lost');
  });

  await test('Trends: the same session uploaded again is one dot; two sessions on one day stay two', () => {
    const up = (uploadId: string, start: string, evs: number[], opts: { source?: string; step?: number; metric?: string } = {}) =>
      evs.flatMap((value, i) => [
        { uploadId, source: opts.source ?? 'HITTRAX', metricType: opts.metric ?? 'max_exit_velo', value, recordedAt: new Date(Date.parse(start) + i * (opts.step ?? 20_000)) },
        { uploadId, source: opts.source ?? 'HITTRAX', metricType: 'launch_angle', value: value / 10, recordedAt: new Date(Date.parse(start) + i * (opts.step ?? 20_000)) },
      ]);
    /** As the trend charts run it: single readings only where they're needed. */
    const repeats = (...lists: Reading[][]) => {
      const sessions = splitByDay(lists.flat(), 'America/Chicago');
      const need = new Set(sessionsToCompare(sessions).map((x) => x.id));
      for (const x of sessions) if (!need.has(x.id)) delete x.readings;
      return [...findRepeats(sessions)].map((id) => id.split('|')[0]).sort().join();
    };
    const day = '2026-12-14T17:00:00.500Z';
    assertEqual(repeats(up('a', day, [85, 89, 93]), up('b', day, [85, 89, 93])), 'b', 'saved twice');
    assertEqual(repeats(up('a', day, [85, 89, 93]), up('b', '2026-12-14T17:00:20.499Z', [89, 93])), 'b', 'saved again with fewer swings (a millisecond off)');
    assertEqual(repeats(up('a', day, [85, 89, 93]), up('b', '2026-12-14T22:00:00Z', [82, 86, 91])), '', 'two sessions the same day');
    assertEqual(repeats(up('a', day, [85, 89, 93]), up('b', '2026-12-14T17:00:20.500Z', [89, 94])), '', 'one swing differs');
    assertEqual(repeats(up('a', day, [85]), up('b', '2026-12-20T17:00:00Z', [85])), '', 'one matching swing on another day is chance');
    assertEqual(repeats(up('a', day, [85, 89]), up('b', day, [85, 89], { source: 'FULL_SWING' })), '', 'two devices are two sessions');
    // A PDF whose pitches all carry the report's day, then a copy dated by its upload.
    const pdf = { source: 'TRACKMAN', step: 0, metric: 'trackman_pitch' };
    assertEqual(repeats(up('late', '2026-11-19T23:10:07Z', [80, 81, 82, 83, 85], pdf), up('real', '2026-06-13T12:00:00Z', [80, 81, 82, 83, 85], pdf)), 'late', 'the PDF\'s own date wins');
    assertEqual(repeats(up('a', '2026-06-13T12:00:00Z', [80, 81, 82], pdf), up('b', '2026-06-13T12:00:00Z', [81], pdf)), '', 'dated by day only: a shorter PDF is its own session');
    // Every session of a season in one export: a session per day, each matched on its own.
    const season = [...up('z', day, [85, 89, 93]), ...up('z', '2026-12-20T17:00:00Z', [90, 95])];
    assertEqual(repeats(season, up('a', day, [85, 89, 93])), 'z', 'the day already uploaded is the repeat; the export\'s other day stays');
    assertEqual(repeats(season, up('b', '2026-12-20T17:00:00Z', [90])), 'b', 'part of one of its days');

    const content = { csvUploads: { hittrax: { uploadIds: ['a', 'b'] } }, manualEntries: [
      { id: '1', kind: 'hittrax', date: '2026-12-20', values: { max_exit_velo: 95, distance: 300 }, savedAt: '1' },
      { id: '2', kind: 'hittrax', date: '2026-12-20', values: { distance: 300, max_exit_velo: 95 }, savedAt: '2' },
      { id: '3', kind: 'hittrax', date: '2026-12-20', values: { max_exit_velo: 96 }, savedAt: '3' },
    ] };
    const rows = [{ source: 'REPORT_r1', metricType: 'max_exit_velo', value: 96, recordedAt: new Date(day) }, { source: 'REPORT_r2', metricType: 'max_exit_velo', value: 93, recordedAt: new Date(day) }];
    const groups = splitByDay([...up('a', day, [85, 89, 93]), ...up('b', day, [85, 89, 93])], 'America/Chicago');
    const pts = buildTrendPoints(['max_exit_velo'], [report('r1', 'HITTING', content), report('r2', 'HITTING', { csvUploads: { hittrax: { uploadIds: ['b'] } } })], groups, rows, findRepeats(groups));
    assertEqual(pts.max_exit_velo.map((p) => p.value).join(), '93,95,96', 'one dot per session, one per different entry, none for a report holding only the copy');
  });

  await test('Sessions: a file covering many days is one session per day', () => {
    const swing = (at: string, value: number, over: Partial<Reading> = {}): Reading => ({ uploadId: 'u', source: 'HITTRAX', metricType: 'max_exit_velo', value, recordedAt: new Date(at), ...over });
    const ids = (rows: Reading[], tz = 'America/Chicago') => splitByDay(rows, tz).map((x) => `${x.day}:${x.metrics[0].count}`).join();
    assertEqual(ids([swing('2026-12-05T23:00:00Z', 90), swing('2026-12-03T23:00:00Z', 80), swing('2026-12-04T01:30:00Z', 84)]), '2026-12-03:2,2026-12-05:1', 'the academy\'s days, in order');
    assertEqual(ids([swing('2026-12-04T05:30:00Z', 80), swing('2026-12-04T06:20:00Z', 84)]), '2026-12-03:2', 'a session past midnight stays one');
    assertEqual(ids([swing('2026-12-03T23:30:00Z', 80), swing('2026-12-04T00:20:00Z', 84)], 'UTC'), '2026-12-03:2', 'also with no time zone set');
    assertEqual(ids([swing('2026-12-03T00:00:00Z', 80), swing('2026-12-04T00:00:00Z', 84)]), '2026-12-03:1,2026-12-04:1', 'dates with no time stay their own day');
    const tm = { source: 'TRACKMAN', metricType: 'trackman_pitch' };
    const pitches = splitByDay([swing('2026-12-03T00:00:00Z', 80, tm), swing('2026-12-04T00:00:00Z', 84, tm), swing('2026-12-04T00:00:00Z', 82, { source: 'TRACKMAN', metricType: 'fb_max_velo' })], 'UTC');
    assertEqual(pitches.map((x) => x.metrics.map((m) => `${m.metricType}=${m.max}`).join()).join(' '), 'trackman_pitch=80 trackman_pitch=84', 'the whole file\'s own averages belong to no day');

    const content = { csvUploads: { hittrax: { uploadIds: ['u'] } } };
    const pts = buildTrendPoints(['max_exit_velo', 'avg_exit_velo'], [report('r1', 'HITTING', content)], splitByDay([swing('2026-12-03T23:00:00Z', 80), swing('2026-12-03T23:05:00Z', 90), swing('2026-12-05T23:00:00Z', 88)], 'America/Chicago'), []);
    assertEqual(pts.max_exit_velo.map((p) => `${p.recordedAt.slice(0, 10)}=${p.value}`).join(), '2026-12-03=90,2026-12-05=88', 'a dot per day');
    assertEqual(pts.avg_exit_velo.map((p) => p.value).join(), '85,88', 'each day its own average');
  });
  await test('Sessions: a Blast file covering many days keeps each day', () => {
    const row = (date: string, bat: string, angle: string) => ({ Date: date, 'Bat Speed (mph)': bat, 'Attack Angle (deg)': angle });
    const parse = (rows: Record<string, string>[]) => new BlastMotionParser().parse(rows, new Date('2026-12-20')).success;
    const out = parse([row('2026-12-03', '70', '10'), row('2026-12-03', '74', '12'), row('2026-12-05', '68', '20')]);
    const max = out.find((m) => m.metricType === 'max_bat_speed')!;
    assertEqual(max.value, 74, 'the file\'s own numbers are unchanged');
    assertEqual(JSON.stringify(max.rawData), '{"type":"session_summary","days":[{"day":"2026-12-03","value":74},{"day":"2026-12-05","value":68}]}', 'best of each day');
    assertEqual(JSON.stringify(parse([row('2026-12-03', '70', '10')])[0].rawData), '{"type":"session_summary"}', 'one day: as before');
    const days = splitByDay(expandDays(out.map((m) => ({ ...m, uploadId: 'b', source: 'BLAST_MOTION', rawData: JSON.stringify(m.rawData) }))), 'America/Chicago');
    assertEqual(days.map((d) => `${d.day} ${d.metrics.map((m) => m.avg).join('/')}`).join(), '2026-12-03 74/72/11,2026-12-05 68/68/20', 'max / avg bat speed + attack angle per day');
  });
  await test('Data charts: every session on its own, with the charts it has readings for', () => {
    let n = 0;
    const m = (uploadId: string | null, source: string, metricType: string, at: string, value = 1, raw: unknown = {}): MetricRow =>
      ({ id: `m${n++}`, source, metricType, value, unit: '', recordedAt: new Date(at), rawData: JSON.stringify(raw), uploadId });
    const ball = (id: string, at: string, ev: number) => [m(id, 'HITTRAX', 'max_exit_velo', at, ev), m(id, 'HITTRAX', 'spray_z', at, ev * 2), m(id, 'HITTRAX', 'strike_zone', at, 5)];
    const pitch = (id: string | null, at: string, v: number, raw: unknown = {}) => m(id, 'TRACKMAN', 'trackman_pitch', at, v, raw);
    const uploads = new Map([['h', { reportId: 'r', reportTitle: 'Fall', fileName: 'fall.csv' }]]);
    const out = chartSessions([
      ...ball('h', '2026-12-03T23:00:00Z', 80), ...ball('h', '2026-12-03T23:01:00Z', 84), ...ball('h', '2026-12-05T23:00:00Z', 88),
      ...ball('copy', '2026-12-03T23:00:00Z', 80), ...ball('copy', '2026-12-03T23:01:00Z', 84),
      m('poi', 'HITTRAX_POI', 'poi_depth', '2026-12-05T23:00:00.200Z', 9),
      m('ev', 'HITTRAX', 'max_exit_velo', '2026-12-06T23:00:00Z', 70), m('blast', 'BLAST_MOTION', 'max_bat_speed', '2026-12-06T23:00:00Z', 70),
      m('fs', 'FULL_SWING', 'spray_angle', '2026-12-07T23:00:00Z', 5), m('fs', 'FULL_SWING', 'distance', '2026-12-07T23:00:00Z', 250), m('fs', 'FULL_SWING', 'max_exit_velo', '2026-12-07T23:00:00Z', 91),
      pitch('t', '2026-12-08T00:00:00Z', 81), pitch('t', '2026-12-09T00:00:00Z', 82), pitch('sum', '2026-12-10T12:00:00Z', 83, { pdfSource: true }),
      m('t', 'TRACKMAN', 'fb_max_velo', '2026-12-09T00:00:00Z', 82), m('sum', 'TRACKMAN', 'fb_max_velo', '2026-12-10T12:00:00Z', 83),
    ], { uploads, uploadCapture: new Map(), captures: new Map(), swingVideos: new Map() }, 'America/Chicago');
    assertEqual(out.sessions.map((x) => `${x.uploadId} ${x.from.slice(5, 10)} ${x.count} ${x.charts.join('+') || '-'}`).join(', '),
      'sum 12-10 0 -, t 12-09 1 pitches, t 12-08 1 pitches, fs 12-07 1 spray, ev 12-06 1 -, h 12-05 1 spray+zone+contact, h 12-03 2 spray+zone', 'newest first; Blast and made-up pitches have no charts');
    assertEqual(out.sessions.find((x) => x.charts.includes('contact'))!.poiUploadId, 'poi', 'the POI file joins its session');
    assertEqual(`${out.sessions[5].report} ${out.sessions[5].file}`, 'Fall fall.csv', 'names');
    assertEqual(JSON.stringify(out.repeated), '{"HITTING":1,"PITCHING":0}', 'the copy is left out');
    // An older copy left behind by a deleted report: the one on a report is shown, as on Trends.
    const five = (id: string, day: string) => [81, 82, 83, 84, 85].map((v) => pitch(id, `${day}T12:00:00Z`, v));
    const two = chartSessions([...five('old', '2026-12-01'), ...five('h', '2026-12-02')],
      { uploads, uploadCapture: new Map(), captures: new Map(), swingVideos: new Map() }, 'America/Chicago');
    assertEqual(two.sessions.map((x) => `${x.uploadId} ${x.report}`).join(), 'h Fall', 'the copy on a report wins');
  });
  await test('Trends: a report from before entries had dates plots its typed numbers on its own day', () => {
    const content = { manualBattedBall: { max_exit_velo: 91, distance: 250 }, manualHitTrax: { max_exit_velo: 93 }, manualSwingMetrics: { max_bat_speed: 0 } };
    const out = buildTrendPoints(['max_exit_velo', 'distance', 'max_bat_speed'], [report('r1', 'HITTING', content)], [], []);
    assertEqual(JSON.stringify(out.max_exit_velo), '[{"value":93,"recordedAt":"2026-11-02T18:00:00.000Z","from":"Manual entry"}]', 'one point, the higher max');
    assertEqual(out.distance.length, 1, 'distance');
    assertEqual(out.max_bat_speed, undefined, 'a blank 0 is no point');
    const pitch = saveEntry('PITCHING', {}, { kind: 'trackman', date: '2026-12-03', values: { Fastball: 87, Cutter: 89, Slider: 92 } }, ctx).content;
    const fb = buildTrendPoints(['fb_max_velo'], [report('p1', 'PITCHING', pitch)], [], []);
    assertEqual(fb.fb_max_velo.map((p) => `${p.recordedAt}=${p.value}`).join(), '2026-12-03=89', 'best fastball-family pitch');
  });
}

async function playerDataTests() {
  await test('Player Data: TrackMan re-average equals what the parsers wrote (CSV + PDF)', () => {
    const rows = [
      { Pitcher: 'Sam Arm', TaggedPitchType: 'Fastball', RelSpeed: '88.4', SpinRate: '2210', HorzBreak: '9.1', InducedVertBreak: '16.2', RelHeight: '5.9', Extension: '6.1' },
      { Pitcher: 'Sam Arm', TaggedPitchType: 'Fastball', RelSpeed: '90.1', SpinRate: '2290', HorzBreak: '10.4', InducedVertBreak: '17.0', RelHeight: '6.0', Extension: '6.3' },
      { Pitcher: 'Sam Arm', TaggedPitchType: 'Slider', RelSpeed: '79.5', SpinRate: '2500', HorzBreak: '-4.2', InducedVertBreak: '2.1', RelHeight: '5.8', Extension: '5.9' },
    ];
    const out = new TrackmanParser().parse(rows, new Date('2026-12-01'));
    const written = out.success.filter((m) => m.metricType !== 'trackman_pitch').map((m) => `${m.metricType}=${m.value}`).sort();
    const pitches = out.success.filter((m) => m.metricType === 'trackman_pitch').map((m) => m.rawData as Record<string, any>);
    assertEqual(trackmanAggregates(pitches, 'csv').map((a) => `${a.metricType}=${a.value}`).sort().join(), written.join(), 'CSV averages');
    const pdf: any[] = [];
    pushAggregates(pdf, pitches, new Date(), 'x');
    assertEqual(trackmanAggregates(pitches, 'pdf').map((a) => `${a.metricType}=${a.value}`).sort().join(),
      pdf.map((m) => `${m.metricType}=${m.value}`).sort().join(), 'PDF averages');
    const fewer = trackmanAggregates(pitches.slice(0, 1).concat(pitches[2]), 'csv');
    assertEqual(fewer.find((a) => a.metricType === 'fb_max_velo')?.value, 88.4, 'FB max drops with the 90.1 pitch gone');
  });

  await test('Player Data: TrackMan pitches listed one by one; a summary-only PDF is one session', () => {
    const real = asRows('TRACKMAN', [
      { metricType: 'trackman_pitch', value: 88.4, unit: 'mph', recordedAt: new Date('2026-12-01T18:00:00Z'), rawData: { pitchType: 'Fastball', relSpeed: 88.4, pitchNo: 1 } },
      { metricType: 'trackman_pitch', value: 90.1, unit: 'mph', recordedAt: new Date('2026-12-01T18:00:05Z'), rawData: { pitchType: 'Fastball', relSpeed: 90.1, pitchNo: 2 } },
      { metricType: 'fb_max_velo', value: 90.1, unit: 'mph', recordedAt: new Date('2026-12-01T18:00:00Z'), rawData: { source: 'trackman_aggregate', pitchCount: 2 } },
    ], 'csv1');
    const est = asRows('TRACKMAN', [
      { metricType: 'trackman_pitch', value: 51, unit: 'mph', recordedAt: new Date('2026-06-13T12:00:00Z'), rawData: { pitchType: 'Fastball', relSpeed: 51, pdfSource: true } },
      { metricType: 'trackman_pitch', value: 50, unit: 'mph', recordedAt: new Date('2026-06-13T12:00:00Z'), rawData: { pitchType: 'Fastball', relSpeed: 50, pdfSource: true } },
      { metricType: 'fb_max_velo', value: 51, unit: 'mph', recordedAt: new Date('2026-06-13T12:00:00Z'), rawData: { source: 'trackman_pdf_aggregate', pitchCount: 2 } },
    ], 'pdf1');
    const tables = metricTables([...real, ...est], emptyCtx());
    const tm = tables.find((t) => t.key === 'TRACKMAN')!;
    assertEqual(tm.points.length, 2, 'two pitches (the average row is not a point)');
    assertEqual(tm.points[0].cells.Velo, 88.4, 'velo cell');
    const ses = tables.find((t) => t.key === 'TRACKMAN_SESSION')!;
    assertEqual(ses.points.length, 1, 'one estimated session');
    assertEqual((ses.points[0].ref as any).ids.length, 3, 'deleting it takes every row of that file');
    assertEqual(ses.points[0].cells['FB Max'], 51, 'session FB max');
    assertEqual(tableForRows([real[0]]).key, 'TRACKMAN', 'one real pitch');
    assertEqual(tableForRows(est).key, 'TRACKMAN_SESSION', 'estimated session');
  });

  await test('Player Data: a HitTrax swing keeps its whole CSV row; older swings fill the columns they have', () => {
    const parsed = new HitTraxParser().parse(HITTRAX_ROWS, new Date('2026-11-03'));
    const ev = parsed.success.find((m) => m.metricType === 'max_exit_velo')!;
    assertEqual((ev.rawData as any).row?.Velo, '92.4', 'row kept on the EV reading');
    assertEqual((ev.rawData as any).type, 'session_summary', 'type unchanged');
    const rows = asRows('HITTRAX', parsed.success);
    const old = asRows('HITTRAX', [
      { metricType: 'max_exit_velo', value: 101.5, unit: 'mph', recordedAt: new Date('2026-10-01T18:00:00Z'), rawData: { type: 'session_summary' } },
      { metricType: 'launch_angle', value: 14, unit: 'deg', recordedAt: new Date('2026-10-01T18:00:00Z'), rawData: { type: 'session_summary' } },
      { metricType: 'ball_type_code', value: 2, unit: '', recordedAt: new Date('2026-10-01T18:00:00Z'), rawData: { type: 'spray_coord' } },
    ], 'u-old');
    const t = metricTables([...rows, ...old], emptyCtx()).find((x) => x.key === 'HITTRAX')!;
    assertEqual(t.points.length, 2, 'one point per batted ball (the take had no ball)');
    const full = t.points.find((p) => p.cells.Velo === 92.4)!;
    assertEqual(full.cells.Res, '1B-8', 'CSV Res column');
    assertEqual(full.cells.Batting, 'Right', 'every CSV column, even ones the app does not use');
    assertEqual((full.ref as any).ids.length, rows.length, 'deleting the swing takes all its readings');
    const older = t.points.find((p) => p.cells.Velo === 101.5)!;
    assertEqual(older.cells.LA, 14, 'LA filled into the CSV column');
    assertEqual(older.cells.Type, 'LD', 'ball type back to its letters');
    assert(/older swing/.test(t.note ?? ''), 'note says older swings lack the row');
    assert(t.columns.some((c) => c.key === 'Velo') && !t.columns.some((c) => c.key === 'velo'), 'one Velo column');
  });

  await test('Player Data: capture swings get their row (and video) back from the kept CSV', () => {
    const at = Date.parse('2026-12-03T06:13:46.000Z');
    const csv = { captureId: 'cap-1', rows: [
      { n: 4, at: at - 40, velo: 88.1, record: { '#': '4', Velo: '88.1', Res: 'F8' } },
      { n: 5, at: at + 3, velo: 69.1, record: { '#': '5', Velo: '69.1', Res: '1B-7' } },
    ] };
    assertEqual(captureRowFor(at + 5, 69.1, csv)?.n, 5, 'same EV, within a second');
    assertEqual(captureRowFor(at + 5, 70.2, csv), null, 'different EV');
    const rows = asRows('HITTRAX', [{ metricType: 'max_exit_velo', value: 69.1, unit: 'mph', recordedAt: new Date(at + 5), rawData: { type: 'session_summary' } }], 'up-cap');
    const ctx = emptyCtx();
    ctx.uploadCapture.set('up-cap', 'cap-1');
    ctx.captures.set('cap-1', csv);
    ctx.swingVideos.set('cap-1:5', [{ id: 'vid-1', title: 'HitTrax 6 Swings', startSec: 8 }]);
    const p = metricTables(rows, ctx).find((x) => x.key === 'HITTRAX')!.points[0];
    assertEqual(p.cells.Res, '1B-7', 'row from the capture CSV');
    assertEqual(p.videos[0]?.id, 'vid-1', 'the video holding this swing');
    assertEqual(p.videos[0]?.startSec, 8, 'starts at its spot in the video');
  });

  await test('Player Data: Full Swing swings split by PitchNo, not just the second', () => {
    const t0 = new Date('2026-11-02T19:49:50Z');
    const rowA = { PitchNo: '91', ExitSpeed: '88.2', BatSpeed: '61.0', Batter: 'B' };
    const rowB = { PitchNo: '92', ExitSpeed: 'null', BatSpeed: '58.3', Batter: 'B' };
    const rows = asRows('FULL_SWING', [
      { metricType: 'max_exit_velo', value: 88.2, unit: 'mph', recordedAt: t0, rawData: rowA },
      { metricType: 'bat_speed', value: 61, unit: 'mph', recordedAt: t0, rawData: rowA },
      { metricType: 'bat_speed', value: 58.3, unit: 'mph', recordedAt: t0, rawData: rowB },
    ]);
    const t = metricTables(rows, emptyCtx()).find((x) => x.key === 'FULL_SWING')!;
    assertEqual(t.points.length, 2, 'two swings in the same second');
    const b = t.points.find((p) => p.cells.PitchNo === 92)!;
    assertEqual(b.cells.ExitSpeed ?? null, null, '"null" shows blank');
    assert(/bat speed 58\.3/.test(b.label), 'label falls back to bat speed');
  });

  await test('Player Data: deleting a typed attempt redoes best + average; restore puts it back', () => {
    const spec = BOX_GROUPS[0].boxes.find((b) => b.key === 'popTime2B')!;
    const content = { catchingAssessment: { throwing: {
      popTime2B: { attempts: [2.1, 1.98, 2.05, null], best: 1.98, avg: 2.04, notes: '' },
      velocity: { attempts: [75, 77, null], best: 77, avg: 76, notes: '', csvAttempts: [73.1, 74.5] },
      csvFile: 'pop.csv',
    } } };
    const report = { id: 'r1', title: 'Catching 1', reportType: 'CATCHING', content: JSON.stringify(content), createdAt: new Date() };
    const t = contentTables([report]).find((x) => x.key === 'THROWS_CATCHING')!;
    assertEqual(t.points.length, 7, '3 pop + 2 typed velo + 2 CSV velo');
    const fastest = t.points.find((p) => p.cells.Measure === 'Pop Time 2B' && p.cells.Value === 1.98)!;
    const { content: after, undo } = removeFromContent('CATCHING', content, fastest.ref);
    const box = after.catchingAssessment.throwing.popTime2B;
    assertEqual(box.attempts[1], null, 'attempt blanked (slots kept)');
    assertEqual(box.best, 2.05, 'best is the next fastest');
    assertEqual(box.avg, 2.08, 'average of what is left');
    assertEqual(content.catchingAssessment.throwing.popTime2B.attempts[1], 1.98, 'input not changed');
    const back = restoreToContent('CATCHING', after, undo);
    assertEqual(JSON.stringify(back.catchingAssessment.throwing.popTime2B), JSON.stringify({ ...content.catchingAssessment.throwing.popTime2B }), 'restored exactly');
    let threw = '';
    try { removeFromContent('CATCHING', after, fastest.ref); } catch (e) { threw = e instanceof PointConflict ? 'conflict' : 'other'; }
    assertEqual(threw, 'conflict', 'a second delete of the same attempt is refused');
    assertEqual(recomputeBox({ attempts: [null, null] }, spec).best, null, 'empty box has no best');
  });

  await test('Player Data: CSV throw readings -- velo best keeps a higher typed throw; file name cleared with the last one', () => {
    const content = { catchingAssessment: { throwing: {
      velocity: { attempts: [77], best: 77, avg: 73.8, csvAttempts: [73.1, 74.5] }, csvFile: 'pop.csv',
    } } };
    const pts = contentTables([{ id: 'r1', title: null, reportType: 'CATCHING', content: JSON.stringify(content), createdAt: new Date() }])
      .find((x) => x.key === 'THROWS_CATCHING')!.points.filter((p) => p.cells.From === 'CSV');
    assertEqual(pts.length, 2, 'two CSV readings');
    const one = removeFromContent('CATCHING', content, pts.find((p) => p.cells.Value === 74.5)!.ref);
    assertEqual(one.content.catchingAssessment.throwing.velocity.avg, 73.1, 'CSV average from what is left');
    assertEqual(one.content.catchingAssessment.throwing.velocity.best, 77, 'higher typed velo still wins');
    const two = removeFromContent('CATCHING', one.content, pts.find((p) => p.cells.Value === 73.1)!.ref);
    assertEqual(two.content.catchingAssessment.throwing.velocity.csvAttempts, undefined, 'no CSV readings left');
    assertEqual(two.content.catchingAssessment.throwing.csvFile, null, 'file name cleared');
    assertEqual(two.content.catchingAssessment.throwing.velocity.avg, 77, 'typed average again');
    const back = restoreToContent('CATCHING', restoreToContent('CATCHING', two.content, two.undo), one.undo);
    assertEqual(JSON.stringify(back.catchingAssessment.throwing.velocity.csvAttempts), '[73.1,74.5]', 'readings back in order');
    assertEqual(back.catchingAssessment.throwing.csvFile, 'pop.csv', 'file name back');
  });

  await test('Player Data: a typed block clears whole and restores; a retyped box blocks the restore', () => {
    const content = { manualHitTrax: { max_exit_velo: '98.2', avg_exit_velo: 85, launch_angle: '' }, manualEntryModes: { hittrax: true } };
    const report = { id: 'r9', title: 'Assessment 1', reportType: 'HITTING', content: JSON.stringify(content), createdAt: new Date() };
    const t = contentTables([report]).find((x) => x.key === 'TYPED_HITTRAX')!;
    assertEqual(t.points.length, 1, 'one typed block');
    assertEqual(t.points[0].cells['Max Exit Velo'], 98.2, 'typed value shown');
    const { content: after, undo } = removeFromContent('HITTING', content, t.points[0].ref);
    assertEqual(after.manualHitTrax.max_exit_velo, null, 'cleared');
    assertEqual(after.manualEntryModes.hittrax, true, 'nothing else touched');
    assertEqual(restoreToContent('HITTING', after, undo).manualHitTrax.max_exit_velo, '98.2', 'restored as typed');
    let threw = false;
    try { restoreToContent('HITTING', { manualHitTrax: { max_exit_velo: 99 } }, undo); } catch (e) { threw = e instanceof PointConflict; }
    assert(threw, 'a newly typed number is never overwritten');
    let stale = false;
    try { removeFromContent('HITTING', { manualHitTrax: { max_exit_velo: '97' } }, t.points[0].ref); } catch (e) { stale = e instanceof PointConflict; }
    assert(stale, 'a block edited since the page loaded is not deleted');
  });

  await test('Player Data: a MOVE catch comes out and goes back in its place', () => {
    const content = { moveReceiving: { version: 1, sessions: [{ sessionId: 's1', catchCount: 2, catches: [
      { catchId: 'c1', number: 1, metrics: { gloveSpeedMph: 8.8 }, video: { url: 'https://example.com/c1.mp4' } },
      { catchId: 'c2', number: 2, metrics: { gloveSpeedMph: 9.4 }, video: null },
    ] }] } };
    const t = contentTables([{ id: 'r2', title: 'C', reportType: 'CATCHING', content: JSON.stringify(content), createdAt: new Date() }]).find((x) => x.key === 'MOVE')!;
    assertEqual(t.points.length, 2, 'two catches');
    assertEqual(t.points.find((p) => p.cells.Catch === 1)!.videos[0]?.url, 'https://example.com/c1.mp4', 'catch video listed');
    const { content: after, undo } = removeFromContent('CATCHING', content, t.points.find((p) => p.cells.Catch === 1)!.ref);
    assertEqual(after.moveReceiving.sessions[0].catchCount, 1, 'count follows');
    const back = restoreToContent('CATCHING', after, undo);
    assertEqual(back.moveReceiving.sessions[0].catches.map((c: any) => c.catchId).join(), 'c1,c2', 'back in its place');
  });
}

async function trackmanVideoTests() {
  /* Reading the athlete's name off a TrackMan video (trackman-video-read.ts).
     Reads below copy the misreads tesseract made on the sample clips
     (2026-12-16) -- the baseball icon read as junk, a stray space mid-word --
     with the real athlete's name swapped for a made-up one. */
  const roster = [
    { playerId: 'A', name: 'Nick Steinbacher' },
    { playerId: 'B', name: 'Nick Steif' },
    { playerId: 'C', name: 'Nick Steife' },
    { playerId: 'D', name: 'Rick Steinbocher' },
    { playerId: 'E', name: 'Jack Bacher' },
    { playerId: 'F', name: 'Nick Smith' },
    { playerId: 'G', name: 'Smith' },
  ];
  await test('TrackMan video: an exact name wins through the icon junk and a stray space', () => {
    assertEqual(matchName('¢d Nick Steinbacher', roster).playerId, 'A', 'icon junk');
    assertEqual(matchName('A | @d Nick Steinbacher', roster).how, 'exact', 'more junk');
    assertEqual(matchName('0 Nick Ste Lnbacher', roster).how, 'close', 'a misread letter is only close');
    assertEqual(matchName('@d Nick St einbacher', roster).how, 'exact', 'stray space');
    assertEqual(matchName('hg) Nick Steife', roster).playerId, 'C', 'look-alike names are told apart');
  });
  await test('TrackMan video: a near miss must be clearly nearest one athlete', () => {
    const m = matchName('Nick Steinbachr', roster);
    assertEqual(m.how, 'close', 'one letter off');
    assertEqual(m.playerId, 'A', 'nearest');
    assertEqual(matchName('Nick Steifx', roster).how, 'ambiguous', 'as near Steif as Steife');
    assertEqual(matchName('Nick Steix', roster).playerId, 'B', 'one letter from Steif, two from Steife');
    assertEqual(matchName('Nick Stxixe', roster).how, 'none', 'short names allow only 1 letter off');
    assertEqual(matchName('Smith', roster).how, 'none', 'one-word roster names are never matched');
    assertEqual(matchName('', roster).how, 'none', 'nothing read');
  });
  await test('TrackMan video: the frames vote', () => {
    assertEqual(decideAthlete(['¢d Nick Steinbacher', 'd Nice Sgeuzbarorvig'], roster).status, 'matched', 'one exact frame is enough');
    assertEqual(decideAthlete(['Nick Steinbacher', 'Nick Steife'], roster).status, 'unknown', 'two athletes named exactly = a coach picks');
    const c = decideAthlete(['Nick Steinbachr', 'Nick Ste Lnbacher'], roster);
    assertEqual(c.status, 'check', 'only near misses = check');
    assertEqual(c.playerId, 'A', 'suggested athlete');
    assertEqual(decideAthlete(['SES )', ''], roster).status, 'unknown', 'nothing usable');
    assertEqual(decideAthlete(['zzz Bob Jones'], roster).read, 'Zzz Bob Jones', 'what was read is shown tidied');
    assertEqual(decideAthlete(['hg) Bob Jones', 'Bos Jomes Xx'], roster).read, 'Bob Jones', 'first frame, icon junk dropped');
    assertEqual(decideAthlete(['Bos Jomes', '@d Bob Jones', 'Bob Jones'], roster).read, 'Bob Jones', 'the read most frames agree on');
  });
  await test('TrackMan video: pitch type, speed and title', () => {
    assertEqual(readPitchType('PITCH | FASTBALL'), 'Fastball', 'fastball');
    assertEqual(readPitchType('PITCH | CHANGEUP'), 'Changeup', 'changeup');
    assertEqual(readPitchType('PITCH | CURVEBALI'), 'Curveball', 'one letter off');
    assertEqual(readPitchType('PITCH | ---'), null, 'unreadable');
    assertEqual(readSpeed('87.0'), '87.0', 'speed');
    assertEqual(readSpeed('871.0'), null, 'impossible speed');
    assertEqual(readSpeed('8.7'), null, 'too few digits');
    assertEqual(majority(['86.7', '81.0', '86.7', null]), '86.7', 'majority');
    assertEqual(videoTitle('Fastball', '87.0'), 'TrackMan · Fastball · 87.0 mph', 'title');
    assertEqual(videoTitle(null, null), 'TrackMan Pitch', 'nothing read');
    assertEqual(normRead('José  O’Neil!'), 'jose oneil', 'accents + apostrophes');
  });
  await test('TrackMan video: boxes stay inside the frame, ink is black on white', () => {
    const b = pixelBox(NAME_BOX, 1146, 1280);
    assert(b.x + b.w <= 1146 && b.y + b.h <= 1280, 'name box inside');
    assert(pixelBox(SPEED_BOX, 10, 10).w >= 1 && pixelBox(PITCH_BOX, 1, 1).h >= 1, 'tiny frames');
    const px = new Uint8ClampedArray([250, 250, 250, 255, 30, 140, 30, 128]);
    inkRgba(px, { keep: 'light', level: 215 });
    assertEqual(Array.from(px).join(','), '0,0,0,255,255,255,255,255', 'white letters -> ink, turf -> paper');
  });
  await test('TrackMan video: reading stops once the name is sure and two speeds agree', async () => {
    let reads = 0;
    const reader: FrameReader = {
      has: async () => true,
      read: async (_at, box) => {
        reads++;
        if (box === NAME_BOX) return '¢d Nick Steinbacher';
        if (box === SPEED_BOX) return '87.0';
        return 'PITCH | FASTBALL';
      },
    };
    const r = await readVideo(reader, roster);
    assertEqual(r.athlete.playerId, 'A', 'athlete');
    assertEqual(r.title, 'TrackMan · Fastball · 87.0 mph', 'title');
    assertEqual(r.nameReads.length, 2, 'two frames were enough');
    assert(reads <= 10, `few reads (${reads})`);
    const none = await readVideo({ has: async () => false, read: async () => '' }, roster);
    assertEqual(none.athlete.status, 'unknown', 'no frames = unknown');
  });
  await test('TrackMan video: a name not on the roster shows the read the passes agree on', async () => {
    /* Like the reads off a half-size export (2026-12-17): the first pass is rough. */
    const passes = ['9d Nw Stbne', '© Nick Steinbacher', '@9d Nick Steinbacher', '() Nick Steinbacher', '«a 13: Nick Steinbacher = MN'];
    let i = 0;
    const reader: FrameReader = {
      has: async () => true,
      read: async (_at, box) => (box === NAME_BOX ? passes[i++ % passes.length] : ''),
    };
    const r = await readVideo(reader, roster.filter((x) => x.playerId !== 'A' && x.playerId !== 'D'));
    assertEqual(r.athlete.status, 'unknown', 'not on the roster');
    assertEqual(r.athlete.read, 'Nick Steinbacher', 'shown read');
    assert(r.nameReads.every((x) => x !== '9d Nw Stbne'), 'the rough first try is not kept');
  });
  await test('TrackMan video: ffmpeg opens emailed files only as H.264/HEVC .mov/.mp4 from disk, one thread', () => {
    const args = ffmpegInput('x.mov').join(' ');
    assert(args.includes('-protocol_whitelist file'), 'disk only (no web addresses)');
    assert(args.includes('-codec_whitelist h264,hevc'), 'H.264 / HEVC decoders only');
    assert(args.includes('-f mov'), 'QuickTime / MP4 only');
    assert(args.includes('-threads 1'), 'one thread (memory on the 512 MB server)');
    assert(args.endsWith('-i x.mov'), 'the limits come before the file');
  });
  await test('TrackMan video: the ffmpeg download is pinned by SHA-256 for Linux and Windows', () => {
    const s = readFileSync(path.join(__dirname, '../scripts/get-ffmpeg.js'), 'utf8');
    assertEqual((s.match(/sha256: '[0-9a-f]{64}'/g) || []).length, 2, 'both builds pinned');
    assert(/hash !== build\.sha256/.test(s), 'a mismatched download is refused');
  });
  await test('TrackMan video: the web app has the same reader', () => {
    const api = readFileSync(path.join(__dirname, '../src/modules/integrations/trackman-video/trackman-video-read.ts'), 'utf8');
    const web = readFileSync(path.join(__dirname, '../../web/src/lib/trackman-video-read.ts'), 'utf8');
    assert(api.replace(/\r\n/g, '\n') === web.replace(/\r\n/g, '\n'), 'apps/web/src/lib/trackman-video-read.ts must match the API copy');
  });
}

async function playerDataFormCopyTests() {
  /* The report editor re-opens Catching / Infield / Outfield from its saved
     form copy (content.*FormData) and rebuilds the assessment from it on
     save -- so a delete must change the copy too, or the next save brings
     the point back. */
  await test('Player Data: a typed catching attempt leaves the form copy too, and comes back to it', () => {
    const content = {
      catchingAssessment: { throwing: { popTime2B: { attempts: [2.1, 1.98, null], best: 1.98, avg: 2.04, notes: '' } } },
      catchingFormData: { throwing: { popTime2B: { attempts: ['2.10', '1.98', ''], notes: '' }, csv: null } },
    };
    const t = contentTables([{ id: 'r1', title: 'C', reportType: 'CATCHING', content: JSON.stringify(content), createdAt: new Date() }])
      .find((x) => x.key === 'THROWS_CATCHING')!;
    const p = t.points.find((x) => x.cells.Value === 1.98)!;
    const { content: after, undo } = removeFromContent('CATCHING', content, p.ref);
    assertEqual(after.catchingFormData.throwing.popTime2B.attempts[1], '', 'form box blanked');
    assertEqual(after.catchingFormData.throwing.popTime2B.attempts[0], '2.10', 'other form boxes untouched');
    const back = restoreToContent('CATCHING', after, undo);
    assertEqual(back.catchingFormData.throwing.popTime2B.attempts[1], '1.98', 'form box restored as typed');
    let threw = false;
    const retyped = JSON.parse(JSON.stringify(after));
    retyped.catchingFormData.throwing.popTime2B.attempts[1] = '2.00';
    try { restoreToContent('CATCHING', retyped, undo); } catch (e) { threw = e instanceof PointConflict; }
    assert(threw, 'a number typed in the editor since blocks the restore');
  });

  await test('Player Data: a CSV pop reading leaves the form CSV (right throw), last one drops it, restore rebuilds it', () => {
    const content = {
      catchingAssessment: { throwing: {
        popTime2B: { attempts: [null], best: 1.95, avg: 1.97, csvAttempts: [1.95, 1.99] },
        exchangeTime: { attempts: [null], best: 0.71, avg: 0.71, csvAttempts: [0.71] },
        csvFile: 'pop.csv',
      } },
      catchingFormData: { throwing: { popTime2B: { attempts: [''], notes: '' }, exchangeTime: { attempts: [''], notes: '' }, csv: {
        fileName: 'pop.csv',
        throws: [{ pop: null, exchange: 0.71, velocity: null }, { pop: 1.95, exchange: null, velocity: null }, { pop: 1.99, exchange: null, velocity: null }],
      } } },
    };
    const pts = contentTables([{ id: 'r1', title: 'C', reportType: 'CATCHING', content: JSON.stringify(content), createdAt: new Date() }])
      .find((x) => x.key === 'THROWS_CATCHING')!.points.filter((x) => x.cells.From === 'CSV');
    const pop199 = pts.find((x) => x.cells.Measure === 'Pop Time 2B' && x.cells.Value === 1.99)!;
    const a = removeFromContent('CATCHING', content, pop199.ref);
    assertEqual(a.content.catchingFormData.throwing.csv.throws[2].pop, null, 'the throw holding 1.99 lost its pop');
    assertEqual(a.content.catchingFormData.throwing.csv.throws[1].pop, 1.95, 'the other throw kept its pop');
    // Rebuild the remaining readings the way the editor does on save.
    const formPops = a.content.catchingFormData.throwing.csv.throws.map((t: any) => t.pop).filter((n: any) => typeof n === 'number' && n > 0);
    assertEqual(JSON.stringify(formPops), JSON.stringify(a.content.catchingAssessment.throwing.popTime2B.csvAttempts), 'form and report agree');
    const pop195 = pts.find((x) => x.cells.Measure === 'Pop Time 2B' && x.cells.Value === 1.95)!;
    const b = removeFromContent('CATCHING', a.content, pop195.ref);
    const ex = pts.find((x) => x.cells.Measure === 'Exchange Time')!;
    const c = removeFromContent('CATCHING', b.content, ex.ref);
    assertEqual(c.content.catchingFormData.throwing.csv, null, 'form CSV dropped with its last reading');
    assertEqual(c.content.catchingAssessment.throwing.csvFile, null, 'report file name cleared too');
    const back = restoreToContent('CATCHING', restoreToContent('CATCHING', restoreToContent('CATCHING', c.content, c.undo), b.undo), a.undo);
    assertEqual(JSON.stringify(back.catchingFormData.throwing.csv), JSON.stringify(content.catchingFormData.throwing.csv), 'form CSV back exactly');
    assertEqual(JSON.stringify(back.catchingAssessment.throwing), JSON.stringify(content.catchingAssessment.throwing), 'report back exactly');
    // A different CSV loaded since: the old reading is not mixed into it.
    const other = JSON.parse(JSON.stringify(a.content));
    other.catchingAssessment.throwing.csvFile = 'new.csv';
    let threw = false;
    try { restoreToContent('CATCHING', other, a.undo); } catch (e) { threw = e instanceof PointConflict; }
    assert(threw, 'a different CSV blocks the restore');
  });

  await test('Player Data: Arm Strength throws listed one by one; delete redoes Max + Avg in report and form', () => {
    const content = {
      infieldAssessment: { manualSnapshot: {
        armStrength: { primary: 84, secondary: 81.7, tertiary: null },
        range: { primary: 6.9, secondary: 1.6 },
      } },
      infieldFormData: { manualSnapshot: {
        armStrength: { primary: '84', secondary: '81.7', throws: ['80', '84', '81', '', '', '', '', ''], overallGrade: '', notes: '' },
        range: { primary: '6.9', secondary: '1.6', overallGrade: '', notes: '' },
      } },
    };
    const report = { id: 'r5', title: 'Infield 1', reportType: 'INFIELD', content: JSON.stringify(content), createdAt: new Date() };
    const tables = contentTables([report]);
    const throwsT = tables.find((x) => x.key === 'THROWS_INFIELD')!;
    assertEqual(throwsT.points.filter((p) => p.cells.Measure === 'Arm Strength throw').length, 3, 'three typed throws listed');
    const snap = tables.find((x) => x.key === 'TYPED_INFIELD')!.points[0];
    assertEqual(snap.cells['Max Velocity'], undefined, 'Max (worked out from the throws) not listed twice');
    assertEqual(snap.cells['60 Yard Dash'], 6.9, 'the other typed numbers still are');
    const top = throwsT.points.find((p) => p.cells.Value === 84)!;
    const { content: after, undo } = removeFromContent('INFIELD', content, top.ref);
    assertEqual(after.infieldAssessment.manualSnapshot.armStrength.primary, 81, 'report max from what is left');
    assertEqual(after.infieldAssessment.manualSnapshot.armStrength.secondary, 80.5, 'report avg from what is left');
    assertEqual(after.infieldFormData.manualSnapshot.armStrength.primary, '81', 'form max (editor rule)');
    assertEqual(after.infieldFormData.manualSnapshot.armStrength.secondary, '80.5', 'form avg (editor rule)');
    assertEqual(after.infieldFormData.manualSnapshot.armStrength.throws[1], '', 'form throw blanked');
    const back = restoreToContent('INFIELD', after, undo);
    assertEqual(JSON.stringify(back), JSON.stringify(content), 'restored exactly');
    // Clearing the typed snapshot block clears the form copy's boxes too.
    const cleared = removeFromContent('INFIELD', content, snap.ref);
    assertEqual(cleared.content.infieldFormData.manualSnapshot.range.primary, '', 'form 60 yd box blanked');
    assertEqual(cleared.content.infieldAssessment.manualSnapshot.range.primary, null, 'report 60 yd cleared');
    assertEqual(cleared.content.infieldAssessment.manualSnapshot.armStrength.primary, 84, 'Arm Strength (from throws) untouched');
    assertEqual(JSON.stringify(restoreToContent('INFIELD', cleared.content, cleared.undo)), JSON.stringify(content), 'block restored exactly');
  });

  await test('Player Data: references from the browser are checked field by field', () => {
    assert(cleanRef({ kind: 'metrics', ids: ['a', 'b'] }) != null, 'good metrics ref');
    assertEqual(cleanRef({ kind: 'metrics', ids: ['a', 'a'] }), null, 'repeated ids refused');
    assertEqual(cleanRef({ kind: 'metrics', ids: [] }), null, 'no ids refused');
    assertEqual(cleanRef({ kind: 'box', reportId: 'r', path: 'catchingAssessment.throwing.notes', list: 'attempts', index: 0, value: 2 }), null, 'unknown box refused');
    assertEqual(cleanRef({ kind: 'box', reportId: 'r', path: 'catchingAssessment.throwing.popTime2B', list: 'constructor', index: 0, value: 2 }), null, 'odd list refused');
    assertEqual(cleanRef({ kind: 'box', reportId: 'r', path: 'catchingAssessment.throwing.popTime2B', list: 'attempts', index: '0', value: 2 }), null, 'string index refused');
    assert(cleanRef({ kind: 'box', reportId: 'r', path: 'catchingAssessment.throwing.popTime2B', list: 'attempts', index: 0, value: 2 }) != null, 'good box ref');
    assertEqual(cleanRef({ kind: 'typed', reportId: 'r', block: '__proto__', check: '[]' }), null, 'unknown block refused');
    assertEqual(cleanRef({ kind: 'armThrow', reportId: 'r', root: 'catchingAssessment', index: 0, value: 80 }), null, 'arm throw only on infield / outfield');
    assertEqual(cleanRef(null), null, 'nothing refused');
  });

  await test('Player Data: an expired MOVE video link is left out', () => {
    const content = { moveReceiving: { version: 1, sessions: [{ sessionId: 's1', catchCount: 1, catches: [
      { catchId: 'c1', number: 1, metrics: {}, video: { url: 'https://example.com/c1.mp4', expiresAt: '2026-12-01T00:00:00Z' } },
    ] }] } };
    const report = { id: 'r2', title: 'C', reportType: 'CATCHING', content: JSON.stringify(content), createdAt: new Date() };
    assertEqual(contentTables([report], Date.parse('2026-12-14')).find((x) => x.key === 'MOVE')!.points[0].videos.length, 0, 'expired');
    assertEqual(contentTables([report], Date.parse('2026-11-28')).find((x) => x.key === 'MOVE')!.points[0].videos.length, 1, 'still live');
  });
}

async function run() {
  console.log('Running API unit tests...\n');

  await jwtTests();
  await parserRegistryTests();
  await blastParserTests();
  await trackmanParserTests();
  await trackmanPdfTests();
  await hittraxParserTests();
  await sendLimiterTests();
  await ownershipTests();
  await dayStartTests();
  await inboxTests();
  await hittraxTests();
  await cageTests();
  await moveSessionTests();
  await liftingTests();
  await studiesTests();
  await renditionTests();
  await valdTests();
  await presignCapTests();
  await leaderboardTests();
  await academyPercentileTests();
  await highSchoolTests();
  await collegeTests();
  await metricLimitsTests();
  await playerDataTests();
  await manualEntryTests();
  await playerDataFormCopyTests();
  await trackmanVideoTests();

  console.log('\n' + '='.repeat(60));
  for (const r of results) {
    const icon = r.pass ? '✅' : '❌';
    console.log(`${icon} ${r.name}${r.pass ? '' : ' — ' + r.detail}`);
  }
  const passed = results.filter(r => r.pass).length;
  const failed = results.filter(r => !r.pass).length;
  console.log('='.repeat(60));
  console.log(`${passed} passed, ${failed} failed`);
  console.log('='.repeat(60));

  process.exit(failed > 0 ? 1 : 0);
}

run().catch(err => {
  console.error('Test runner crashed:', err);
  process.exit(1);
});
