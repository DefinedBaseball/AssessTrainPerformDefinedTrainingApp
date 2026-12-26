/**
 * API Client for the Player Development Web App
 * Uses Next.js rewrites to proxy /api/* to the NestJS backend.
 */

import type { FacilitySlot, FacilityProgram } from './facility-schedule';

const TOKEN_KEY = 'pdapp_token';

export function getAuthToken(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem(TOKEN_KEY);
}

export function setAuthToken(token: string | null) {
  if (typeof window === 'undefined') return;
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

/* Identical GETs that are still in flight share one network request.
   Several sections of a page often ask for the same thing at the same
   moment (the Hitting tab asked for one metrics list three times at once).
   Only CONCURRENT requests are shared -- nothing is cached once the
   response lands, so a later call always sees fresh data. Each caller
   parses its own copy of the body, so no two callers share an object. */
const inFlightGets = new Map<string, Promise<string>>();

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const token = getAuthToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options?.headers as Record<string, string>) || {}),
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const shareable = (!options?.method || options.method.toUpperCase() === 'GET')
    && !options?.body && !options?.signal && !options?.headers;
  if (!shareable) return send<T>(path, { ...options, headers });

  const key = `${token ?? ''} ${path}`;
  let pending = inFlightGets.get(key);
  if (!pending) {
    pending = fetchText(path, { ...options, headers })
      .finally(() => inFlightGets.delete(key));
    inFlightGets.set(key, pending);
  }
  return JSON.parse(await pending) as T;
}

async function send<T>(path: string, init: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, init);
  if (!res.ok) throw await toError(res);
  return res.json();
}

async function fetchText(path: string, init: RequestInit): Promise<string> {
  const res = await fetch(`/api${path}`, init);
  if (!res.ok) throw await toError(res);
  return res.text();
}

async function toError(res: Response): Promise<Error> {
  const body = await res.text();
  // Extract the human-readable message from NestJS error JSON
  let msg = body;
  try {
    const parsed = JSON.parse(body);
    if (parsed.message) msg = parsed.message;
  } catch { /* use raw body */ }
  /* The rate limiter's stock 429 reads "ThrottlerException: Too Many
     Requests"; say what it means instead. 429s that carry their own message
     (the login lockout) keep it. */
  if (res.status === 429 && /ThrottlerException|Too Many Requests/i.test(String(msg))) {
    msg = "You're doing that too quickly. Please wait a few minutes and try again.";
  }
  /* Carry the HTTP status so callers can tell "not signed in" (401) from a
     server that is down or restarting. */
  const err = new Error(msg) as Error & { status?: number };
  err.status = res.status;
  return err;
}

// ---- Types ----

export interface Player {
  id: string;
  userId: string;
  firstName: string;
  lastName: string;
  positions: string;
  /** Coach roster categories, comma-separated codes (see lib/athlete-types.ts).
   *  Drives the Athlete Hub type filter. `updatePlayer` (Partial<Player>) accepts
   *  it automatically. */
  athleteTypes: string;
  /** JSON array of profile tab keys hidden on this athlete's profile (the
   *  coach's eye toggle). Null = never set → the app default. */
  hiddenTabs?: string | null;
  /** JSON array of extra Training Calendar areas switched on for this
   *  athlete ("infield" | "outfield" | "catching" | "strength"). */
  calendarTabs?: string | null;
  /** JSON weekly facility time slots -- see lib/facility-schedule. */
  facilitySchedule?: string | null;
  /** Season stats JSON (Player Summary → Stats) -- see lib/season-stats. */
  seasonStats?: string | null;
  /** Background answers shown under Goals in Edit Profile. */
  trainingHistory?: string | null;
  trainingAvailability?: string | null;
  otherSports?: string | null;
  injuryHistory?: string | null;
  profilePhoto: string | null;
  heightInches: number | null;
  weightLbs: number | null;
  gradYear: number | null;
  collegeCommit: string | null;
  pbrNational: number | null;
  pbrState: number | null;
  pbrPosition: number | null;
  pgScore: number | null;
  bats: string | null;
  throws: string | null;
  highSchool: string | null;
  /** The college they currently play for. NOT `collegeCommit`, which is the
   *  recruiting commitment behind the dashboard's Committed count. */
  college?: string | null;
  clubTeam: string | null;
  /** Pro club, for athletes who have signed. Distinct from `college`: the
   *  Client Directory's Team column and the PDF cover both read College. */
  professionalTeam?: string | null;
  birthDate: string | null;
  /** Coach-set secondary ID outside apps (MOVE) can send instead of the email. */
  athleteCode?: string | null;
  /** Guardian contact. Distinct from the athlete's own login email, which
   *  lives on the linked `user` below. */
  parentEmail?: string | null;
  parentPhone?: string | null;
  /** JSON-encoded map of `{ [aggregateSectionKey]: notesText }` rendered
   *  as per-section Notes bubbles under the Tool Grades panel on the
   *  Player Summary tab. Coach-editable; player view is read-only. */
  developmentNotes?: string | null;
  playingLevelGoal?: string | null;
  mainGoal?: string | null;
  /** Coach-picked Player Summary charts: JSON { sectionKey: [metricKey, …] }. */
  summaryCharts?: string | null;
  goals?: string | null;
  longTermGoals?: string | null;
  /** The linked account. `email` and `phone` are the athlete's own contact
   *  details — they live on User, not Player, so the Client Directory reads
   *  them from here. */
  user?: {
    id?: string;
    email: string;
    role: string;
    phone?: string | null;
    /** Set while a set-password invite is out and the athlete hasn't set up
     *  their account yet (Athletes → Pending Invites). */
    invitedAt?: string | null;
    /** "ACTIVE" | "LOCKED" | "PENDING" | "DECLINED". LOCKED = a coach paused
     *  them: no login, and Apply Calendar skips them. */
    status?: string;
    /** Set while the athlete's account deletion request awaits an admin. */
    deletionRequestedAt?: string | null;
  };
}

export interface Metric {
  id: string;
  playerId: string;
  source: string;
  metricType: string;
  value: number;
  unit: string;
  recordedAt: string;
  rawData: string | null;
}

export interface CsvUploadResult {
  message: string;
  uploadId: string;
  detectedSource: string;
  confidence: number;
  totalRows: number;
  metricsCreated: number;
  playersMatched: string[];
  playersUnmatched: string[];
  errors: { row: number; message: string }[];
}

export interface LeaderboardEntry {
  id: string;
  gradYear: number;
  metricType: string;
  playerId: string;
  value: number;
  rank: number;
  player?: Player;
}

export interface Video {
  id: string;
  playerId: string;
  title: string;
  category: string;
  originalUrl: string | null;
  hlsUrl: string | null;
  thumbnailUrl: string | null;
  durationSec: number | null;
  status: string;
  createdAt: string;
  annotations?: any[];
  voiceOvers?: any[];
}

// ---- Auth ----

export interface AuthResponse {
  token: string;
  id: string;
  email: string;
  role: string;
  coachLevel?: string | null; // "ADMIN" | "COACH" | "VIEWER" | null (players)
  status: string; // "ACTIVE" | "PENDING" | "DECLINED"
  name?: string | null;
  playerId: string | null;
}

export async function login(email: string, password: string) {
  return request<AuthResponse>(
    '/auth/login',
    { method: 'POST', body: JSON.stringify({ email, password }) },
  );
}

/** Request a password-reset email. Always resolves { ok: true } — the API
 *  never reveals whether the email maps to an account. */
export async function requestPasswordReset(email: string) {
  return request<{ ok: boolean }>(
    '/auth/forgot-password',
    { method: 'POST', body: JSON.stringify({ email }) },
  );
}

/** Complete a password reset with the emailed token + a new password. */
export async function resetPassword(token: string, newPassword: string) {
  return request<{ ok: boolean }>(
    '/auth/reset-password',
    { method: 'POST', body: JSON.stringify({ token, newPassword }) },
  );
}

/** Athlete: ask for their account and data to be deleted (an admin confirms). */
export async function requestAccountDeletion(password: string) {
  return request<AccountProfile>('/auth/delete-request', { method: 'POST', body: JSON.stringify({ password }) });
}

/** Athlete: withdraw a deletion request. */
export async function cancelAccountDeletion() {
  return request<AccountProfile>('/auth/delete-request', { method: 'DELETE' });
}

/** Admin: permanently delete an athlete who asked for it. */
export async function deleteAthleteAccount(playerId: string) {
  return request<{ ok: boolean; deleted: string }>(`/players/${playerId}/account`, { method: 'DELETE' });
}

/** Admin: permanently delete any athlete account and its data (no request
 *  needed) -- Edit Profile and the Athlete Hub list. */
export async function deleteAthlete(playerId: string) {
  return request<{ ok: boolean; deleted: string }>(`/players/${playerId}`, { method: 'DELETE' });
}

/* ── Parent logins ── */

export interface ParentAthlete {
  id: string;
  firstName: string;
  lastName: string;
  gradYear: number | null;
  positions: string;
  profilePhoto: string | null;
}
export interface ParentProfile {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  birthDate: string | null;
  hometown: string | null;
  athletes: ParentAthlete[];
  /** Link Athlete requests waiting on an admin ("John S."). */
  pendingRequests: { id: string; name: string; gradYear: number | null }[];
}
export interface LinkedParent {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  hasSignedIn: boolean;
}

/** Parent: own profile + linked athletes. */
export async function getMyParentProfile() {
  return request<ParentProfile>('/parents/me');
}

/** Parent: update own details (never email, never athlete data). */
export async function updateMyParentProfile(data: {
  firstName?: string; lastName?: string; phone?: string; birthDate?: string; hometown?: string;
}) {
  return request<ParentProfile>('/parents/me', { method: 'PUT', body: JSON.stringify(data) });
}

/** Parent (Settings): permanently delete their own parent login. */
export async function deleteMyParentAccount(password: string) {
  return request<{ ok: boolean }>('/parents/me/delete', { method: 'POST', body: JSON.stringify({ password }) });
}

/** Public: a parent creates their own account (then signs in). With a
 *  coach's invite code, the invited athletes are linked straight away. */
export async function signupParent(data: {
  firstName: string; lastName: string; email: string; phone?: string; password: string; inviteCode?: string;
}) {
  return request<{ ok: boolean; linked?: number }>('/parents/signup', { method: 'POST', body: JSON.stringify(data) });
}

/** Public: the email + name a parent invite link pre-fills. */
export async function getParentInvite(code: string) {
  return request<{ email: string; name: string | null }>(`/parents/invite/${encodeURIComponent(code)}`);
}

/** Coach (Athlete Hub -> Add Parent -> Email): send a sign-up link that links
 *  the chosen athletes. An existing parent login is just linked instead. */
export async function inviteParent(data: { email: string; name?: string; playerIds: string[] }) {
  return request<{ emailed: boolean; alreadyParent: boolean; linked: number; to: string }>('/parents/invite', {
    method: 'POST', body: JSON.stringify(data),
  });
}

/** Coach (Athlete Hub -> Add Parent -> Manual): create a parent login. */
export async function createParentManual(data: {
  firstName: string; lastName: string; email: string; phone?: string; birthDate?: string;
  hometown?: string; password: string; playerIds: string[];
}) {
  return request<{ ok: boolean; linked: number }>('/parents/manual', { method: 'POST', body: JSON.stringify(data) });
}

/** Parent: athletes whose Parent Email matches their login ("John S."). */
export async function getParentLinkCandidates() {
  return request<{ id: string; name: string; gradYear: number | null }[]>('/parents/me/link-candidates');
}

/** Parent: ask an admin to link these athletes. */
export async function requestParentLinks(playerIds: string[]) {
  return request<ParentProfile>('/parents/me/link-requests', { method: 'POST', body: JSON.stringify({ playerIds }) });
}

/** Admin (bell): allow / deny a parent link request. */
export async function approveParentLink(requestId: string) {
  return request<{ ok: boolean }>(`/parents/link-requests/${requestId}/approve`, { method: 'POST' });
}
export async function denyParentLink(requestId: string) {
  return request<{ ok: boolean }>(`/parents/link-requests/${requestId}/deny`, { method: 'POST' });
}

/** Coach: other athletes whose Parent Email matches (the "also link?" list). */
export async function getMatchingAthletes(email: string, excludePlayerId?: string) {
  const q = new URLSearchParams({ email });
  if (excludePlayerId) q.set('exclude', excludePlayerId);
  return request<{ id: string; firstName: string; lastName: string; gradYear: number | null }[]>(`/parents/matching-athletes?${q}`);
}

/** Coach: parent logins linked to an athlete. */
export async function getParentsForPlayer(playerId: string) {
  return request<LinkedParent[]>(`/parents/for-player/${playerId}`);
}

/** Coach: create a parent login (or link an existing parent login with that
 *  email -- its password is left alone). */
export async function createParentLogin(data: {
  playerId: string; email: string; password?: string; firstName?: string; lastName?: string;
}) {
  return request<{ linked: boolean; created: boolean; parents: LinkedParent[] }>('/parents', {
    method: 'POST', body: JSON.stringify(data),
  });
}

/** Coach: remove an athlete from a parent login (the login stays). */
export async function unlinkParent(parentId: string, playerId: string) {
  return request<{ ok: boolean; parents: LinkedParent[] }>(`/parents/${parentId}/links/${playerId}`, { method: 'DELETE' });
}

/** Admin: keep the account and clear an athlete's deletion request. */
export async function dismissDeletionRequest(playerId: string) {
  return request<{ ok: boolean }>(`/players/${playerId}/deletion-request`, { method: 'DELETE' });
}

export interface AccountProfile {
  id: string;
  email: string;
  role: string;
  coachLevel: string | null; // "ADMIN" | "COACH" | "VIEWER" | null (players)
  status: string;
  name: string | null;
  phone: string | null;
  position: string | null;
  isPrimaryAdmin: boolean;
  playerId: string | null;
  /** Set while an athlete's account deletion request awaits an admin. */
  deletionRequestedAt?: string | null;
  /** Profile picture link (a coach's own, or an athlete's player photo). */
  photo?: string | null;
}

export async function getMe() {
  return request<AccountProfile>('/auth/me');
}

export async function register(
  email: string,
  password: string,
  role: string,
  coachLevel?: string, // for COACH accounts: "ADMIN" | "COACH" | "VIEWER"
  name?: string,       // optional display name (First Last)
) {
  return request<AuthResponse>(
    '/auth/register',
    { method: 'POST', body: JSON.stringify({ email, password, role, coachLevel, name }) },
  );
}

/** Update editable account fields (Settings → Account). */
export async function updateAccount(dto: {
  name?: string | null;
  phone?: string | null;
  position?: string | null;
  email?: string | null;
  /** Required by the server whenever `email` changes (it's the login). */
  currentPassword?: string;
}) {
  return request<AccountProfile>('/auth/account', {
    method: 'PATCH',
    body: JSON.stringify(dto),
  });
}

/** Change the current user's password (requires the current one). */
export async function changePassword(currentPassword: string, newPassword: string) {
  /* The server signs out every other device and hands this one a fresh
     token; keep it, or this device is signed out on its next request. */
  const res = await request<{ ok: boolean; token?: string }>('/auth/change-password', {
    method: 'POST',
    body: JSON.stringify({ currentPassword, newPassword }),
  });
  if (res.token) setAuthToken(res.token);
  return res;
}

/** Coach sets another account's password (player reset from the athlete
 *  profile, coach reset from Settings → Staff). Primary admin is self-only. */
export async function setUserPassword(userId: string, newPassword: string) {
  /* Signs that person out on every device. Never your own account --
     that goes through changePassword (needs the current password). */
  return request<{ ok: boolean }>(`/auth/users/${userId}/set-password`, {
    method: 'POST',
    body: JSON.stringify({ newPassword }),
  });
}

/** Coach sets an athlete's phone. Players change their own through
 *  `updateAccount`, which only ever touches the caller's row. */
export async function setUserPhone(userId: string, phone: string | null) {
  return request<{ ok: boolean; phone: string | null }>(`/auth/users/${userId}/phone`, {
    method: 'POST',
    body: JSON.stringify({ phone }),
  });
}

/** Coach changes a player account's login email (from the athlete profile). */
export async function setUserEmail(userId: string, email: string) {
  return request<{ ok: boolean; email: string }>(`/auth/users/${userId}/email`, {
    method: 'POST',
    body: JSON.stringify({ email }),
  });
}

/** Set another account's display name (admin for anyone; self allowed). */
export async function setUserName(userId: string, name: string) {
  return request<{ ok: boolean; name: string }>(`/auth/users/${userId}/name`, {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
}

// ---- Notification channel preferences ----

export interface NotifChannelPrefs {
  app: boolean;
  email: boolean;
  phone: boolean;
}
/** Map of subject (= notification type) → per-channel on/off. */
export type NotificationPrefs = Record<string, NotifChannelPrefs>;

export async function getNotificationPrefs() {
  return request<NotificationPrefs>('/auth/notification-prefs');
}

export async function setNotificationPrefs(prefs: NotificationPrefs) {
  return request<{ ok: boolean }>('/auth/notification-prefs', {
    method: 'PUT',
    body: JSON.stringify(prefs),
  });
}

export interface CoachAccount {
  id: string;
  email: string;
  name: string | null;
  position: string | null;
  isPrimaryAdmin: boolean;
  coachLevel: string | null; // "ADMIN" | "COACH" | "VIEWER"
  /** "ACTIVE", or "LOCKED" while paused by an admin. */
  status?: string;
  createdAt: string;
  photo?: string | null;
  /** Set while their invite is out and they haven't set up the account. */
  invitedAt?: string | null;
  lastLoginAt?: string | null;
}

/** Coach: set your profile picture from a (square, shrunk) image data URL. */
export async function setMyPhoto(dataUrl: string) {
  return request<{ photo: string }>('/auth/photo', { method: 'PUT', body: JSON.stringify({ dataUrl }) });
}

export async function removeMyPhoto() {
  return request<{ photo: null }>('/auth/photo', { method: 'DELETE' });
}

/** Admin: pause (LOCKED) or restore (ACTIVE) a coach account. */
export async function setCoachStatus(userId: string, status: 'ACTIVE' | 'LOCKED') {
  return request<{ ok: boolean; status: string }>(`/auth/users/${userId}/coach-status`, {
    method: 'POST',
    body: JSON.stringify({ status }),
  });
}

/** Admin: permanently delete a coach account. */
export async function deleteCoach(userId: string) {
  return request<{ ok: boolean; deleted: string }>(`/auth/coaches/${userId}`, { method: 'DELETE' });
}

/** Admin: create a coach account and email them a set-password link. */
export async function inviteCoach(data: { email: string; name?: string; coachLevel: 'ADMIN' | 'COACH' | 'VIEWER' }) {
  return request<{ ok: boolean; emailed: boolean; email: string; coachLevel: string }>('/auth/invite-coach', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

/** Sign the current account out on every device (this one included). */
export async function logoutEverywhere() {
  return request<{ ok: boolean }>('/auth/logout-all', { method: 'POST' });
}

/** Coach: sign an athlete out on every device. */
export async function logoutUserEverywhere(userId: string) {
  return request<{ ok: boolean }>(`/auth/users/${userId}/logout-all`, { method: 'POST' });
}

/** List all coach accounts (coach-only endpoint). */
export async function getCoaches() {
  return request<CoachAccount[]>('/auth/coaches');
}

/** Admin: set a coach's access level (ADMIN / COACH / VIEWER). */
export async function setCoachLevel(userId: string, level: 'ADMIN' | 'COACH' | 'VIEWER') {
  return request<{ ok: boolean; coachLevel: string }>(`/auth/users/${userId}/coach-level`, {
    method: 'POST',
    body: JSON.stringify({ level }),
  });
}

// ---- Player self-registration + approval ----

export interface SignupPlayerInput {
  /** From a coach-sent registration link; opens sign-up while closed. */
  inviteCode?: string;
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  positions: string; // comma-separated, e.g. "INF,OF"
  heightInches?: number | null;
  weightLbs?: number | null;
  gradYear?: number | null;
  bats?: string | null;
  throws?: string | null;
  birthDate?: string | null;
  highSchool?: string | null;
  clubTeam?: string | null;
  collegeCommit?: string | null;
  pbrNational?: number | null;
  pbrState?: number | null;
  pbrPosition?: number | null;
  pgScore?: number | null;
  /** Lives on the User row, not Player -- set after the nested create. */
  phone?: string | null;
  parentEmail?: string | null;
  parentPhone?: string | null;
  college?: string | null;
  professionalTeam?: string | null;
  playingLevelGoal?: string | null;
  goals?: string | null;
}

/** Email a prospective athlete a link to the public Create an Account form
 *  (COACH only). Rejects an address that already has an account, since
 *  that person would only dead-end on the register form. `emailed` is
 *  false when the server has no mail provider configured. */
export async function sendRegistrationInvite(email: string, name?: string) {
  return request<{ ok: boolean; emailed: boolean; to: string }>('/auth/invite-registration', {
    method: 'POST',
    body: JSON.stringify({ email, name }),
  });
}

/** Invites expire 7 days after they're sent (server: INVITE_TTL_DAYS). */
export const INVITE_TTL_DAYS = 7;
export function isInviteExpired(sentAt: string | Date): boolean {
  return Date.now() - new Date(sentAt).getTime() > INVITE_TTL_DAYS * 24 * 60 * 60 * 1000;
}

/** A sign-up link emailed to someone without an account yet. */
export interface RegistrationInvite {
  id: string;
  email: string;
  name: string | null;
  sentAt: string;
  expiresAt: string;
}

export async function getRegistrationInvites() {
  return request<RegistrationInvite[]>('/auth/registration-invites');
}

export async function resendRegistrationInvite(id: string) {
  return request<{ ok: boolean; emailed: boolean; to: string }>(`/auth/registration-invites/${id}/resend`, { method: 'POST' });
}

export async function removeRegistrationInvite(id: string) {
  return request<{ ok: boolean }>(`/auth/registration-invites/${id}`, { method: 'DELETE' });
}

/** Re-send the set-password invite to an account that isn't set up yet. */
export async function resendAccountInvite(userId: string) {
  return request<{ ok: boolean; emailed: boolean }>(`/auth/users/${userId}/resend-invite`, { method: 'POST' });
}

/** Public player self-registration → pending account + a session token. */
export async function signupPlayer(input: SignupPlayerInput) {
  return request<AuthResponse>('/auth/signup', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export interface PendingPlayer {
  id: string; // the pending userId
  email: string;
  createdAt: string;
  playerId: string | null;
  firstName: string | null;
  lastName: string | null;
  positions: string | null;
  gradYear: number | null;
}

/** Pending player accounts awaiting approval (coach-only). */
export function getPendingPlayers() {
  return request<PendingPlayer[]>('/auth/pending');
}

export function approvePlayer(userId: string) {
  return request<{ ok: boolean; status: string }>(`/auth/pending/${userId}/approve`, {
    method: 'POST',
  });
}

export function declinePlayer(userId: string) {
  return request<{ ok: boolean }>(`/auth/pending/${userId}/decline`, { method: 'POST' });
}

// ---- Notifications ----

export type NotificationType =
  | 'ACCOUNT_REQUEST'
  | 'ANNOUNCEMENT'
  | 'COMMITMENT'
  | 'COACH_REVIEW'
  | 'REPORT'
  | 'VIDEO'
  | 'SCHEDULE'
  | 'INQUIRY'
  | 'MESSAGE'
  | 'PROFILE_UPDATE'
  | 'ACCOUNT_DELETION'
  | 'PARENT_LINK_REQUEST'
  | 'INVITE_ACCEPTED';

export interface AppNotification {
  id: string;
  recipientId: string;
  type: NotificationType;
  title: string;
  body: string | null;
  linkUrl: string | null;
  actorId: string | null;
  entityId: string | null;
  readAt: string | null;
  createdAt: string;
}

export function getNotifications(limit = 50) {
  return request<AppNotification[]>(`/notifications?limit=${limit}`);
}

export function getUnreadNotificationCount() {
  return request<{ count: number }>('/notifications/unread-count');
}

export function markNotificationRead(id: string) {
  return request<{ ok: boolean }>(`/notifications/${id}/read`, { method: 'POST' });
}

export function markAllNotificationsRead() {
  return request<{ ok: boolean }>('/notifications/read-all', { method: 'POST' });
}

// ---- Players ----

/* Grad-year sentinels for athletes past high school. Stored in the numeric
   gradYear field so the leaderboard's existing numeric grouping keeps working;
   formatGradYear maps them back to labels for display. */
export const GRAD_COLLEGE = 9001;
export const GRAD_PRO = 9002;
export function formatGradYear(y: number | null | undefined): string {
  if (y == null) return '—';
  if (y === GRAD_COLLEGE) return 'College';
  if (y === GRAD_PRO) return 'Professional';
  return String(y);
}
export function gradYearShort(y: number | null | undefined): string {
  if (y == null) return '';
  if (y === GRAD_COLLEGE) return 'College';
  if (y === GRAD_PRO) return 'Pro';
  return `'${String(y).slice(-2)}`;
}

/** True when a coach has paused this athlete's account. */
export function isPlayerLocked(p: Player): boolean {
  return p.user?.status === 'LOCKED';
}

/**
 * Pause or restore an athlete's account.
 *
 * The API only toggles ACTIVE ⇄ LOCKED — a PENDING self-registration cannot
 * be unlocked into a live account, which would skip coach approval.
 */
export async function setPlayerLocked(playerId: string, locked: boolean) {
  return request<{ playerId: string; status: string; changed: boolean }>(
    `/players/${playerId}/lock`,
    { method: 'PATCH', body: JSON.stringify({ locked }) },
  );
}

export async function getPlayers(filters?: { gradYear?: number; position?: string }) {
  const params = new URLSearchParams();
  if (filters?.gradYear) params.set('gradYear', String(filters.gradYear));
  if (filters?.position) params.set('position', filters.position);
  const qs = params.toString() ? `?${params}` : '';
  return request<Player[]>(`/players${qs}`);
}

export async function getPlayer(id: string) {
  return request<Player & { metrics: Metric[] }>(`/players/${id}`);
}

export async function createPlayer(data: {
  userId: string;
  firstName: string;
  lastName: string;
  positions: string;
  heightInches?: number;
  weightLbs?: number;
  gradYear?: number;
}) {
  return request<Player>('/players', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

/** Replace an athlete's season stats (the athlete or a coach). */
export async function setPlayerSeasonStats(playerId: string, stats: unknown) {
  return request<{ seasonStats: string | null }>(`/players/${playerId}/season-stats`, {
    method: 'PATCH',
    body: JSON.stringify({ stats }),
  });
}

/** Save which profile tabs are hidden on an athlete's profile (coach-only). */
/** One weigh-in (weight tracked over time). recordedOn = "YYYY-MM-DD". */
export interface WeightEntry {
  id: string;
  weightLbs: number;
  recordedOn: string;
  createdAt: string;
}

/** An athlete's weigh-ins, newest first. */
export async function getWeightEntries(playerId: string, limit = 10) {
  return request<WeightEntry[]>(`/players/${playerId}/weights?limit=${limit}`);
}

/** Add a weigh-in (coach, or the athlete for themself); returns the newest 10. */
export async function addWeightEntry(playerId: string, data: { weightLbs: number; recordedOn: string }) {
  return request<WeightEntry[]>(`/players/${playerId}/weights`, { method: 'POST', body: JSON.stringify(data) });
}

/** Remove a weigh-in; returns the newest 10. */
export async function deleteWeightEntry(playerId: string, entryId: string) {
  return request<WeightEntry[]>(`/players/${playerId}/weights/${entryId}`, { method: 'DELETE' });
}

/** Coach: switch extra Training Calendar areas on for an athlete. */
export async function setPlayerCalendarTabs(playerId: string, tabs: string[]) {
  return request<{ calendarTabs: string[] }>(`/players/${playerId}/calendar-tabs`, {
    method: 'PATCH',
    body: JSON.stringify({ tabs }),
  });
}

/** Settings → Programs: every facility program (any signed-in role reads). */
export async function getFacilityPrograms() {
  return request<FacilityProgram[]>('/facility-programs');
}

/** Coach: save the whole program list (Settings → Programs). */
export async function saveFacilityPrograms(programs: Partial<FacilityProgram>[]) {
  return request<FacilityProgram[]>('/facility-programs', {
    method: 'PUT',
    body: JSON.stringify({ programs }),
  });
}

/** Coach: replace an athlete's weekly facility schedule. */
export async function setFacilitySchedule(playerId: string, schedule: FacilitySlot[]) {
  return request<{ facilitySchedule: FacilitySlot[] }>(`/players/${playerId}/facility-schedule`, {
    method: 'PUT',
    body: JSON.stringify({ schedule }),
  });
}

export async function setPlayerHiddenTabs(playerId: string, tabs: string[]) {
  return request<{ hiddenTabs: string[] }>(`/players/${playerId}/hidden-tabs`, {
    method: 'PATCH',
    body: JSON.stringify({ tabs }),
  });
}

export async function updatePlayer(id: string, data: Partial<Player>) {
  return request<Player>(`/players/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
}

/** Set an athlete's profile picture from a (square, shrunk) image data
 *  URL. Coaches: any athlete; athletes: their own. Returns the new link. */
export async function setPlayerPhoto(playerId: string, dataUrl: string) {
  return request<{ profilePhoto: string }>(`/players/${playerId}/photo`, {
    method: 'PUT',
    body: JSON.stringify({ dataUrl }),
  });
}

export async function removePlayerPhoto(playerId: string) {
  return request<{ profilePhoto: null }>(`/players/${playerId}/photo`, { method: 'DELETE' });
}

/** Email one athlete's player and/or parent address a reminder to finish
 *  filling in their profile (COACH only). `sent` is false per recipient
 *  when the server has no mail provider configured -- the call still
 *  succeeds, so callers must check it rather than reporting "sent" on a
 *  bare 2xx. */
export async function sendProfileReminder(playerId: string, recipients: Array<'player' | 'guardian'>) {
  return request<{ ok: boolean; emailed: boolean; results: Array<{ recipient: 'player' | 'guardian'; email: string; sent: boolean }> }>(
    `/players/${playerId}/profile-reminder`,
    { method: 'POST', body: JSON.stringify({ recipients }) },
  );
}

/** Email a report PDF to the athlete and/or guardian (COACH only). The
 *  server uses the addresses on file; `sent` is false per recipient when
 *  the mail provider isn't configured or the send failed. */
export async function emailReportPdf(
  playerId: string,
  input: { recipients: Array<'player' | 'guardian'>; filename: string; pdfBase64: string; subject: string; message: string },
) {
  return request<{ results: Array<{ recipient: 'player' | 'guardian'; email: string; sent: boolean }> }>(
    `/players/${playerId}/report-email`,
    { method: 'POST', body: JSON.stringify(input) },
  );
}

/** Starting subject + message for emailing a report (the "Assessment
 *  report" template from Settings, filled in for this athlete). */
export async function getReportEmailDraft(playerId: string) {
  return request<{ subject: string; message: string }>(`/players/${playerId}/report-email-draft`);
}

export async function getTopMetrics(playerId: string) {
  return request<Record<string, { value: number; unit: string; recordedAt: string }>>(
    `/players/${playerId}/top-metrics`,
  );
}

// ---- Inquiries (prospective athletes from the public inquiry form) ----

export interface Inquiry {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  school: string | null;
  gradYear: number | null;
  clubTeam: string | null;
  positions: string | null;
  birthDate: string | null;
  trainingHistory: string | null;
  trainingAvailability: string | null;
  otherSports: string | null;
  injuryHistory: string | null;
  otherHobbies: string | null;
  goalLevel: string | null; // High School | College | Professional
  goals: string | null;
  message: string | null;
  /** JSON blob of any extra form fields (future-proof). */
  formData: string | null;
  status: string; // NEW | REVIEWED | ARCHIVED
  createdAt: string;
}

/** Coach roster of inquiry-form submissions, newest first. */
export async function getInquiries() {
  return request<Inquiry[]>('/inquiries');
}

export async function getInquiry(id: string) {
  return request<Inquiry>(`/inquiries/${id}`);
}

/** Public — the /inquiry form submits here. */
export async function createInquiry(input: {
  firstName: string;
  lastName: string;
  email: string;
  phone?: string | null;
  school?: string | null;
  gradYear?: number | null;
  clubTeam?: string | null;
  positions?: string | null;
  birthDate?: string | null;
  trainingHistory?: string | null;
  trainingAvailability?: string | null;
  otherSports?: string | null;
  injuryHistory?: string | null;
  otherHobbies?: string | null;
  goalLevel?: string | null;
  goals?: string | null;
  message?: string | null;
  formData?: string | null;
}) {
  return request<Inquiry>('/inquiries', { method: 'POST', body: JSON.stringify(input) });
}

/** Email a set-password link to an account a coach created on someone's
 *  behalf. `emailed: false` means the account exists and the link was issued
 *  but the mail provider isn't configured / the send failed — the caller
 *  should say so rather than claim the athlete was contacted. */
export async function inviteUser(email: string, name?: string) {
  return request<{ ok: boolean; emailed: boolean }>('/auth/invite', {
    method: 'POST',
    body: JSON.stringify({ email, name }),
  });
}

export async function updateInquiryStatus(id: string, status: string) {
  return request<Inquiry>(`/inquiries/${id}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  });
}

export async function deleteInquiry(id: string) {
  return request<{ id: string; deleted: boolean }>(`/inquiries/${id}`, { method: 'DELETE' });
}

// ---- Metrics ----

export async function getPlayerMetrics(
  playerId: string,
  options?: { source?: string; date?: string; month?: string; latest?: boolean; uploadIds?: string[] },
) {
  const params = new URLSearchParams();
  if (options?.source) params.set('source', options.source);
  if (options?.date) params.set('date', options.date);
  if (options?.month) params.set('month', options.month);
  if (options?.latest) params.set('latest', 'true');
  if (options?.uploadIds?.length) params.set('uploadIds', options.uploadIds.join(','));
  const qs = params.toString() ? `?${params}` : '';
  return request<Metric[]>(`/players/${playerId}/metrics${qs}`);
}

export async function createMetric(playerId: string, data: {
  source: string;
  metricType: string;
  value: number;
  unit: string;
  recordedAt: string;
}) {
  return request<Metric>(`/players/${playerId}/metrics`, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

/** One point of a metric over time. With source REPORT (the trend charts):
 *  one per session for Hitting / Pitching, `from` saying what it was, and
 *  `recordedAt` a plain "YYYY-MM-DD" when only the day is known. */
export interface ProgressPoint { value: number; recordedAt: string; from?: string }

export async function getMetricProgress(
  playerId: string,
  metricType: string,
  source?: string,
) {
  const qs = source ? `?source=${encodeURIComponent(source)}` : '';
  return request<ProgressPoint[]>(
    `/players/${playerId}/metrics/progress/${metricType}${qs}`,
  );
}

/** Progress series for several metric types in one request. Types with no
 *  points are missing from the result. */
export async function getMetricProgressBatch(
  playerId: string,
  metricTypes: readonly string[],
  source?: string,
) {
  const qs = new URLSearchParams({ types: metricTypes.join(',') });
  if (source) qs.set('source', source);
  return request<Record<string, ProgressPoint[]>>(
    `/players/${playerId}/metrics/progress-batch?${qs.toString()}`,
  );
}

export async function getSessionData(
  playerId: string,
  source: string,
  types?: string[],
  opts?: { date?: string; from?: string; to?: string; uploadIds?: string[] },
) {
  const params = new URLSearchParams();
  if (types?.length) params.set('types', types.join(','));
  if (opts?.date) params.set('date', opts.date);
  if (opts?.from) params.set('from', opts.from);
  if (opts?.to) params.set('to', opts.to);
  if (opts?.uploadIds?.length) params.set('uploadIds', opts.uploadIds.join(','));
  const qs = params.toString();
  return request<{ metricType: string; value: number; unit: string; recordedAt: string; rawData: string | null }[]>(
    `/players/${playerId}/metrics/session-data/${source}${qs ? `?${qs}` : ''}`,
  );
}

export async function getBattedBallSummary(playerId: string, source?: string, uploadIds?: string[]) {
  const params = new URLSearchParams();
  if (source) params.set('source', source);
  if (uploadIds?.length) params.set('uploadIds', uploadIds.join(','));
  const qs = params.toString() ? `?${params}` : '';
  return request<Record<string, { avg: number; max: number; min: number; count: number }>>(
    `/players/${playerId}/metrics/batted-ball-summary${qs}`,
  );
}

// ---- Trackman Pitches ----

export interface TrackmanPitch {
  id: string;
  velocity: number;
  recordedAt: string;
  pitchType: string;
  relSpeed: number | null;
  spinRate: number | null;
  spinAxis: number | null;
  tilt: string | null;
  relHeight: number | null;
  relSide: number | null;
  extension: number | null;
  vertBreak: number | null;
  inducedVertBreak: number | null;
  horzBreak: number | null;
  plateLocHeight: number | null;
  plateLocSide: number | null;
  zoneSpeed: number | null;
  effectiveVelo: number | null;
  vertApprAngle: number | null;
  horzApprAngle: number | null;
  pitchCall: string | null;
  pitcherThrows: string | null;
  /** The uploaded file (session) it came from. */
  uploadId?: string | null;
  /** True for pitches rebuilt from a Trackman PDF report (table-driven, not
   *  per-pitch tracked) — the Pitching tab renders these non-interactive. */
  pdfSource?: boolean;
  /** Reported spin efficiency % (PDF pitch table). */
  spinEfficiency?: number | null;
  /** Pitch number in the session (CSV PitchNo / PDF "#n"). */
  pitchNo?: number | null;
  /** PDF pitch read from the report's per-pitch table (real values, not
   *  rebuilt from per-type averages). */
  pdfPerPitch?: boolean;
}

export async function getTrackmanPitches(playerId: string, opts?: { from?: string; to?: string; uploadIds?: string[] }) {
  const params = new URLSearchParams();
  if (opts?.from) params.set('from', opts.from);
  if (opts?.to) params.set('to', opts.to);
  if (opts?.uploadIds?.length) params.set('uploadIds', opts.uploadIds.join(','));
  const qs = params.toString() ? `?${params}` : '';
  return request<TrackmanPitch[]>(`/players/${playerId}/metrics/trackman-pitches${qs}`);
}

/** One uploaded file on a report: when its session happened (first / last
 *  data point) and when it was uploaded. */
export interface UploadSessionInfo {
  uploadId: string; firstAt: string | null; lastAt: string | null; uploadedAt: string | null; source: string | null;
}
export async function getUploadSessions(playerId: string, uploadIds: string[]) {
  if (!uploadIds.length) return [] as UploadSessionInfo[];
  return request<UploadSessionInfo[]>(`/players/${playerId}/metrics/upload-sessions?uploadIds=${encodeURIComponent(uploadIds.join(','))}`);
}

// ---- CSV Uploads ----

export async function uploadCSV(file: File, uploadedById: string, source?: string, playerId?: string): Promise<CsvUploadResult> {
  const formData = new FormData();
  formData.append('file', file);

  const params = new URLSearchParams({ uploadedById });
  if (source) params.set('source', source);
  if (playerId) params.set('playerId', playerId);

  const token = getAuthToken();
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(`/api/uploads/csv?${params}`, {
    method: 'POST',
    body: formData,
    headers,
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Upload failed: ${body}`);
  }

  return res.json();
}

export interface TrackmanPdfResult {
  message: string;
  uploadId: string;
  totalRows: number;
  metricsCreated: number;
  pitchTypes: string[];
  /** Session date printed on the report (pitches are dated by it). */
  sessionDate?: string | null;
}

/**
 * Upload a Trackman session-report PDF for a player. The backend reads the
 * summary table and rebuilds non-interactive `trackman_pitch` rows scoped to
 * the returned uploadId (so the owning report can filter the Pitching tab).
 */
export async function uploadTrackmanPdf(file: File, uploadedById: string, playerId: string): Promise<TrackmanPdfResult> {
  const formData = new FormData();
  formData.append('file', file);

  const params = new URLSearchParams({ uploadedById, playerId });

  const token = getAuthToken();
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(`/api/uploads/trackman-pdf?${params}`, {
    method: 'POST',
    body: formData,
    headers,
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Upload failed: ${body}`);
  }

  return res.json();
}

export async function getSupportedSources() {
  return request<{ sources: string[]; note: string }>('/uploads/sources');
}

export interface UploadHistoryEntry {
  id: string;
  uploadedById: string;
  source: string;
  fileUrl: string;
  status: string;
  totalRows: number | null;
  successRows: number | null;
  errorDetails: string | null;
  createdAt: string;
}

export async function getUploadHistory(uploadedById?: string) {
  const qs = uploadedById ? `?uploadedById=${uploadedById}` : '';
  return request<UploadHistoryEntry[]>(`/uploads${qs}`);
}

// ---- Leaderboards ----

/** `limit` left out = the board size from Settings -> Leaderboards. */
export async function getLeaderboard(gradYear: number, metricType: string, limit?: number) {
  const params = new URLSearchParams({
    gradYear: String(gradYear),
    metricType,
    ...(limit ? { limit: String(limit) } : {}),
  });
  return request<LeaderboardEntry[]>(`/leaderboards?${params}`);
}

/** Settings -> Leaderboards (admins edit; everyone signed in can read). */
export interface LeaderboardSettings {
  metrics: string[];
  size: number;
  window: 'all' | 'season' | '12m';
  activeOnly: boolean;
  athleteTypes: string[];
  hiddenPlayerIds: string[];
  athletesCanView: boolean;
}

export async function getLeaderboardSettings() {
  return request<LeaderboardSettings>('/leaderboards/settings');
}

export async function saveLeaderboardSettings(s: LeaderboardSettings) {
  return request<LeaderboardSettings>('/leaderboards/settings', { method: 'PUT', body: JSON.stringify(s) });
}

export async function recomputeLeaderboard(gradYear?: number) {
  const qs = gradYear ? `?gradYear=${gradYear}` : '';
  return request<{ status: string }>(`/leaderboards/recompute${qs}`, { method: 'POST' });
}

/** Distinct grad years present, for the leaderboard filter dropdown. Returns
 *  just the year numbers (no player data) so PLAYERS can build the dropdown
 *  too — the coach-only player list otherwise left their leaderboard blank. */
export async function getLeaderboardGradYears() {
  return request<number[]>('/leaderboards/grad-years');
}

/** A single row of the per-player rank summary — the player's leaderboard
 *  position for one metric within their grad-year class. */
export interface PlayerRank {
  metricType: string;
  value: number;
  rank: number;
  outOf: number;
  gradYear: number;
}

/** Every leaderboard metric the player qualifies for, with their rank
 *  within their grad-year class. Used by the player profile's "Class
 *  Rankings" widget to surface the data without leaving the profile. */
export async function getPlayerRank(playerId: string) {
  return request<PlayerRank[]>(`/leaderboards/player/${playerId}`);
}

// ---- Videos ----

export async function getPlayerVideos(playerId: string, category?: string) {
  const qs = category ? `?category=${category}` : '';
  return request<Video[]>(`/videos/player/${playerId}${qs}`);
}

export interface VideoWithPlayer extends Video {
  player: {
    id: string;
    firstName: string;
    lastName: string;
    positions: string;
    gradYear: number | null;
    profilePhoto: string | null;
  };
}

export async function browseVideos(opts?: {
  playerId?: string;
  category?: string;
  gradYears?: number[];
  from?: string;
  to?: string;
}) {
  const params = new URLSearchParams();
  if (opts?.playerId) params.set('playerId', opts.playerId);
  if (opts?.category) params.set('category', opts.category);
  if (opts?.gradYears?.length) params.set('gradYears', opts.gradYears.join(','));
  if (opts?.from) params.set('from', opts.from);
  if (opts?.to) params.set('to', opts.to);
  const qs = params.toString() ? `?${params}` : '';
  return request<VideoWithPlayer[]>(`/videos/browse${qs}`);
}

export async function getVideo(id: string) {
  return request<Video>(`/videos/${id}`);
}

/** Delete a video (COACH only). Annotations + voice-overs cascade server-side. */
export async function deleteVideo(id: string): Promise<void> {
  await request(`/videos/${id}`, { method: 'DELETE' });
}

/** Bunny TUS presign bundle returned by POST /videos/bunny-presign. */
interface BunnyPresign {
  guid: string;
  endpoint: string;
  signature: string;
  expiration: number;
  libraryId: string;
}

/**
 * Upload a video. In production this goes BROWSER-DIRECT to Bunny via the TUS
 * resumable protocol — the file never lands in the API's memory (so there's no
 * 500MB/RAM ceiling) and the upload resumes if a flaky mobile connection drops.
 * If the direct path is unavailable (local dev: Bunny isn't configured and
 * /bunny-presign returns 503) or errors for any reason, it transparently falls
 * back to the buffered server-side POST /videos/upload — so uploads always
 * succeed and the call sites never change.
 *
 * `onProgress` (0-100) is optional and reported on BOTH paths.
 */
export async function uploadVideo(
  file: File,
  playerId: string,
  title: string,
  category: string,
  uploadedById?: string,
  onProgress?: (pct: number) => void,
): Promise<Video> {
  try {
    return await uploadVideoDirectToBunny(file, playerId, title, category, uploadedById, onProgress);
  } catch (err) {
    /* The athlete's daily limit (429) is a real "no" -- don't retry the
       other way, just show the message. */
    if ((err as { noFallback?: boolean })?.noFallback) throw err;
    // Bunny not configured (dev → 503) or the direct path errored — fall back
    // to the buffered upload so the action still succeeds (small files / dev).
    console.warn('[uploadVideo] direct Bunny upload unavailable, using buffered fallback:', err);
    return uploadVideoBuffered(file, playerId, title, category, uploadedById, onProgress);
  }
}

/** The `message` from a NestJS error body, or `fallback`. */
async function readApiMessage(res: Response, fallback: string): Promise<string> {
  try {
    const j = await res.json();
    return typeof j?.message === 'string' && j.message ? j.message : fallback;
  } catch {
    return fallback;
  }
}

/** Push a file straight to Bunny over TUS with a presign bundle from our API.
 *  Dynamic import keeps tus-js-client out of the SSR/server bundle. */
async function tusToBunny(file: File, presign: BunnyPresign, title: string, onProgress?: (pct: number) => void) {
  const tus = await import('tus-js-client');
  await new Promise<void>((resolve, reject) => {
    const upload = new tus.Upload(file, {
      endpoint: presign.endpoint,
      retryDelays: [0, 3000, 5000, 10000, 20000],
      headers: {
        AuthorizationSignature: presign.signature,
        AuthorizationExpire: String(presign.expiration),
        VideoId: presign.guid,
        LibraryId: String(presign.libraryId),
      },
      metadata: { filetype: file.type || 'video/mp4', title },
      onError: reject,
      onProgress: (sent: number, total: number) => {
        if (onProgress && total > 0) onProgress(Math.round((sent / total) * 100));
      },
      onSuccess: () => resolve(),
    });
    upload.start();
  });
}

async function uploadVideoDirectToBunny(
  file: File,
  playerId: string,
  title: string,
  category: string,
  uploadedById: string | undefined,
  onProgress?: (pct: number) => void,
): Promise<Video> {
  const token = getAuthToken();
  const authHeaders: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};

  // 1. Server creates the Bunny video object + signs a short-lived TUS token.
  //    A 503 here (Bunny not configured, e.g. dev) bubbles up to the fallback.
  const presignRes = await fetch('/api/videos/bunny-presign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders },
    body: JSON.stringify({ title }),
  });
  if (presignRes.status === 429) {
    const err = new Error(await readApiMessage(presignRes, "You've reached today's video upload limit.")) as Error & { noFallback?: boolean; status?: number };
    err.noFallback = true;
    err.status = 429;
    throw err;
  }
  if (!presignRes.ok) throw new Error(`bunny-presign ${presignRes.status}`);
  const presign = (await presignRes.json()) as BunnyPresign;

  // 2. Push the bytes STRAIGHT to Bunny (resumable; never touches our API).
  await tusToBunny(file, presign, title, onProgress);

  // 3. Finalize: server creates the READY Video row pointing at the guid.
  const completeRes = await fetch('/api/videos/bunny-complete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders },
    body: JSON.stringify({ guid: presign.guid, playerId, title, category, uploadedById }),
  });
  if (completeRes.status === 429) {
    const err = new Error(await readApiMessage(completeRes, "You've reached today's video upload limit.")) as Error & { noFallback?: boolean };
    err.noFallback = true;
    throw err;
  }
  if (!completeRes.ok) {
    const body = await completeRes.text();
    throw new Error(`bunny-complete ${completeRes.status}: ${body}`);
  }
  return completeRes.json();
}

/**
 * Buffered upload — the fallback when the direct-to-Bunny path is
 * unavailable (dev, where Bunny is unconfigured and the presign 503s).
 *
 * Uses XMLHttpRequest rather than fetch ON PURPOSE: fetch cannot report
 * upload progress at all, so this path used to sit at 0% for the entire
 * upload and then jump to done. `xhr.upload.onprogress` is the only way a
 * browser will tell you how many bytes have actually gone out.
 */
async function uploadVideoBuffered(
  file: File,
  playerId: string,
  title: string,
  category: string,
  uploadedById?: string,
  onProgress?: (pct: number) => void,
): Promise<Video> {
  const token = getAuthToken();
  const params = new URLSearchParams({ playerId, title, category });
  if (uploadedById) params.set('uploadedById', uploadedById);

  const formData = new FormData();
  formData.append('file', file);

  return new Promise<Video>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/videos/upload?${params}`);
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);

    if (onProgress) {
      xhr.upload.onprogress = (e) => {
        /* `lengthComputable` is false for a chunked body — report nothing
           rather than a made-up number. */
        if (e.lengthComputable && e.total > 0) {
          onProgress(Math.round((e.loaded / e.total) * 100));
        }
      };
    }

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try { resolve(JSON.parse(xhr.responseText)); }
        catch { reject(new Error('Upload succeeded but the response was unreadable')); }
      } else if (xhr.status === 429) {
        let msg = "You've reached today's video upload limit.";
        try { msg = JSON.parse(xhr.responseText).message || msg; } catch { /* keep default */ }
        reject(new Error(msg));
      } else {
        reject(new Error(`API ${xhr.status}: ${xhr.responseText}`));
      }
    };
    xhr.onerror = () => reject(new Error('Network error during upload'));
    xhr.onabort = () => reject(new Error('Upload aborted'));

    xhr.send(formData);
  });
}

/**
 * Upload a standalone video file and get back its URL — no Video DB
 * record is created. Used by the MLB clip library (Education → Major
 * League Video), where clips are stored as MlbVideo rows that just need
 * a playable `url`.
 */
export async function uploadVideoFile(file: File): Promise<{ url: string }> {
  const token = getAuthToken();
  const formData = new FormData();
  formData.append('file', file);
  const res = await fetch('/api/videos/upload-file', {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: formData,
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`API ${res.status}: ${body}`);
  }
  return res.json();
}

// ---- Technology sales-rep contacts (Settings → Data & Integrations) ----

export interface VendorContact {
  source: string;
  label: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
}

/** Settings -> Integrations "Connections": every data source's status. */
export interface ConnectionsStatus {
  vald: {
    configured: boolean; running: boolean; autoEnabled: boolean; everyDays: number | null;
    lastAt: string | null; lastAdded: number; lastReplaced: number; lastError: string | null; unmatched: number;
  } | null;
  move: { liveKeys: number; testKeys: number; lastAt: string | null; lastMode: string | null; unmatched: number };
  devices: { source: string; lastAt: string | null; readings: number }[];
  /** Video hosting: every clip is stored, encoded and played from Bunny. */
  bunny?: { configured: boolean; videos: number; lastAt: string | null; failedThisWeek: number };
  /** App email. Counts are since the API last restarted (each deploy). */
  resend?: { configured: boolean; lastSentAt: string | null; lastFailedAt: string | null; lastError: string | null; sentSinceStart: number };
}
export async function getConnections() {
  return request<ConnectionsStatus>('/analytics/connections');
}

/** Data -> Academy Percentiles. `group` "8".."18" = age, "C1".."C4" = College Yr.
 *  `pcts` = [P10, P25, P50, P75, P90]; for times P90 is the fastest. */
export interface AcademyPercentiles {
  window: 'all' | 'season' | '12m';
  since: string | null;
  athletes: number;
  metrics: { key: string; lowerBetter: boolean; rows: { group: string; athletes: number; pcts: [number, number, number, number, number] }[] }[];
}
export async function getAcademyPercentiles(window: AcademyPercentiles['window'] = 'all') {
  return request<AcademyPercentiles>(`/analytics/academy-percentiles?window=${window}`);
}

export async function getVendorContacts() {
  return request<VendorContact[]>('/vendor-contacts');
}

export async function saveVendorContacts(contacts: Pick<VendorContact, 'source' | 'contactName' | 'contactEmail' | 'contactPhone'>[]) {
  return request<VendorContact[]>('/vendor-contacts', { method: 'PUT', body: JSON.stringify({ contacts }) });
}

// ---- Per-drill drop-down options (Settings → Drills; Modular sets) ----

/** { tab: { field: options } } -- every editable drop-down list. */
export type DrillOptionListsResponse = Record<string, Record<string, string[]>>;

export async function getDrillOptions() {
  return request<DrillOptionListsResponse>('/drill-options');
}

export async function addDrillOption(tab: string, field: string, value: string) {
  return request<DrillOptionListsResponse>(`/drill-options/${encodeURIComponent(tab)}/${encodeURIComponent(field)}`, {
    method: 'POST',
    body: JSON.stringify({ value }),
  });
}

export async function removeDrillOption(tab: string, field: string, value: string) {
  return request<DrillOptionListsResponse>(`/drill-options/${encodeURIComponent(tab)}/${encodeURIComponent(field)}/remove`, {
    method: 'POST',
    body: JSON.stringify({ value }),
  });
}

// ---- Coach To Do list (coach dashboard) ----

/** Task type -- sets its colour on the board. (Stored in `column`.) */
export type CoachTaskType = 'URGENT' | 'PRIORITY' | 'GENERAL' | 'REMINDER';
/** @deprecated old name for CoachTaskType */
export type CoachTaskColumn = CoachTaskType;

export interface CoachTask {
  id: string;
  title: string;
  /** A built-in CoachTaskType or a custom type's key (T_…). */
  column: string;
  allCoaches: boolean;
  assigneeIds: string[];
  /** Day it must be done by, "YYYY-MM-DD"; null = no due date. */
  dueDate: string | null;
  /** One per coach who has checked it off (latest check). */
  completions: Array<{ userId: string; completedAt: string }>;
  createdAt: string;
}

/** Shared board settings (admins edit them from the board's Edit button). */
export interface CoachTaskBoardSettings {
  /** Coaches WITHOUT a column (new coaches get one by default). */
  hiddenCoachIds: string[];
  /** Hex colour per task type key (built-ins + custom). */
  colors: Record<string, string>;
  /** Admin-created types, after the four built-ins. */
  customTypes: Array<{ key: string; label: string }>;
}

/** What the Edit window saves: built-in colours + the custom type list
 *  (a new custom type has no key yet). */
export interface CoachTaskBoardSettingsInput {
  hiddenCoachIds: string[];
  colors: Record<string, string>;
  customTypes: Array<{ key?: string; label: string; color: string }>;
}

export interface CoachTaskBoard {
  tasks: CoachTask[];
  settings: CoachTaskBoardSettings;
  /** Active coaches -- who "All Coaches" covers. */
  coaches: Array<{ id: string; name: string | null; email: string }>;
}

export async function getCoachTasks() {
  return request<CoachTaskBoard>('/coach-tasks');
}

export async function createCoachTask(input: { title: string; column: string; allCoaches: boolean; assigneeIds: string[]; dueDate?: string | null }) {
  return request<CoachTaskBoard>('/coach-tasks', { method: 'POST', body: JSON.stringify(input) });
}

export async function saveCoachTaskSettings(settings: CoachTaskBoardSettingsInput) {
  return request<CoachTaskBoard>('/coach-tasks/settings', { method: 'PUT', body: JSON.stringify(settings) });
}

export async function deleteCoachTask(id: string) {
  return request<CoachTaskBoard>(`/coach-tasks/${id}`, { method: 'DELETE' });
}

export async function setCoachTaskDone(id: string, done: boolean) {
  return request<CoachTaskBoard>(`/coach-tasks/${id}/done`, { method: done ? 'POST' : 'DELETE' });
}

// ---- Academy settings (Settings → Academy; admins) ----

export interface AcademyContact {
  phone: string;
  email: string;
  address: string;
  website: string;
  instagram: string;
  x: string;
}

/** What every page (signed in or not) may see. */
export interface PublicAcademy {
  name: string;
  contact: AcademyContact;
  acceptingAthletes: boolean;
  closedMessage: string;
  /** IANA zone; '' = each device's own time. */
  timeZone: string;
  /** Upload times of the custom logos; null = the default logo. */
  logos: { app: number | null; email: number | null };
}

export interface AcademySettings extends PublicAcademy {
  replyTo: string;
}

export type AcademySettingsInput = Omit<AcademySettings, 'logos'>;

export interface EmailContent { subject: string; heading: string; body: string }

export interface AcademyEmail {
  key: string;
  label: string;
  when: string;
  button: string;
  placeholders: Array<'name' | 'academy'>;
  defaults: EmailContent;
  current: EmailContent;
  customized: boolean;
}

export async function getPublicAcademy() {
  return request<PublicAcademy>('/academy/public');
}

/** Settings → Cameras: academy-wide camera names + recording quality. */
export interface CameraSettings {
  labels: { byId: Record<string, string>; byLabel: Record<string, string> };
  quality: 'high' | 'standard' | 'saver';
}

export async function getCameraSettings() {
  return request<CameraSettings>('/academy/cameras');
}

export async function saveCameraLabels(labels: CameraSettings['labels']) {
  return request<CameraSettings>('/academy/cameras/labels', { method: 'PUT', body: JSON.stringify(labels) });
}

export async function saveRecordingQuality(quality: CameraSettings['quality']) {
  return request<CameraSettings>('/academy/cameras/quality', { method: 'PUT', body: JSON.stringify({ quality }) });
}

export async function getAcademySettings() {
  return request<AcademySettings>('/academy');
}

export async function saveAcademySettings(input: AcademySettingsInput) {
  return request<AcademySettings>('/academy', { method: 'PUT', body: JSON.stringify(input) });
}

export async function uploadAcademyLogo(kind: 'app' | 'email', dataUrl: string) {
  return request<AcademySettings>(`/academy/logo/${kind}`, { method: 'PUT', body: JSON.stringify({ dataUrl }) });
}

export async function removeAcademyLogo(kind: 'app' | 'email') {
  return request<AcademySettings>(`/academy/logo/${kind}`, { method: 'DELETE' });
}

export async function getAcademyEmails() {
  return request<AcademyEmail[]>('/academy/emails');
}

export async function saveAcademyEmail(key: string, content: EmailContent) {
  return request<EmailContent>(`/academy/emails/${key}`, { method: 'PUT', body: JSON.stringify(content) });
}

export async function resetAcademyEmail(key: string) {
  return request<EmailContent>(`/academy/emails/${key}`, { method: 'DELETE' });
}

export async function previewAcademyEmail(key: string, content: EmailContent) {
  return request<{ subject: string; html: string }>(`/academy/emails/${key}/preview`, { method: 'POST', body: JSON.stringify(content) });
}

export async function testAcademyEmail(key: string, content: EmailContent) {
  return request<{ emailed: boolean; to: string }>(`/academy/emails/${key}/test`, { method: 'POST', body: JSON.stringify(content) });
}

// ---- Education: Information (members-only documents) ----

export type EduDocCategory = 'SKILL' | 'PHYSICAL' | 'RECRUITING' | 'MENTAL';

export interface EduDocument {
  id: string;
  title: string;
  description: string | null;
  category: EduDocCategory;
  fileName: string;
  mimeType: string;
  size: number;
  createdAt: string;
  updatedAt: string;
}

/** Whether this account may open Classes + Information (coaches, and
 *  athletes with Membership). */
export async function getEducationAccess() {
  return request<{ members: boolean }>('/education/access');
}

export async function getEduDocuments() {
  return request<EduDocument[]>('/education/documents');
}

export async function uploadEduDocument(
  file: File,
  meta: { title: string; category: EduDocCategory; description?: string },
): Promise<EduDocument> {
  const token = getAuthToken();
  const form = new FormData();
  form.append('file', file);
  form.append('title', meta.title);
  form.append('category', meta.category);
  if (meta.description) form.append('description', meta.description);
  const res = await fetch('/api/education/documents', {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) {
    const body = await res.text();
    let msg = body;
    try { const p = JSON.parse(body); if (p.message) msg = p.message; } catch { /* raw */ }
    throw new Error(res.status === 413 ? 'Files can be up to 25 MB.' : msg);
  }
  return res.json();
}

export async function updateEduDocument(
  id: string,
  data: { title?: string; category?: EduDocCategory; description?: string | null },
) {
  return request<EduDocument>(`/education/documents/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
}

export async function deleteEduDocument(id: string) {
  return request<{ deleted: boolean }>(`/education/documents/${id}`, { method: 'DELETE' });
}

/** The document's file, fetched with the signed-in token (the route is
 *  members-only, so a bare link wouldn't open). */
export async function fetchEduDocumentBlob(id: string): Promise<Blob> {
  const token = getAuthToken();
  const res = await fetch(`/api/education/documents/${id}/file`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    let msg = 'Could not open that document.';
    try { const p = JSON.parse(await res.text()); if (p.message) msg = p.message; } catch { /* keep default */ }
    throw new Error(msg);
  }
  return res.blob();
}

// ---- Reports ----

export async function getPlayerReports(playerId: string, reportType?: string) {
  const qs = reportType ? `?type=${reportType}` : '';
  return request<any[]>(`/reports/player/${playerId}${qs}`);
}

export async function getReport(id: string) {
  return request<any>(`/reports/${id}`);
}

export async function createReport(data: {
  playerId: string;
  createdById: string;
  reportType: string;
  title?: string;
  content: string;
  notes?: string;
  videoIds?: string;
}) {
  return request<any>('/reports', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function deleteReport(id: string) {
  return request<any>(`/reports/${id}`, { method: 'DELETE' });
}

/** Backend supports `PATCH /reports/:id` with { title?, content?, notes?, videoIds? }. */
export async function updateReport(
  id: string,
  data: { title?: string; content?: string; notes?: string; videoIds?: string },
) {
  return request<any>(`/reports/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
}

/**
 * Merge named keys into a report's content, server-side. Each key in `set`
 * is written as given and a `null` deletes it; keys not named are left as
 * stored. `notes` / `title` set the top-level fields when present.
 *
 * Prefer this over updateReport for any partial save (notes, coach notes,
 * an upload batch): it can't overwrite a change -- like a video attaching
 * -- that landed after this page loaded the report.
 */
export async function mergeReportContent(
  id: string,
  data: { set?: Record<string, unknown>; notes?: string | null; title?: string | null },
) {
  return request<any>(`/reports/${id}/content`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
}

/** Save one dated set of typed numbers on a report: a new entry, or an edit
 *  when `id` is given ("legacy" = the report's undated numbers). */
export async function saveManualEntry(
  reportId: string,
  entry: { id?: string; kind: 'blast' | 'fullswing' | 'hittrax' | 'trackman'; date: string; values: Record<string, number | null> },
) {
  return request<{ report: any; entryId: string }>(`/reports/${reportId}/manual-entries`, {
    method: 'POST',
    body: JSON.stringify(entry),
  });
}

/** Attach one uploaded clip to a report (server-side append; idempotent). */
export async function attachReportVideo(
  reportId: string,
  entry: {
    id: string; name: string; size: number; url?: string | null; section?: 'swing' | 'decision';
    /** HitTrax video: capture + CSV row numbers it joins, in order. */
    hittrax?: { captureId: string; rows: number[]; starts?: number[] };
  },
) {
  return request<any>(`/reports/${reportId}/videos`, {
    method: 'POST',
    body: JSON.stringify(entry),
  });
}

// ---- Training ----

export async function getPlayerPrograms(playerId: string) {
  return request<any[]>(`/training/player/${playerId}`);
}

export async function getTrainingCalendar(playerId: string, year: number, month: number) {
  return request<Record<string, string[]>>(
    `/training/calendar/${playerId}?year=${year}&month=${month}`,
  );
}

// ---- Drill Library ----

export interface Drill {
  id: string;
  name: string;
  tab: string;
  category: string;
  description: string | null;
  videoUrl: string | null;
  createdAt: string;
}

export async function getDrills(tab?: string) {
  const qs = tab ? `?tab=${tab}` : '';
  return request<Drill[]>(`/training/drills${qs}`);
}

export async function searchDrills(query: string, tab?: string) {
  const params = new URLSearchParams({ q: query });
  if (tab) params.set('tab', tab);
  return request<Drill[]>(`/training/drills/search?${params}`);
}

export async function createDrill(data: { name: string; tab: string; category: string; description?: string; videoUrl?: string }) {
  return request<Drill>('/training/drills', { method: 'POST', body: JSON.stringify(data) });
}

/**
 * Set a drill's video. Production goes browser-direct to Bunny (like athlete
 * videos): the buffered POST runs through the web app's /api proxy, which
 * only passes ~10MB of a body and times out at 30s, so a phone clip used to
 * hang Edit Drill on "Uploading..." for good. The buffered route is kept for
 * dev (the presign 503s there) and small files if the direct path errors.
 */
export async function uploadDrillVideo(drillId: string, file: File, onProgress?: (pct: number) => void): Promise<Drill> {
  const token = getAuthToken();
  const authHeaders: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  let presign: BunnyPresign | null = null;
  try {
    const res = await fetch(`/api/training/drills/${drillId}/bunny-presign`, { method: 'POST', headers: authHeaders });
    if (res.ok) presign = await res.json();
  } catch { /* fall through to the buffered upload */ }
  if (presign) {
    await tusToBunny(file, presign, `drill-${drillId}`, onProgress);
    const done = await fetch(`/api/training/drills/${drillId}/bunny-complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({ guid: presign.guid }),
    });
    if (!done.ok) throw new Error(`Video uploaded, but saving it to the drill failed (${done.status})`);
    return done.json();
  }
  return uploadDrillVideoBuffered(drillId, file);
}

async function uploadDrillVideoBuffered(drillId: string, file: File): Promise<Drill> {
  const token = getAuthToken();
  const formData = new FormData();
  formData.append('file', file);

  const res = await fetch(`/api/training/drills/${drillId}/upload-video`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: formData,
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`API ${res.status}: ${body}`);
  }

  return res.json();
}

export async function updateDrill(id: string, data: { name?: string; tab?: string; category?: string; description?: string; videoUrl?: string }) {
  return request<Drill>(`/training/drills/${id}`, { method: 'PUT', body: JSON.stringify(data) });
}

export async function deleteDrill(id: string) {
  return request<void>(`/training/drills/${id}`, { method: 'DELETE' });
}

// ---- Scheduled Drills ----

export interface ScheduledDrill {
  id: string;
  playerId: string;
  drillId: string | null;
  tab: string;
  category: string;
  name: string;
  date: string;
  time: string;
  duration: number;
  notes: string | null;
  // Coach drag-reorder positions (default 0 = fall back to time/canonical order).
  order: number;
  sectionOrder: number;
  /** Modular super-set block (1, 2, 3…); null = a Structured section drill. */
  block?: number | null;
  /** Modular drill environment, JSON {feed, implement, situation}; null = none. */
  environment?: string | null;
  createdAt: string;
  drill: Drill | null;
}

export async function getScheduledDrills(playerId: string, opts?: { startDate?: string; endDate?: string; date?: string; tab?: string }) {
  const params = new URLSearchParams();
  if (opts?.startDate) params.set('startDate', opts.startDate);
  if (opts?.endDate) params.set('endDate', opts.endDate);
  if (opts?.date) params.set('date', opts.date);
  if (opts?.tab) params.set('tab', opts.tab);
  const qs = params.toString() ? `?${params}` : '';
  return request<ScheduledDrill[]>(`/training/schedule/${playerId}${qs}`);
}

/* ── Check-Ins ──────────────────────────────────────────────────────
   An athlete is prompted to check in on any day they have drills
   scheduled; there is no separate "assigned" record, so every shape below
   is derived from the calendar. `date` is always a local "YYYY-MM-DD".
   ────────────────────────────────────────────────────────────────── */

export interface CheckInRecord {
  id: string;
  playerId: string;
  date: string;
  focus: string;
  /** 1-5 check-in ratings; null on check-ins from before they were asked. */
  feelRating: number | null;
  sleepRating: number | null;
  eatRating: number | null;
  checkedInAt: string;
  executedGoal: string | null;
  learned: string | null;
  finishedAt: string | null;
}

/** One day in an athlete's own check-in history. */
export interface CheckInDay {
  date: string;
  drillCount: number;
  checkedIn: boolean;
  finished: boolean;
  focus: string | null;
  feelRating: number | null;
  sleepRating: number | null;
  eatRating: number | null;
  executedGoal: string | null;
  learned: string | null;
  checkedInAt: string | null;
  finishedAt: string | null;
}

/** One athlete's row in the coach's day view. */
export interface DayCheckInRow extends CheckInDay {
  playerId: string;
  firstName: string;
  lastName: string;
  positions: string;
  profilePhoto: string | null;
}

export interface CheckInStatus {
  date: string;
  scheduled: boolean;
  drillCount: number;
  /** Scheduled today AND nothing recorded yet — the cue to show the prompt. */
  shouldPrompt: boolean;
  checkedIn: boolean;
  finished: boolean;
  checkIn: CheckInRecord | null;
}

export async function getCheckInStatus(playerId: string, date: string) {
  return request<CheckInStatus>(
    `/training/check-in/status?playerId=${playerId}&date=${date}`,
  );
}

export async function checkIn(data: {
  playerId: string;
  date: string;
  focus: string;
  feelRating: number;
  sleepRating: number;
  eatRating: number;
}) {
  return request<CheckInRecord>('/training/check-in', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function finishCheckIn(data: {
  playerId: string;
  date: string;
  executedGoal: string;
  learned: string;
}) {
  return request<CheckInRecord>('/training/check-in/finish', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function getPlayerCheckIns(playerId: string) {
  return request<CheckInDay[]>(`/training/check-ins/player/${playerId}`);
}

/** Coach: every athlete scheduled on `date`, with their check-in state. */
export async function getDayCheckIns(date: string) {
  return request<DayCheckInRow[]>(`/training/check-ins/day?date=${date}`);
}

/**
 * Coach: search every athlete's check-in history by name, newest first.
 * Spans all dates — unlike `getDayCheckIns`, which is a single day. Days the
 * athlete missed are included, so the result is the whole record.
 */
export async function searchCheckIns(q: string) {
  return request<DayCheckInRow[]>(`/training/check-ins/search?q=${encodeURIComponent(q)}`);
}

export async function createScheduledDrill(data: {
  playerId: string;
  drillId?: string;
  tab: string;
  category: string;
  name: string;
  date: string;
  time: string;
  duration: number;
  notes?: string;
}) {
  return request<ScheduledDrill>('/training/schedule', { method: 'POST', body: JSON.stringify(data) });
}

export async function createScheduledDrillsBatch(items: {
  playerId: string;
  drillId?: string;
  tab: string;
  category: string;
  name: string;
  date: string;
  time: string;
  duration: number;
  notes?: string;
  /** Optional — set when applying a saved template so the day reproduces
   *  the template's curated drill/section ordering. */
  order?: number;
  sectionOrder?: number;
  block?: number | null;
  environment?: string | null;
}[]) {
  return request<ScheduledDrill[]>('/training/schedule/batch', { method: 'POST', body: JSON.stringify({ items }) });
}

export async function updateScheduledDrill(id: string, data: Partial<ScheduledDrill>) {
  return request<ScheduledDrill>(`/training/schedule/${id}`, { method: 'PUT', body: JSON.stringify(data) });
}

/** Coach drag-reorder: persist new section/drill positions (and optional
 *  cross-athlete reassign) for many drills in one PATCH. */
export async function reorderScheduledDrills(items: {
  id: string;
  order?: number;
  sectionOrder?: number;
  playerId?: string;
  category?: string;
}[]) {
  return request<{ updated: number }>('/training/schedule/reorder', {
    method: 'PATCH',
    body: JSON.stringify({ items }),
  });
}

// ---- Schedule Templates (named, reusable day plans) ----

/** One drill slot inside a saved template — a denormalised snapshot of a
 *  ScheduledDrill minus player/date, plus the drag-reorder positions so an
 *  applied template reproduces the coach's curated ordering. */
export interface ScheduleTemplateItem {
  drillId?: string | null;
  category: string;
  name: string;
  time: string;
  duration: number;
  notes?: string | null;
  order: number;
  sectionOrder: number;
  /** Set on a Modular (super-set block) template: the drill's block. */
  block?: number | null;
  /** Modular drill environment (same JSON as ScheduledDrill.environment). */
  environment?: string | null;
}

export interface ScheduleTemplate {
  id: string;
  name: string;
  tab: string;
  /** JSON string of ScheduleTemplateItem[] — parse with parseTemplateItems. */
  items: string;
  createdById: string | null;
  createdBy: { id: string; name: string | null; email: string } | null;
  createdAt: string;
  updatedAt: string;
}

/** Safe parse for ScheduleTemplate.items — bad JSON yields []. */
export function parseTemplateItems(t: ScheduleTemplate): ScheduleTemplateItem[] {
  try {
    const parsed = JSON.parse(t.items);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Copy one athlete's calendar from `fromDate` forward onto other athletes.
 *
 * Server-side and transactional: each target's drills are REPLACED on the
 * dates the source actually has drills for, and dates the source has nothing
 * on are left alone. The source is skipped if it appears among the targets.
 */
export async function applyCalendarToPlayers(data: {
  sourcePlayerId: string;
  targetPlayerIds: string[];
  fromDate: string;
  /** Workout types (calendar tabs) to copy and replace. Omit for all. */
  tabs?: string[];
  /** Which source dates: the anchor day / its Mon–Sun week / its month /
   *  everything from fromDate (default). */
  scope?: 'day' | 'week' | 'month' | 'all';
  anchorDate?: string;
  /** Ticked facility programs: their athletes get program-day matching. */
  programs?: string[];
  /** Also remove the applied workout types from every target from the start
   *  of the copied range onward (an old, longer plan can't outlive the new). */
  replaceForward?: boolean;
}) {
  return request<{
    players: number; dates: number; drillsPerPlayer: number; drillsWritten: number;
    drillsRemoved: number; skippedLocked: number; summary: string;
    /** Pass to `undoCalendarChange` to roll this apply back. */
    logId: string;
  }>('/training/schedule/apply-calendar', { method: 'POST', body: JSON.stringify(data) });
}

/** What an Apply Calendar would do, without writing anything. */
export async function previewApplyCalendar(data: Parameters<typeof applyCalendarToPlayers>[0]) {
  return request<{
    dryRun: true; players: number; drillsWritten: number; drillsRemoved: number;
    playersLosingDrills: number; skippedLocked: number; missingDays: number;
  }>('/training/schedule/apply-calendar', { method: 'POST', body: JSON.stringify({ ...data, dryRun: true }) });
}

/**
 * Clear chosen workout types from several athletes over a date range (no
 * endDate = from startDate forward). `dryRun` returns the counts only.
 * Logged, so `undoCalendarChange(logId)` restores everything it removed.
 */
export async function clearScheduleGroup(data: {
  playerIds: string[];
  tabs: string[];
  startDate: string;
  endDate?: string;
  dryRun?: boolean;
}) {
  return request<{
    drills: number; players: number; byTab: Record<string, number>;
    dryRun?: true; summary?: string; logId?: string;
  }>('/training/schedule/clear-group', { method: 'POST', body: JSON.stringify(data) });
}

/**
 * Empty an athlete's schedule over a date range.
 *
 * Bounds are explicit dates, not a "day/week/all" keyword — the week a coach
 * sees depends on their locale, and the calendar already knows which dates it
 * drew. Omit both to clear everything.
 */
export async function clearSchedule(data: {
  playerId: string;
  startDate?: string;
  endDate?: string;
}) {
  return request<{ drills: number; days: number; summary: string; logId: string }>(
    '/training/schedule/clear',
    { method: 'POST', body: JSON.stringify(data) },
  );
}

/** Coach notes for one athlete's workout on one day (one per workout type). */
export interface WorkoutNote {
  playerId: string;
  date: string;
  tab: string;
  html: string;
  updatedAt: string | null;
}

/** An athlete's workout notes over a date range (Training calendar). */
export async function getWorkoutNotes(playerId: string, range?: { startDate?: string; endDate?: string }) {
  const qs = new URLSearchParams();
  if (range?.startDate) qs.set('startDate', range.startDate);
  if (range?.endDate) qs.set('endDate', range.endDate);
  const q = qs.toString();
  return request<WorkoutNote[]>(`/training/workout-notes/player/${playerId}${q ? `?${q}` : ''}`);
}

/** Several athletes' notes for one day + workout type (Program board). */
export async function getWorkoutNotesForDay(playerIds: string[], date: string, tab: string) {
  const qs = new URLSearchParams({ date, tab, playerIds: playerIds.join(',') });
  return request<WorkoutNote[]>(`/training/workout-notes/day?${qs}`);
}

/** Save one workout note (blank removes it). */
export async function saveWorkoutNote(data: { playerId: string; date: string; tab: string; html: string }) {
  return request<WorkoutNote>('/training/workout-notes', { method: 'PUT', body: JSON.stringify(data) });
}

/** Notes from the athlete's latest report matching a workout type (null for S&C / none). */
export async function getLatestReportNotes(playerId: string, tab: string) {
  return request<{ report: { reportId: string; title: string | null; createdAt: string; notes: string } | null }>(
    `/training/workout-notes/report/${playerId}?tab=${encodeURIComponent(tab)}`,
  );
}

// ─── Athlete Journal ──────────────────────────────────────────────
export type JournalArea = 'hitting' | 'pitching' | 'catching' | 'infield' | 'outfield';
export const JOURNAL_AREAS: JournalArea[] = ['hitting', 'pitching', 'catching', 'infield', 'outfield'];
export interface JournalQuestion { id: string; area: JournalArea; text: string; order: number }
export interface JournalAnswer { questionId: string | null; question: string; answer: string }
export interface JournalEntry {
  id: string;
  playerId: string;
  area: JournalArea;
  /** The training day it is about, "YYYY-MM-DD". */
  date: string;
  answers: JournalAnswer[];
  thoughts: string | null;
  createdAt: string;
  updatedAt: string;
}

export async function getJournalQuestions(area: JournalArea) {
  return request<JournalQuestion[]>(`/journal/questions?area=${area}`);
}
/** Replace an area's questions (coaches, Settings -> Journal). */
export async function saveJournalQuestions(area: JournalArea, questions: { id?: string; text: string }[]) {
  return request<JournalQuestion[]>(`/journal/questions/${area}`, { method: 'PUT', body: JSON.stringify({ questions }) });
}
export async function getJournalEntries(playerId: string, area?: JournalArea) {
  return request<JournalEntry[]>(`/journal/entries/${playerId}${area ? `?area=${area}` : ''}`);
}
type JournalEntryInput = { date: string; answers: { questionId: string; answer: string }[]; thoughts: string };
export async function createJournalEntry(data: JournalEntryInput & { area: JournalArea }) {
  return request<JournalEntry>('/journal/entries', { method: 'POST', body: JSON.stringify(data) });
}
export async function updateJournalEntry(id: string, data: JournalEntryInput) {
  return request<JournalEntry>(`/journal/entries/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
}
export async function deleteJournalEntry(id: string) {
  return request<{ ok: true }>(`/journal/entries/${id}`, { method: 'DELETE' });
}

// ─── Integrations (outside companies sending data in) ────────────────
export interface IntegrationProvider { slug: string; label: string; kinds: string[] }
export interface IntegrationKeyRow {
  id: string; provider: string; label: string; mode: 'live' | 'test'; keyPrefix: string;
  createdAt: string; lastUsedAt: string | null; revokedAt: string | null; deliveries: number;
}
/** What processing a delivery found (MOVE): athlete, date, catch counts, or an error. */
export interface IntegrationDeliveryResult {
  athlete?: string;
  matchedBy?: 'link' | 'email' | 'athleteId';
  date?: string;
  catches?: number;
  counted?: number;
  revision?: number;
  externalId?: string | null;
  moveId?: string | null;
  createdReport?: boolean;
  wouldCreateReport?: boolean;
  note?: string;
  error?: string;
}
export interface IntegrationDeliveryRow {
  id: string; provider: string; mode: 'live' | 'test'; kind: string; externalId: string | null;
  /** received | processed | preview | unmatched | superseded | error */
  status: string;
  createdAt: string; keyLabel: string | null; keyPrefix: string | null; bytes: number; preview: string;
  playerId: string | null; reportId: string | null; processedAt: string | null;
  result: IntegrationDeliveryResult | null;
}
export interface IntegrationAthleteLinkRow {
  id: string; provider: string; externalRef: string; createdAt: string; playerId: string; athlete: string;
}
export async function getIntegrationProviders() {
  return request<IntegrationProvider[]>('/integrations/providers');
}
/* ── Video quality (Bunny 1080p renditions, admin) ── */
export interface VideoRenditionStatus {
  configured: boolean;
  /** Clips playing Bunny's 1080p MP4. */
  on1080p: number;
  /** Clips checked that have no 1080p copy (720p source or compressed upload). */
  on720p: number;
  /** Clips whose original was too small for 720p (playing 480p / 360p / 240p). */
  onLower: number;
  /** Clips not checked yet (still encoding, or waiting for the next pass). */
  waiting: number;
  recent: { videoId: string; at: string; source: string; outcome: string }[];
}
export async function getVideoRenditionStatus() {
  return request<VideoRenditionStatus>('/videos/renditions');
}
export async function runVideoRenditionCheck() {
  return request<VideoRenditionStatus & { checked: number; upgraded: number }>('/videos/renditions/check', { method: 'POST' });
}

export async function getIntegrationKeys() {
  return request<IntegrationKeyRow[]>('/integrations/keys');
}
/** The plain key comes back ONCE here -- show it, then it is gone. */
export async function createIntegrationKey(data: { provider: string; label: string; mode: 'live' | 'test' }) {
  return request<IntegrationKeyRow & { key: string }>('/integrations/keys', { method: 'POST', body: JSON.stringify(data) });
}
export async function revokeIntegrationKey(id: string) {
  return request<{ ok: true }>(`/integrations/keys/${id}/revoke`, { method: 'POST' });
}
export async function getIntegrationDeliveries(provider?: string) {
  return request<IntegrationDeliveryRow[]>(`/integrations/deliveries${provider ? `?provider=${encodeURIComponent(provider)}` : ''}`);
}
export async function getIntegrationDelivery(id: string) {
  return request<Omit<IntegrationDeliveryRow, 'bytes' | 'preview'> & { payload: unknown }>(`/integrations/deliveries/${id}`);
}
export async function clearTestIntegrationDeliveries() {
  return request<{ deleted: number }>('/integrations/deliveries/test', { method: 'DELETE' });
}
/** Process a delivery again (e.g. one received before mapping existed). */
export async function processIntegrationDelivery(id: string) {
  return request<IntegrationDeliveryRow>(`/integrations/deliveries/${id}/process`, { method: 'POST' });
}
/** "This outside athlete is that athlete" -- saved, then unmatched deliveries are retried. */
export async function linkIntegrationDelivery(id: string, playerId: string) {
  return request<IntegrationDeliveryRow>(`/integrations/deliveries/${id}/link`, { method: 'POST', body: JSON.stringify({ playerId }) });
}
export async function getIntegrationLinks() {
  return request<IntegrationAthleteLinkRow[]>('/integrations/links');
}
export async function removeIntegrationLink(id: string) {
  return request<{ ok: true }>(`/integrations/links/${id}`, { method: 'DELETE' });
}

/* ── Email inbox: TrackMan reports emailed to the app (Admin) ── */
export interface InboxEmailResult {
  athleteName?: string | null; sessionDate?: string | null; sessionType?: string | null;
  athlete?: string; matchedBy?: 'link' | 'name' | 'picked'; pitches?: number; createdReport?: boolean; date?: string;
  reason?: string; error?: string; note?: string;
  /** Placed, but the athlete's Pitching tab is hidden (not marked P / eye-toggled off). */
  warning?: string;
  /** A TrackMan video (not a PDF). */
  kind?: 'video';
  /** Video: "TrackMan · Fastball · 87.0 mph". */
  title?: string;
  /** Video: the name was nearly read as this athlete -- a coach confirms. */
  suggestedPlayerId?: string; suggestedName?: string;
}
export interface InboxEmailRow {
  id: string; fromAddress: string; fromName: string | null; subject: string | null; receivedAt: string;
  /** received | processing | processed | unmatched | held | duplicate | ignored | error */
  status: string;
  /** pdf | csv | video (null = not a file we read). */
  kind?: 'pdf' | 'csv' | 'video' | null;
  filename: string | null; fileSize: number | null; athleteName: string | null; sessionDate: string | null;
  playerId: string | null; reportId: string | null; result: InboxEmailResult; processedAt: string | null;
}
export interface InboxOverview {
  configured: boolean; webhookReady: boolean; apiKeyReady: boolean;
  /** The address(es) coaches send reports to. */
  addresses: string[];
  /** Always allowed: every active coach's login email. */
  coachSenders: string[];
  /** Extra senders an Admin allowed (e.g. TrackMan's own address). */
  extraSenders: string[];
  emails: InboxEmailRow[];
}
export async function getInbox() {
  return request<InboxOverview>('/integrations/inbox');
}
/** "The name on these reports is this athlete" -- remembered; waiting emails are retried. */
export async function linkInboxEmail(id: string, playerId: string) {
  return request<InboxEmailRow>(`/integrations/inbox/${id}/link`, { method: 'POST', body: JSON.stringify({ playerId }) });
}
export async function allowInboxSender(id: string) {
  return request<InboxEmailRow>(`/integrations/inbox/${id}/allow-sender`, { method: 'POST' });
}
export async function processInboxEmail(id: string) {
  return request<InboxEmailRow>(`/integrations/inbox/${id}/process`, { method: 'POST' });
}
export async function removeInboxSender(email: string) {
  return request<{ ok: true }>('/integrations/inbox/senders/remove', { method: 'POST', body: JSON.stringify({ email }) });
}
/* ── TrackMan videos: bulk upload (/trackman-videos) ── */
export interface TrackmanVideoRoster {
  athletes: { id: string; firstName: string; lastName: string }[];
  /** Every name an athlete may appear under on a video (their own + saved TrackMan names). */
  names: { playerId: string; name: string }[];
}
export async function getTrackmanVideoRoster() {
  return request<TrackmanVideoRoster>('/integrations/trackman-videos/roster');
}
/** The athlete's most recent Pitching report (a new "TrackMan Session" one if none). */
export async function trackmanVideoReport(playerId: string) {
  return request<{ reportId: string; created: boolean; date: string; warning?: string }>(
    `/integrations/trackman-videos/athletes/${encodeURIComponent(playerId)}/report`, { method: 'POST' },
  );
}

/** Try the inbox with a PDF, as if this admin had emailed it. */
export async function testInboxUpload(file: File): Promise<InboxEmailRow> {
  const formData = new FormData();
  formData.append('file', file);
  const token = getAuthToken();
  const res = await fetch('/api/integrations/inbox/test/upload', {
    method: 'POST',
    body: formData,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    let msg = 'Upload failed';
    try { msg = (await res.json()).message || msg; } catch { /* keep default */ }
    throw new Error(msg);
  }
  return res.json();
}
/** A MOVE catch's 3D glove path: positions in metres (y = up), t in
 *  seconds; ta / contact / stick are sample indexes (approach start, ball
 *  in the glove, end of the stick). */
export interface MovePathData {
  v: number;
  t: number[];
  p: [number, number, number][];
  q: [number, number, number, number][] | null;
  ta: number;
  contact: number;
  stick: number;
}
export async function getMovePath(catchId: string) {
  return request<MovePathData>(`/integrations/move/paths/${encodeURIComponent(catchId)}`);
}
/** Coach: set (or clear with '') an athlete's Athlete ID. */
export async function setAthleteCode(playerId: string, athleteCode: string) {
  return request<{ athleteCode: string | null; placed: number }>(`/integrations/athlete-code/${playerId}`, {
    method: 'PATCH', body: JSON.stringify({ athleteCode }),
  });
}

export interface CalendarChange {
  id: string;
  kind: 'APPLY' | 'CLEAR' | string;
  summary: string;
  createdAt: string;
  undone: boolean;
  undoneAt: string | null;
  actorName: string | null;
  /** A later change is still standing -- undoing this one may double up days. */
  newerActive: boolean;
}

/** The latest Apply Calendar / Clear changes, newest first. */
export async function listCalendarChanges(limit = 10) {
  return request<CalendarChange[]>(`/training/schedule/changes?limit=${limit}`);
}

/** Roll back a logged Apply Calendar or Clear. */
export async function undoCalendarChange(logId: string) {
  return request<{ restored: number; discarded: number }>(
    `/training/schedule/undo/${logId}`,
    { method: 'POST' },
  );
}

export async function getScheduleTemplates(tab?: string) {
  const qs = tab ? `?tab=${encodeURIComponent(tab)}` : '';
  return request<ScheduleTemplate[]>(`/training/templates${qs}`);
}

export async function createScheduleTemplate(data: { name: string; tab: string; items: ScheduleTemplateItem[] }) {
  return request<ScheduleTemplate>('/training/templates', {
    method: 'POST',
    body: JSON.stringify({ name: data.name, tab: data.tab, items: JSON.stringify(data.items) }),
  });
}

export async function deleteScheduleTemplate(id: string) {
  return request<void>(`/training/templates/${id}`, { method: 'DELETE' });
}

export async function deleteScheduledDrill(id: string) {
  return request<void>(`/training/schedule/${id}`, { method: 'DELETE' });
}

// ---- Education: Classes ----

export interface EduClass {
  id: string;
  sport: string;
  level: string;
  name: string;
  desc: string | null;
  description: string | null;
  videoUrl: string | null;
  lessons: number;
  duration: number;
  emoji: string;
}

export async function getClasses(sport?: string, level?: string) {
  const params = new URLSearchParams();
  if (sport) params.set('sport', sport);
  if (level) params.set('level', level);
  const qs = params.toString() ? `?${params}` : '';
  return request<EduClass[]>(`/education/classes${qs}`);
}

export async function getClassById(id: string) {
  return request<EduClass>(`/education/classes/${id}`);
}

export async function createClass(data: Partial<EduClass>) {
  return request<EduClass>('/education/classes', { method: 'POST', body: JSON.stringify(data) });
}

export async function updateClass(id: string, data: Partial<EduClass>) {
  return request<EduClass>(`/education/classes/${id}`, { method: 'PUT', body: JSON.stringify(data) });
}

export async function deleteClass(id: string) {
  return request<void>(`/education/classes/${id}`, { method: 'DELETE' });
}

// ---- Education: MLB Players ----

export interface MlbVideo {
  id: string;
  playerId: string;
  title: string;
  category: string;
  url: string | null;
  notes: string | null;
}

export interface MlbPlayer {
  id: string;
  name: string;
  positions: string;
  bats: string | null;
  throws: string | null;
  team: string | null;
  emoji: string;
  /** Cover photo as a base64 data URL string. When present,
   *  the player's card thumb + detail-page avatar render the
   *  image instead of the `emoji` icon. Uploaded by coaches
   *  via clicking the avatar/thumb in the Coaching App. */
  coverImageUrl?: string | null;
  heightInches?: number | null;
  weightLbs?: number | null;
  videos?: MlbVideo[];
}

export async function getMlbPlayers(filters?: { position?: string; bats?: string; throws?: string }) {
  const params = new URLSearchParams();
  if (filters?.position) params.set('position', filters.position);
  if (filters?.bats) params.set('bats', filters.bats);
  if (filters?.throws) params.set('throws', filters.throws);
  const qs = params.toString() ? `?${params}` : '';
  return request<MlbPlayer[]>(`/education/mlb/players${qs}`);
}

export async function getMlbPlayer(id: string) {
  return request<MlbPlayer>(`/education/mlb/players/${id}`);
}

export async function createMlbPlayer(data: Partial<MlbPlayer>) {
  return request<MlbPlayer>('/education/mlb/players', { method: 'POST', body: JSON.stringify(data) });
}

export async function updateMlbPlayer(id: string, data: Partial<MlbPlayer>) {
  return request<MlbPlayer>(`/education/mlb/players/${id}`, { method: 'PUT', body: JSON.stringify(data) });
}

export async function deleteMlbPlayer(id: string) {
  return request<void>(`/education/mlb/players/${id}`, { method: 'DELETE' });
}

export async function createMlbVideo(data: { playerId: string; title: string; category: string; url?: string; notes?: string }) {
  return request<MlbVideo>('/education/mlb/videos', { method: 'POST', body: JSON.stringify(data) });
}

export async function updateMlbVideo(id: string, data: { title?: string; category?: string; url?: string; notes?: string }) {
  return request<MlbVideo>(`/education/mlb/videos/${id}`, { method: 'PUT', body: JSON.stringify(data) });
}

export async function deleteMlbVideo(id: string) {
  return request<void>(`/education/mlb/videos/${id}`, { method: 'DELETE' });
}

// ---- Games ----

export async function getGameReports(playerId: string, season?: string) {
  const qs = season ? `?season=${season}` : '';
  return request<any[]>(`/games/player/${playerId}${qs}`);
}

export async function createGameReport(data: {
  playerId: string;
  gameDate: string;
  opponent: string;
  stats: string;
  journal?: string;
  season: string;
}) {
  return request<any>('/games', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

// ─── Posts / Announcements ────────────────────────────────────────
/** The four dashboard tags. Labels + icons live in AnnouncementFeed. */
export type PostTypeCode =
  | 'GENERAL'
  | 'COACHING'
  | 'ANNOUNCEMENT'
  | 'ATHLETES_ANNOUNCEMENT';

export type PostAudienceScope = 'COACHES' | 'ALL_PLAYERS' | 'INDIVIDUAL' | 'PROGRAM';

export interface PostItem {
  id: string;
  type: PostTypeCode;
  title: string;
  body: string | null;
  imageUrl: string | null;
  videoUrl: string | null;
  linkUrl: string | null;
  urgency: 'NORMAL' | 'URGENT';
  taggedPlayerId: string | null;
  /** Who an ATHLETES_ANNOUNCEMENT reaches; always COACHES on the other tags. */
  audienceScope: PostAudienceScope;
  /** CSV of Player ids when audienceScope is INDIVIDUAL. */
  audiencePlayerIds: string;
  /** athleteTypes code when audienceScope is PROGRAM. */
  audienceProgram: string | null;
  /** Whether the REQUESTING coach has flagged this post as seen. Absent for
   *  players — pinning urgent posts is a coach-dashboard behaviour. */
  seen?: boolean;
  taggedPlayer: { id: string; firstName: string; lastName: string; positions: string; profilePhoto: string | null } | null;
  collegeName: string | null;
  position: string | null;
  organizationName: string | null;
  level: string | null;
  authorId: string;
  author: { id: string; email: string; role: string };
  createdAt: string;
  updatedAt: string;
}

export async function getPosts(limit = 50, offset = 0): Promise<PostItem[]> {
  return request(`/posts?limit=${limit}&offset=${offset}`);
}

export async function createPost(data: {
  type: string;
  title: string;
  body?: string;
  imageUrl?: string;
  videoUrl?: string;
  linkUrl?: string;
  urgency?: string;
  taggedPlayerId?: string;
  audienceScope?: PostAudienceScope;
  audiencePlayerIds?: string;
  audienceProgram?: string;
}): Promise<PostItem> {
  return request('/posts', { method: 'POST', body: JSON.stringify(data) });
}

export async function updatePost(id: string, data: {
  type?: string;
  title?: string;
  body?: string;
  imageUrl?: string;
  videoUrl?: string;
  linkUrl?: string;
  urgency?: string;
  taggedPlayerId?: string;
  audienceScope?: PostAudienceScope;
  audiencePlayerIds?: string;
  audienceProgram?: string;
}): Promise<PostItem> {
  return request(`/posts/${id}`, { method: 'PUT', body: JSON.stringify(data) });
}

export async function deletePost(id: string): Promise<void> {
  return request(`/posts/${id}`, { method: 'DELETE' });
}

/** Per-coach "Flag as Seen" — unpins an urgent post from MY dashboard only. */
export async function markPostSeen(id: string): Promise<{ seen: boolean }> {
  return request(`/posts/${id}/seen`, { method: 'POST' });
}

// ---- Analytics / Chart Configs ----

export interface AnalyticsColumn {
  source: string;
  metricType: string;
  unit: string;
  /** Lifting Report / body weight columns: a readable name and picker heading
   *  (source LIFTING = "<TEST>:<KEY>", BODY_WEIGHT = "weight"). */
  label?: string;
  group?: string;
  /** Chart Builder data source: "PLAYER" (Player Data). */
  dataset?: string;
}

export interface ChartDataSource {
  source: string;
  metricType: string;
  label?: string;
  color?: string;
}

export interface ChartConfig {
  id: string;
  createdById: string;
  scope: 'PRIVATE' | 'GLOBAL';
  section: string;
  chartType: string;
  title: string;
  dataSources: string; // JSON string
  dateMode: 'ALL_TIME' | 'RANGE' | 'LAST_N_DAYS';
  dateFrom: string | null;
  dateTo: string | null;
  lastNDays: number | null;
  playerScope: 'ALL' | 'INDIVIDUAL' | string;
  playerIds: string | null; // JSON string[] or null
  dataMode: 'DATE_RANGE' | 'REPORTS';
  reportIds: string | null; // JSON string[] or null
  sortOrder: number;
  rollingWindow?: number | null;
  rollingMode?: 'SMA' | 'EMA' | null;
  targetMin?: number | null;
  targetMax?: number | null;
  pbDirection?: 'MAX' | 'MIN' | null;
  zoneGrid?: '3x3' | '5x5' | null;
  zoneMetric?: 'COUNT' | 'AVG' | 'WHIFF' | null;
  cohortEnabled?: boolean | null;
  cohortMode?: 'GRAD_YEAR' | 'POSITION' | 'ALL' | null;
  /** "PLAYER" | "ds:<DataSet id>" (older charts: "REPORTS" | "VALD"). */
  dataset?: string | null;
  dailyAgg?: 'AVG' | 'MAX' | null;
  /** JSON { dataSetId, row } -- a benchmark line from a Data Set row. */
  benchmark?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChartConfigInput {
  scope?: 'PRIVATE' | 'GLOBAL';
  section: string;
  chartType: string;
  title: string;
  dataSources: ChartDataSource[];
  dateMode?: 'ALL_TIME' | 'RANGE' | 'LAST_N_DAYS';
  dateFrom?: string | null;
  dateTo?: string | null;
  lastNDays?: number | null;
  playerScope?: 'ALL' | 'INDIVIDUAL' | string;
  playerIds?: string[] | null;
  dataMode?: 'DATE_RANGE' | 'REPORTS';
  reportIds?: string[] | null;
  sortOrder?: number;
  rollingWindow?: number | null;
  rollingMode?: 'SMA' | 'EMA' | null;
  targetMin?: number | null;
  targetMax?: number | null;
  pbDirection?: 'MAX' | 'MIN' | null;
  zoneGrid?: '3x3' | '5x5' | null;
  zoneMetric?: 'COUNT' | 'AVG' | 'WHIFF' | null;
  cohortEnabled?: boolean | null;
  cohortMode?: 'GRAD_YEAR' | 'POSITION' | 'ALL' | null;
  /** Data Source: "PLAYER" (Player Data) or "ds:<DataSet id>". */
  dataset?: string | null;
  /** One point per day: the day's average or max. */
  dailyAgg?: 'AVG' | 'MAX' | null;
  /** A benchmark line from a Data Set row (Player Data charts). */
  benchmark?: { dataSetId: string; row: string } | null;
}

/* ── Data -> Data Sets: uploaded reference tables (coaches only) ── */
export interface DataSetColumn { key: string; name: string; unit: string; link?: { source: string; metricType: string } | null }
export interface DataSetRow { label: string; values: Record<string, number | null> }
export interface DataSetSummary {
  id: string;
  name: string;
  description: string | null;
  source: string | null;
  labelColumn: string;
  columns: DataSetColumn[];
  rowLabels: string[];
  rowCount: number;
  rows?: DataSetRow[];
  createdAt: string;
  updatedAt: string;
}
export interface DataSetInput {
  name: string;
  description?: string | null;
  source?: string | null;
  labelColumn: string;
  columns: DataSetColumn[];
  rows: DataSetRow[];
}
export async function listDataSets() {
  return request<DataSetSummary[]>('/analytics/datasets');
}
export async function getDataSet(id: string) {
  return request<DataSetSummary>(`/analytics/datasets/${id}`);
}
export async function saveDataSet(data: DataSetInput, id?: string) {
  return request<DataSetSummary>(id ? `/analytics/datasets/${id}` : '/analytics/datasets', { method: id ? 'PUT' : 'POST', body: JSON.stringify(data) });
}
export async function deleteDataSet(id: string) {
  return request<{ ok: true }>(`/analytics/datasets/${id}`, { method: 'DELETE' });
}

/** `builder`: the Chart Builder's columns (Athlete Reports + VALD, each metric
 *  once, named). Without it: device columns (Metric Builder, Device Data). */
export async function getAnalyticsColumns(forWhat?: 'builder'): Promise<AnalyticsColumn[]> {
  return request(`/analytics/columns${forWhat ? `?for=${forWhat}` : ''}`);
}

export async function getChartConfigs(section?: string): Promise<ChartConfig[]> {
  const q = section ? `?section=${encodeURIComponent(section)}` : '';
  return request(`/analytics/configs${q}`);
}

export async function createChartConfig(data: ChartConfigInput): Promise<ChartConfig> {
  return request('/analytics/configs', { method: 'POST', body: JSON.stringify(data) });
}

export async function updateChartConfig(id: string, data: Partial<ChartConfigInput>): Promise<ChartConfig> {
  return request(`/analytics/configs/${id}`, { method: 'PUT', body: JSON.stringify(data) });
}

export async function deleteChartConfig(id: string): Promise<void> {
  return request(`/analytics/configs/${id}`, { method: 'DELETE' });
}

export interface ChartEvaluation {
  config: ChartConfig;
  series: Array<{
    source: string;
    metricType: string;
    label: string;
    /** When true this series is the class-average overlay, not the focal athlete. */
    cohort?: boolean;
    /** A Data Set row drawn as a dashed benchmark line. */
    benchmark?: boolean;
    /** This athlete's bar beside a Data Set's groups. */
    athlete?: boolean;
    points: Array<{ date: string; value: number }>;
  }>;
}

export async function evaluateChartConfig(id: string, playerId: string): Promise<ChartEvaluation> {
  return request(`/analytics/configs/${id}/evaluate/${playerId}`);
}

export async function previewChartConfig(playerId: string, data: ChartConfigInput): Promise<ChartEvaluation> {
  return request(`/analytics/preview/${playerId}`, { method: 'POST', body: JSON.stringify(data) });
}

// ──────────────────────────────────────────────────────────────
// Club Teams
// ──────────────────────────────────────────────────────────────

export interface ClubTeam {
  id: string;
  name: string;
  logoUrl: string | null;
  websiteUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ClubTeamInput {
  name: string;
  logoUrl?: string | null;
  websiteUrl?: string | null;
}

export async function getClubTeams(): Promise<ClubTeam[]> {
  return request('/club-teams');
}

export async function createClubTeam(data: ClubTeamInput): Promise<ClubTeam> {
  return request('/club-teams', { method: 'POST', body: JSON.stringify(data) });
}

/** A rename is carried to every athlete on the team (athletesUpdated). */
export async function updateClubTeam(id: string, data: Partial<ClubTeamInput>): Promise<ClubTeam & { athletesUpdated?: number }> {
  return request(`/club-teams/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
}

/** Deleting clears the team from every athlete on it. */
export async function deleteClubTeam(id: string): Promise<{ ok: boolean; athletesCleared: number }> {
  return request(`/club-teams/${id}`, { method: 'DELETE' });
}

export async function getClubTeamUsage(id: string): Promise<{ athletes: number }> {
  return request(`/club-teams/${id}/usage`);
}

// ──────────────────────────────────────────────────────────────
// High Schools (same shape as Club Teams; athletes store the name)
// ──────────────────────────────────────────────────────────────

export interface HighSchool extends ClubTeam {
  /** Athletic conference the list / drop-down groups by; a few schools are
   *  in two (conference2). */
  conference: string | null;
  conference2: string | null;
  city: string | null;
}
export interface HighSchoolInput extends ClubTeamInput {
  conference?: string | null;
  conference2?: string | null;
  city?: string | null;
}
/** What the High School drop-down needs (also all the public list has). */
export type HighSchoolOption = Pick<HighSchool, 'name' | 'conference' | 'conference2' | 'city' | 'logoUrl'>;

/** The list for the sign-up and inquiry pages (no account needed). */
export async function getPublicHighSchools(): Promise<HighSchoolOption[]> {
  return request('/high-schools/public');
}

/** Settings: add the Minnesota schools by conference (safe to re-run). */
export async function importMinnesotaHighSchools(): Promise<{ added: number; updated: number; total: number; matched: { list: string; yours: string }[] }> {
  return request('/high-schools/import-mn', { method: 'POST' });
}

/** Athletes whose school is spelled differently from a list school. */
export async function getHighSchoolAthleteMatches(): Promise<{ changes: { from: string; to: string; athletes: number }[] }> {
  return request('/high-schools/athlete-matches');
}

export async function applyHighSchoolAthleteMatches(): Promise<{ athletesUpdated: number; spellings: number }> {
  return request('/high-schools/athlete-matches', { method: 'POST' });
}

export async function getHighSchools(): Promise<HighSchool[]> {
  return request('/high-schools');
}

export async function createHighSchool(data: HighSchoolInput): Promise<HighSchool> {
  return request('/high-schools', { method: 'POST', body: JSON.stringify(data) });
}

/** A rename is carried to every athlete at the school (athletesUpdated). */
export async function updateHighSchool(id: string, data: Partial<HighSchoolInput>): Promise<HighSchool & { athletesUpdated?: number }> {
  return request(`/high-schools/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
}

/** Deleting clears the school from every athlete who lists it. */
export async function deleteHighSchool(id: string): Promise<{ ok: boolean; athletesCleared: number }> {
  return request(`/high-schools/${id}`, { method: 'DELETE' });
}

export async function getHighSchoolUsage(id: string): Promise<{ athletes: number }> {
  return request(`/high-schools/${id}/usage`);
}

/** Adds every school already typed on athlete profiles to the list. */
export async function addHighSchoolsFromAthletes(): Promise<{ added: number }> {
  return request('/high-schools/from-athletes', { method: 'POST' });
}

// ──────────────────────────────────────────────────────────────
// Colleges
// ──────────────────────────────────────────────────────────────

export interface College {
  id: string;
  name: string;
  logoUrl: string | null;
  websiteUrl: string | null;
  division: string | null;
  /** From the national NCAA list: conference (the baseball one where it
   *  differs), city / state, a short name search also matches ("LSU"), and
   *  whether the school has baseball. Empty on a coach-added school. */
  conference?: string | null;
  city?: string | null;
  state?: string | null;
  shortName?: string | null;
  baseball?: boolean | null;
  createdAt: string;
  updatedAt: string;
}

export interface CollegeInput {
  name: string;
  logoUrl?: string | null;
  websiteUrl?: string | null;
  division?: string | null;
  conference?: string | null;
  city?: string | null;
  state?: string | null;
}

/** What the College drop-down needs (also all the public list has). */
export type CollegeOption = Pick<College, 'name' | 'division' | 'logoUrl'>
  & { conference?: string | null; city?: string | null; state?: string | null; shortName?: string | null };

export async function getColleges(): Promise<College[]> {
  return request('/colleges');
}

/* The list is 1,000+ schools once the NCAA list is on, and every athlete
   profile needs it (the commitment logo) -- load it once and reuse it for a
   few minutes. Any add / edit / delete / import here drops the copy. */
let collegeCache: { at: number; list: Promise<College[]> } | null = null;
const COLLEGE_CACHE_MS = 5 * 60_000;

/** getColleges(), reused for a few minutes (see above). */
export function getCollegesCached(): Promise<College[]> {
  if (!collegeCache || Date.now() - collegeCache.at > COLLEGE_CACHE_MS) {
    const list = getColleges();
    collegeCache = { at: Date.now(), list };
    list.catch(() => { collegeCache = null; });
  }
  return collegeCache.list;
}

/** The list for the sign-up page (no account needed). */
export async function getPublicColleges(): Promise<CollegeOption[]> {
  return request('/colleges/public');
}

export interface NcaaImportPlan {
  add: number;
  update: number;
  renamed: { from: string; to: string; athletes: number }[];
  unsure: { name: string; why: string }[];
  kept: number;
  total: number;
}

/** Settings: what "Add NCAA colleges" would change (nothing is saved). */
export async function previewNcaaColleges(): Promise<NcaaImportPlan> {
  return request('/colleges/import-ncaa');
}

/** Settings: add every NCAA D1/D2/D3 college (safe to re-run). */
export async function importNcaaColleges(): Promise<NcaaImportPlan & { added: number; updated: number }> {
  collegeCache = null;
  return request('/colleges/import-ncaa', { method: 'POST' });
}

export async function createCollege(data: CollegeInput): Promise<College> {
  collegeCache = null;
  return request('/colleges', { method: 'POST', body: JSON.stringify(data) });
}

/** A rename is carried to every athlete committed to it (athletesUpdated). */
export async function updateCollege(id: string, data: Partial<CollegeInput>): Promise<College & { athletesUpdated?: number }> {
  collegeCache = null;
  return request(`/colleges/${id}`, { method: 'PATCH', body: JSON.stringify(data) });
}

/** Deleting clears the commitment from every athlete committed to it. */
export async function deleteCollege(id: string): Promise<{ ok: boolean; athletesCleared: number }> {
  collegeCache = null;
  return request(`/colleges/${id}`, { method: 'DELETE' });
}

export async function getCollegeUsage(id: string): Promise<{ athletes: number }> {
  return request(`/colleges/${id}/usage`);
}

// ---- Security policy reports (Settings → Integrations, admins) ----
export interface CspReport { directive: string; blocked: string; page: string; count: number; lastAt: string }

export async function getCspReports(): Promise<CspReport[]> {
  return request('/health/csp-reports');
}

// ---- Export all data (Settings → Academy, admins) ----
export interface ExportTable { key: string; label: string; count: number }
export interface ExportPage { key: string; label: string; skip: number; rows: Record<string, unknown>[]; done: boolean }

export async function getExportTables(): Promise<ExportTable[]> {
  return request('/export/tables');
}

export async function getExportPage(key: string, skip: number, take = 2000): Promise<ExportPage> {
  return request(`/export/tables/${encodeURIComponent(key)}?skip=${skip}&take=${take}`);
}

// ---- Live Sessions ----
/* Coach-led capture flows backed by the LiveSessionsModule on the API.
 * Two modes share the same surface:
 *   • TRAINING — one row per athlete on each clip recorded; clips
 *                attach to the player on session-end save.
 *   • LIVE     — per-batter at-bats with pitch-by-pitch tracking;
 *                video is optional per at-bat. (Phase 3+.) */

export type LiveSessionMode = 'TRAINING' | 'LIVE';
export type LiveSessionStatus = 'ACTIVE' | 'COMPLETED' | 'CANCELLED';

export interface LiveSession {
  id: string;
  createdById: string;
  mode: LiveSessionMode;
  position: string | null;
  status: LiveSessionStatus;
  startedAt: string;
  endedAt: string | null;
  notes: string | null;
}

export interface LiveSessionDetail extends LiveSession {
  trainingClips: TrainingClipDetail[];
  atBats: unknown[]; // shape filled in Phase 3
}

export interface TrainingClipDetail {
  id: string;
  liveSessionId: string;
  playerId: string;
  videoId: string | null;
  savedToReportId: string | null;
  recordedAt: string;
  player: { id: string; firstName: string; lastName: string; positions: string | null; profilePhoto: string | null };
  video: { id: string; originalUrl: string | null; hlsUrl: string | null; thumbnailUrl: string | null; status: string } | null;
}

export async function createLiveSession(input: {
  mode: LiveSessionMode;
  position?: string;
  notes?: string;
}): Promise<LiveSession> {
  return request('/live-sessions', { method: 'POST', body: JSON.stringify(input) });
}

export async function getLiveSession(id: string): Promise<LiveSessionDetail> {
  return request(`/live-sessions/${id}`);
}

export async function getRecentLiveSessions(limit = 25): Promise<(LiveSession & { _count: { trainingClips: number; atBats: number } })[]> {
  return request(`/live-sessions?limit=${limit}`);
}

export async function updateLiveSession(
  id: string,
  input: { notes?: string; status?: LiveSessionStatus },
): Promise<LiveSession> {
  return request(`/live-sessions/${id}`, { method: 'PATCH', body: JSON.stringify(input) });
}

export async function endLiveSession(id: string): Promise<LiveSession> {
  return request(`/live-sessions/${id}/end`, { method: 'POST' });
}

// ── Training Clips (nested under live-sessions) ──

export async function createTrainingClip(
  sessionId: string,
  input: { playerId: string; videoId?: string; savedToReportId?: string },
): Promise<TrainingClipDetail> {
  return request(`/live-sessions/${sessionId}/training-clips`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateTrainingClip(
  clipId: string,
  input: { videoId?: string | null; savedToReportId?: string | null },
): Promise<TrainingClipDetail> {
  return request(`/live-sessions/training-clips/${clipId}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export async function deleteTrainingClip(clipId: string): Promise<void> {
  return request(`/live-sessions/training-clips/${clipId}`, { method: 'DELETE' });
}

// ── At-Bats + Pitches (LIVE-mode capture) ──

export const PITCH_TYPES = [
  'FASTBALL', 'SINKER', 'CUTTER', 'SLIDER', 'CURVEBALL',
  'SWEEPER', 'CHANGEUP', 'SPLITTER', 'KNUCKLEBALL',
] as const;
export type PitchType = (typeof PITCH_TYPES)[number];

export const PITCH_RESULTS = [
  'STRIKE_LOOKING', 'STRIKE_SWINGING', 'STRIKE_OUT_LOOKING', 'STRIKE_OUT_SWINGING',
  'FOUL', 'BALL', 'FLY_BALL', 'GROUND_BALL', 'LINE_DRIVE', 'BARREL', 'WALK',
] as const;
export type PitchResult = (typeof PITCH_RESULTS)[number];

/** Pitch results that terminate the at-bat — closing it should
 *  set the AB outcome and stamp endedAt. */
export const TERMINAL_PITCH_RESULTS: ReadonlySet<PitchResult> = new Set<PitchResult>([
  'STRIKE_OUT_LOOKING', 'STRIKE_OUT_SWINGING',
  'FLY_BALL', 'GROUND_BALL', 'LINE_DRIVE', 'BARREL',
  'WALK',
]);

/** Quality-of-contact options for balls in play — a separate dimension
 *  from the batted-ball type (LINE_DRIVE / FLY_BALL / GROUND_BALL). The
 *  coach picks one after the in-play result and before the spray
 *  location. Barrel% across balls in play derives from these. Legacy
 *  ABs that recorded a BARREL `outcome` keep that and have no QoC. */
export const QUALITY_OF_CONTACT = ['BARREL', 'JAM', 'CAP'] as const;
export type QualityOfContact = (typeof QUALITY_OF_CONTACT)[number];

export interface AtBat {
  id: string;
  liveSessionId: string | null;
  hitterId: string;
  pitcherId: string | null;
  pitcherHandedness: string | null;
  reportId: string | null;
  videoId: string | null;
  outcome: string | null;
  /** Normalized spray-chart coordinates set when the coach taps
   *  the live-tracker mini field for in-play outcomes (BARREL /
   *  FLY_BALL / GROUND_BALL / LINE_DRIVE). Both values in [0,1]
   *  where x is horizontal (0 = pull-side foul, 1 = oppo-side
   *  foul) and y is depth (0 = home plate, 1 = deep outfield).
   *  Null for K / BB / in-progress. */
  sprayX: number | null;
  sprayY: number | null;
  /** Quality of contact for balls in play — separate from the batted-ball
   *  type in `outcome`. "BARREL" | "JAM" | "CAP" | null. Null for legacy
   *  ABs (which may carry BARREL in `outcome` instead), K / BB, and
   *  in-progress at-bats. */
  qualityOfContact: string | null;
  startedAt: string;
  endedAt: string | null;
}

export interface AtBatDetail extends AtBat {
  hitter:  { id: string; firstName: string; lastName: string; positions: string | null };
  pitcher: { id: string; firstName: string; lastName: string; positions: string | null; throws: string | null } | null;
  pitches: Pitch[];
}

export interface Pitch {
  id: string;
  atBatId: string;
  pitchNumber: number;
  pitchType: string;
  callBallStrike: string | null;
  result: string | null;
  recordedAt: string;
}

export async function createAtBat(sessionId: string, input: {
  hitterId: string;
  pitcherId?: string | null;
  pitcherHandedness?: string | null;
}): Promise<AtBat> {
  return request(`/live-sessions/${sessionId}/at-bats`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateAtBat(atBatId: string, input: {
  outcome?: string | null;
  endedAt?: string | null;
  reportId?: string | null;
  videoId?: string | null;
}): Promise<AtBat> {
  return request(`/live-sessions/at-bats/${atBatId}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export async function closeAtBat(
  atBatId: string,
  outcome: string,
  spray?: { x: number; y: number } | null,
  qualityOfContact?: string | null,
): Promise<AtBat> {
  return request(`/live-sessions/at-bats/${atBatId}/close`, {
    method: 'POST',
    body: JSON.stringify({
      outcome,
      sprayX: spray?.x ?? null,
      sprayY: spray?.y ?? null,
      qualityOfContact: qualityOfContact ?? null,
    }),
  });
}

export async function deleteAtBat(atBatId: string): Promise<void> {
  return request(`/live-sessions/at-bats/${atBatId}`, { method: 'DELETE' });
}

export async function listAtBats(filters: {
  hitterId?: string;
  pitcherId?: string;
  pitcherHandedness?: 'L' | 'R';
  limit?: number;
  since?: string;
}): Promise<AtBatDetail[]> {
  const params = new URLSearchParams();
  if (filters.hitterId)          params.set('hitterId', filters.hitterId);
  if (filters.pitcherId)         params.set('pitcherId', filters.pitcherId);
  if (filters.pitcherHandedness) params.set('pitcherHandedness', filters.pitcherHandedness);
  if (filters.limit)             params.set('limit', String(filters.limit));
  if (filters.since)             params.set('since', filters.since);
  return request(`/live-sessions/at-bats?${params}`);
}

export async function createPitch(atBatId: string, input: {
  pitchType: PitchType | string;
  callBallStrike?: 'BALL' | 'STRIKE' | null;
  result?: PitchResult | string | null;
}): Promise<Pitch> {
  return request(`/live-sessions/at-bats/${atBatId}/pitches`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updatePitch(pitchId: string, input: {
  pitchType?: PitchType | string;
  callBallStrike?: 'BALL' | 'STRIKE' | null;
  result?: PitchResult | string | null;
}): Promise<Pitch> {
  return request(`/live-sessions/pitches/${pitchId}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export async function deletePitch(pitchId: string): Promise<void> {
  return request(`/live-sessions/pitches/${pitchId}`, { method: 'DELETE' });
}

// ---- Direct Messages ----

export interface MessageContact {
  id: string;
  name: string;
  role: 'COACH' | 'PLAYER' | 'PARENT';
  photo: string | null;
}

export interface DirectMessage {
  id: string;
  senderId: string;
  recipientId: string;
  body: string | null;
  videoUrl: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface Conversation {
  user: MessageContact;
  lastMessage: DirectMessage;
  unreadCount: number;
}

export interface MessageThread {
  user: MessageContact;
  messages: DirectMessage[];
}

/** Directory of users the current user may start a conversation with. */
export function getMessageContacts(): Promise<MessageContact[]> {
  return request('/messages/contacts');
}

/** The current user's conversations (latest message + unread count each). */
export function getConversations(): Promise<Conversation[]> {
  return request('/messages/conversations');
}

/** Total unread messages for the current user (drives the bell badge). */
export function getUnreadMessageCount(): Promise<{ count: number }> {
  return request('/messages/unread-count');
}

/** Full history with another user; opening it marks their messages read. */
export function getMessageThread(userId: string): Promise<MessageThread> {
  return request(`/messages/thread/${userId}`);
}

/** Send a message (text and/or an attached video URL) to another user. */
export function sendMessage(input: {
  recipientId: string;
  body?: string;
  videoUrl?: string;
}): Promise<DirectMessage> {
  return request('/messages', { method: 'POST', body: JSON.stringify(input) });
}

/* ─── College divisions ──────────────────────────────────────────
   The governing-body + division tags a College can carry, in the
   order they should be presented (both in the picker and as list
   section headings). Declared here rather than in the Settings page
   so the roster/commitment pickers can group by the same order
   without importing UI code.

   Stored as a plain nullable string on College rather than a Prisma
   enum: `db push` is the migration path here, and a school with no
   division yet (or one added later, e.g. a new NJCAA tier) must not
   require a schema change to keep working. */
export const COLLEGE_DIVISIONS = [
  'NCAA D1',
  'NCAA D2',
  'NCAA D3',
  'NJCAA D1',
  'NJCAA D2',
  'NJCAA D3',
  'NAIA',
] as const;

export type CollegeDivision = typeof COLLEGE_DIVISIONS[number];

/** Heading used for colleges that have no division set yet. */
export const COLLEGE_DIVISION_UNASSIGNED = 'Unassigned';

/* ── Lifting Dashboard (VALD ForceDecks / DynaMo / SmartSpeed + typed results) ── */

export interface LiftingCatalogMetric { key: string; label: string; unit: string; group?: string; digits?: number; better?: 'high' | 'low' | null }
export interface LiftingCatalogTest { code: string; label: string; source: string; metrics: LiftingCatalogMetric[] }
export interface LiftingMetricRef { test: string; metric: string }
export interface LiftingKpi {
  id: string;
  label: string;
  metric?: string;
  ratio?: { num: LiftingMetricRef; den: LiftingMetricRef };
  unit: string;
  /** Shown value = stored value x factor (e.g. cm -> in). */
  factor: number;
  digits: number;
  better: 'high' | 'low' | null;
}
export interface LiftingBubble { id: string; title: string; test: string; note?: string; kpis: LiftingKpi[] }
export interface LiftingConfig { version: 1; bubbles: LiftingBubble[] }
export interface LiftingConfigResponse { config: LiftingConfig; isDefault: boolean; catalog: LiftingCatalogTest[]; canEdit: boolean }
/** An athlete's dashboard: their own layout (personal) or the default. */
export interface LiftingPlayerLayoutResponse extends LiftingConfigResponse { personal: boolean; updatedAt: string | null }
export interface LiftingTestRow {
  id: string;
  source: string;
  testType: string;
  recordedAt: string;
  metrics: Record<string, number>;
  notes: string | null;
}
export interface LiftingTeamRow { playerId: string; testType: string; recordedAt: string; metrics: Record<string, number> }

/* ── VALD import (Settings -> Lifting -> VALD Import) ── */
export interface ValdFilters {
  devices: ('forcedecks' | 'dynamo' | 'smartspeed')[];
  /** Test codes NOT imported (default none = every test type). */
  excludedTestTypes: string[];
  sportIds: string[];
  groupIds: string[];
  /** ForceDecks tags only -- DynaMo / SmartSpeed tests can't be tagged. */
  tagIds: string[];
  playerIds: string[];
}
export interface ValdSettings {
  manual: ValdFilters & { from: string; to: string };
  auto: ValdFilters & { enabled: boolean; everyDays: number; lastRunAt: string | null };
}
export interface ValdPullReport {
  kind: 'manual' | 'auto';
  from: string;
  to: string;
  startedAt: string;
  finishedAt: string | null;
  running: boolean;
  phase: string;
  added: number;
  replaced: number;
  filteredOut: number;
  /** Athletes whose Physical tab the pull turned on. */
  physicalShown?: number;
  /** ForceDecks weigh-ins saved to athletes' weight history. */
  weighIns?: number;
  unmatched: { name: string; birthday: string | null; reason: string; tests: number }[];
  error: string | null;
}
export interface ValdStatus {
  configured: boolean;
  settings: ValdSettings;
  job: ValdPullReport | null;
  last: ValdPullReport | null;
  nextAutoAt: string | null;
}
export interface ValdOptions {
  configured: boolean;
  sports: { id: string; name: string; category: string }[];
  groups: { id: string; name: string; category: string }[];
  tags: { id: string; name: string; type: string }[];
  testTypes: { code: string; label: string; device: 'forcedecks' | 'dynamo' | 'smartspeed' }[];
  athletes: { id: string; name: string }[];
}
export async function getValdStatus() {
  return request<ValdStatus>('/lifting/vald/status');
}
export async function getValdOptions(refresh = false) {
  return request<ValdOptions>(`/lifting/vald/options${refresh ? '?refresh=1' : ''}`);
}
export async function saveValdSettings(settings: Partial<ValdSettings>) {
  return request<ValdStatus>('/lifting/vald/settings', { method: 'PUT', body: JSON.stringify(settings) });
}
/** PULL: saves these as the manual settings and starts the import. */
export async function startValdPull(manual: ValdSettings['manual']) {
  return request<ValdStatus>('/lifting/vald/pull', { method: 'POST', body: JSON.stringify(manual) });
}
export async function getLiftingConfig() {
  return request<LiftingConfigResponse>('/lifting/config');
}
export async function saveLiftingConfig(config: LiftingConfig) {
  return request<LiftingConfigResponse>('/lifting/config', { method: 'PUT', body: JSON.stringify(config) });
}
export async function resetLiftingConfig() {
  return request<LiftingConfigResponse>('/lifting/config', { method: 'DELETE' });
}
export async function getLiftingPlayerLayout(playerId: string) {
  return request<LiftingPlayerLayoutResponse>(`/lifting/players/${playerId}/layout`);
}
export async function saveLiftingPlayerLayout(playerId: string, config: LiftingConfig) {
  return request<LiftingPlayerLayoutResponse>(`/lifting/players/${playerId}/layout`, { method: 'PUT', body: JSON.stringify(config) });
}
/** Back to the default layout. */
export async function resetLiftingPlayerLayout(playerId: string) {
  return request<LiftingPlayerLayoutResponse>(`/lifting/players/${playerId}/layout`, { method: 'DELETE' });
}
export interface LiftingOwnLayout { playerId: string; name: string; updatedAt: string; config: LiftingConfig }
export async function getLiftingLayouts() {
  return request<LiftingOwnLayout[]>('/lifting/layouts');
}
/** The same own layout for several athletes at once. */
export async function saveLiftingLayouts(playerIds: string[], config: LiftingConfig) {
  return request<LiftingOwnLayout[]>('/lifting/layouts', { method: 'PUT', body: JSON.stringify({ playerIds, config }) });
}
/** Put several athletes back on the default layout. */
export async function resetLiftingLayouts(playerIds: string[]) {
  return request<LiftingOwnLayout[]>('/lifting/layouts/reset', { method: 'POST', body: JSON.stringify({ playerIds }) });
}
export async function getLiftingEditors() {
  return request<{ id: string; name: string; level: string; liftingEditor: boolean }[]>('/lifting/editors');
}
export async function setLiftingEditor(userId: string, on: boolean) {
  return request<{ ok: true }>(`/lifting/editors/${userId}`, { method: 'PATCH', body: JSON.stringify({ on }) });
}
export async function getLiftingTests(playerId: string) {
  return request<LiftingTestRow[]>(`/lifting/players/${playerId}/tests`);
}
/** Values are in the stored units (see LiftingCatalogMetric.unit). */
export async function addLiftingTest(playerId: string, data: { testType: string; recordedAt: string; metrics: Record<string, number>; notes?: string }) {
  return request<LiftingTestRow>(`/lifting/players/${playerId}/tests`, { method: 'POST', body: JSON.stringify(data) });
}
export async function deleteLiftingTest(id: string) {
  return request<{ ok: true }>(`/lifting/tests/${id}`, { method: 'DELETE' });
}
export async function getLiftingTeam() {
  return request<LiftingTeamRow[]>('/lifting/team');
}

/* ── Data -> Studies (coach-only) ── */
export interface StudyMeasure { id: string; label: string; unit: string; group: string; better: 'high' | 'low' | null; digits: number }
export interface StudyAthlete { id: string; name: string; gradYear: number | null; positions: string[]; athleteTypes: string[]; photo: string | null; seasonStats?: string | null }
/** [athlete index, "YYYY-MM-DD", value] */
export type StudyPoint = [number, string, number];
export interface StudyData { athletes: StudyAthlete[]; series: Record<string, StudyPoint[]> }
export interface SavedStudy {
  id: string;
  title: string;
  type: string;
  config: any;
  conclusion: string | null;
  pinned: boolean;
  createdById: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface StudyValdFilters {
  configured: boolean;
  groups: { id: string; name: string; category: string; playerIds: string[] }[];
  tags: { id: string; name: string; type: string; playerIds: string[] }[];
}
export async function getStudyValdFilters(refresh = false) {
  return request<StudyValdFilters>(`/studies/vald-filters${refresh ? '?refresh=1' : ''}`);
}
export async function getStudyMeasures() {
  return request<StudyMeasure[]>('/studies/measures');
}
export async function getStudyData(measures: string[], from?: string | null, to?: string | null) {
  return request<StudyData>('/studies/data', { method: 'POST', body: JSON.stringify({ measures, from: from || undefined, to: to || undefined }) });
}
export async function listStudies() {
  return request<SavedStudy[]>('/studies');
}
export async function saveStudy(study: { id?: string; title: string; type: string; config: any; conclusion?: string | null; pinned?: boolean }) {
  const { id, ...body } = study;
  return request<SavedStudy>(id ? `/studies/${id}` : '/studies', { method: id ? 'PUT' : 'POST', body: JSON.stringify(body) });
}
export async function deleteStudy(id: string) {
  return request<{ ok: true }>(`/studies/${id}`, { method: 'DELETE' });
}

/* ── HitTrax screen capture (Videos → HitTrax, Admin + Coach) ─────────────
   See apps/api/src/modules/hittrax. Live pitches are a preview; nothing
   reaches an athlete until the session CSV is uploaded and the review is
   saved. */

export type HitTraxCaptureStatus = 'LIVE' | 'WAITING_CSV' | 'SAVING' | 'SAVED';
export type HitTraxSwingKind = 'pending' | 'contact' | 'noContact' | 'tee';

export interface HitTraxPitch {
  localId: number;
  p: number | null;
  block: number;
  at: number;
  kind: HitTraxSwingKind;
  ev: number | null;
  la: number | null;
  dist: number | null;
  pts: number | null;
  foul: boolean;
  marked: boolean;
  late: boolean;
  playerId: string | null;
  removed?: boolean;
  /** Starred in the live list: always goes in the athlete's video. */
  starred?: boolean;
}

export interface HitTraxSavedAthlete {
  playerId: string; name: string; uploadId: string | null; reportId: string; reportCreated: boolean; rows: number; metrics: number;
  /** Saved Video only: just the video went on the report, no swing numbers. */
  noData?: boolean;
  /** The numbers were added later from the Saved screen. */
  addedAt?: string;
  /** Swings in their video, saved with their numbers (Data + Video) -- or,
   *  with `addedAt`, in the video-only save before the numbers were added. */
  videoRows?: number;
}

export interface HitTraxCapture {
  id: string;
  status: HitTraxCaptureStatus;
  startedAt: string;
  endedAt: string | null;
  tzOffsetMin: number;
  timeZone: string | null;
  clockSkewMs: number;
  lastP: number | null;
  block: number;
  csvName: string | null;
  csvAt: string | null;
  savedAt: string | null;
  result: { saved?: HitTraxSavedAthlete[]; error?: string };
  selections: { at: number; playerId: string | null; by?: 'cage' }[];
  /** The session's athletes, in button order (absent from older servers). */
  lineup?: string[];
  athletes: Record<string, string>;
  pitches: HitTraxPitch[];
}

export interface HitTraxCaptureSummary {
  id: string;
  status: HitTraxCaptureStatus;
  startedAt: string;
  endedAt: string | null;
  createdBy: string | null;
  pitches: number;
  athletes: number;
  csvName: string | null;
  csvAt: string | null;
  savedAt: string | null;
  saved?: HitTraxSavedAthlete[];
}

export interface HitTraxReviewRow {
  n: number; at: number; p: number | null; tee: boolean;
  velo: number; la: number | null; dist: number | null; pts: number | null; res: string;
  playerId: string | null; localId: number | null;
  how: 'counter' | 'time' | 'tee' | 'selection';
  warn: string | null;
  /** Starred in the live list (absent from servers before stars existed). */
  starred?: boolean;
}

export interface HitTraxReview {
  rows: HitTraxReviewRow[];
  athletes: { playerId: string; name: string; rows: number; inPlay: number; noContact: number; tee: number; from: number | null; to: number | null; warnings: number }[];
  names: Record<string, string>;
  unassigned: number;
  warnings: string[];
  offsetMs: number | null;
  csvFrom: number;
  csvTo: number;
  /** Saved capture only: 'saved' = each row shows the athlete it was saved
      to; 'matched' = saved before that was kept, so matched again. */
  assignment?: 'saved' | 'matched';
}

/** Captures per page of the list (the API's LIST_PAGE). */
export const HITTRAX_LIST_PAGE = 40;

/** Newest first; `before` (the id of the last capture shown) = the next older page. */
export function listHitTraxCaptures(before?: string) {
  return request<HitTraxCaptureSummary[]>(`/hittrax/captures${before ? `?before=${encodeURIComponent(before)}` : ''}`);
}

export function startHitTraxCapture(body: { tzOffsetMin: number; timeZone: string | null; playerId?: string | null; clientNow: number }) {
  return request<HitTraxCapture>('/hittrax/captures', { method: 'POST', body: JSON.stringify(body) });
}

export function getHitTraxCapture(id: string) {
  return request<HitTraxCapture>(`/hittrax/captures/${id}`);
}

export function saveHitTraxPitches(id: string, body: { pitches: HitTraxPitch[]; lastP: number | null; block: number }) {
  return request<{ ok: true; saved: number }>(`/hittrax/captures/${id}/pitches`, { method: 'POST', body: JSON.stringify(body) });
}

export function selectHitTraxAthlete(id: string, playerId: string | null, at: number) {
  return request<{ ok: true }>(`/hittrax/captures/${id}/select`, { method: 'POST', body: JSON.stringify({ playerId, at }) });
}

/** The capture page checking in: gets picks made on the cage tablet. */
export function syncHitTraxCapture(id: string, body: { since: number; clientNow: number; sharing: boolean; paused: boolean }) {
  return request<{ live: boolean; picks: { at: number; playerId: string | null }[]; lineup: string[]; screens: number }>(
    /* Gives up after 8 s: one stuck on bad Wi-Fi would hold up every later one. */
    `/hittrax/captures/${id}/sync`, { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(8000) },
  );
}

/** Put athletes on / take them off the session's buttons. */
export function setHitTraxLineup(id: string, body: { add?: string[]; remove?: string[] }) {
  return request<{ lineup: string[] }>(`/hittrax/captures/${id}/lineup`, { method: 'POST', body: JSON.stringify(body) });
}

/** A tablet connected to the cage screen (/cage). */
export interface CageTablet {
  id: string;
  name: string;
  connectedAt: string | null;
  lastSeenAt: string | null;
  /** On and showing the cage screen right now. */
  on: boolean;
}

export function listCageTablets() {
  return request<CageTablet[]>('/hittrax/screens');
}

/** A 6-digit code to type into the tablet (good for 10 minutes). */
export function addCageTablet() {
  return request<{ id: string; name: string; code: string; expiresAt: string }>('/hittrax/screens', { method: 'POST' });
}

export function removeCageTablet(id: string) {
  return request<{ ok: true }>(`/hittrax/screens/${id}`, { method: 'DELETE' });
}

export function assignHitTraxPitches(id: string, body: { localIds: number[]; playerId?: string | null; removed?: boolean }) {
  return request<{ ok: true; changed: number }>(`/hittrax/captures/${id}/assign`, { method: 'POST', body: JSON.stringify(body) });
}

export function finishHitTraxCapture(id: string) {
  return request<HitTraxCapture>(`/hittrax/captures/${id}/finish`, { method: 'POST' });
}

export function resumeHitTraxCapture(id: string) {
  return request<HitTraxCapture>(`/hittrax/captures/${id}/resume`, { method: 'POST' });
}

export function discardHitTraxCapture(id: string) {
  return request<{ ok: true }>(`/hittrax/captures/${id}/discard`, { method: 'POST' });
}

export async function uploadHitTraxCsv(id: string, file: File): Promise<HitTraxReview> {
  const formData = new FormData();
  formData.append('file', file);
  const token = getAuthToken();
  const res = await fetch(`/api/hittrax/captures/${id}/csv`, {
    method: 'POST',
    body: formData,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) throw await toError(res);
  return res.json();
}

export function getHitTraxReview(id: string) {
  return request<HitTraxReview>(`/hittrax/captures/${id}/review`);
}

/** `rows` = every row's athlete (kept, so the saved session can be viewed
    later). `dataPlayers` = the athletes ticked Data (their numbers are
    added); `videoRows` = the swings in the videos (how a Video-only athlete
    is saved). `withData: false` = nobody's numbers. */
export function saveHitTraxCapture(
  id: string, rows: { n: number; playerId: string | null }[],
  opts: { withData?: boolean; videoRows?: number[]; dataPlayers?: string[] } = {},
) {
  const withData = opts.withData !== false;
  return request<{ ok: true; saved: HitTraxSavedAthlete[] }>(`/hittrax/captures/${id}/save`, {
    method: 'POST',
    body: JSON.stringify({
      rows, withData, videoRows: opts.videoRows ?? [],
      ...(withData && opts.dataPlayers ? { dataPlayers: opts.dataPlayers } : {}),
    }),
  });
}

/** Saved capture: put a video-only athlete's swing numbers on their stats after all. */
export function addHitTraxNumbers(id: string, playerId: string) {
  return request<HitTraxCapture>(`/hittrax/captures/${id}/add-numbers`, { method: 'POST', body: JSON.stringify({ playerId }) });
}

/* ── Data -> Player Data ─────────────────────────────────────────────── */

export type PlayerDataSection = 'PITCHING' | 'HITTING' | 'CATCHING' | 'INFIELD' | 'OUTFIELD' | 'SPEED' | 'OTHER';
export type PlayerDataCell = string | number | null;
export type PlayerDataRef =
  | { kind: 'metrics'; ids: string[] }
  | { kind: 'typed'; reportId: string; block: string; check: string }
  | { kind: 'entry'; reportId: string; entryId: string; of?: 'blast' | 'fullswing' | 'hittrax' | 'trackman' }
  | { kind: 'box'; reportId: string; path: string; list: 'attempts' | 'csvAttempts'; index: number; value: number }
  | { kind: 'move'; reportId: string; sessionId: string; catchId: string }
  | { kind: 'armThrow'; reportId: string; root: 'infieldAssessment' | 'outfieldAssessment'; index: number; value: number };
export interface PlayerDataVideo { id?: string; url?: string; title: string; startSec?: number }
export interface PlayerDataPoint {
  ref: PlayerDataRef;
  at: string | null;
  report: { id: string; title: string } | null;
  session: string | null;
  cells: Record<string, PlayerDataCell>;
  videos: PlayerDataVideo[];
  label: string;
  warn?: string;
}
export interface PlayerDataTable {
  key: string;
  section: PlayerDataSection;
  title: string;
  note?: string;
  columns: { key: string; label: string; numeric: boolean }[];
  points: PlayerDataPoint[];
}
/** One session to chart: an upload, one day of it (Player Data -> Charts). */
export interface PlayerDataSession {
  id: string;
  section: 'HITTING' | 'PITCHING';
  source: 'HITTRAX' | 'FULL_SWING' | 'TRACKMAN';
  /** First and last reading (ISO). */
  from: string;
  to: string;
  /** Batted balls, or pitches. */
  count: number;
  uploadId: string;
  /** A HitTrax POI file of the same session. */
  poiUploadId: string | null;
  report: string | null;
  file: string | null;
  /** Charts it has readings for; none = numbers only. */
  charts: ('spray' | 'zone' | 'contact' | 'pitches')[];
}
export interface PlayerDataResult {
  player: { id: string; name: string };
  tables: PlayerDataTable[];
  /** Newest first; `repeated` = copies of the same session left out. */
  charts: { sessions: PlayerDataSession[]; repeated: { HITTING: number; PITCHING: number } };
  deleted: number;
}
export interface DeletedDataPoint {
  id: string;
  section: PlayerDataSection;
  tableKey: string;
  label: string;
  at: string | null;
  deletedAt: string;
  deletedByName: string | null;
  expiresAt: string;
}

export async function getPlayerData(playerId: string) {
  return request<PlayerDataResult>(`/player-data/${encodeURIComponent(playerId)}`);
}
export async function deletePlayerDataPoint(playerId: string, ref: PlayerDataRef) {
  return request<{ ok: true; deletedId: string }>(`/player-data/${encodeURIComponent(playerId)}/delete`, {
    method: 'POST',
    body: JSON.stringify({ ref }),
  });
}
export async function getDeletedDataPoints(playerId: string) {
  return request<DeletedDataPoint[]>(`/player-data/${encodeURIComponent(playerId)}/deleted`);
}
export async function restoreDataPoint(id: string) {
  return request<{ ok: true }>(`/player-data/deleted/${encodeURIComponent(id)}/restore`, { method: 'POST' });
}

