'use client';

import { rem } from '@/lib/rem';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import * as api from '@/lib/api';
import type { ClubTeam, College, ClubTeamInput, CollegeInput, HighSchool, HighSchoolInput } from '@/lib/api';
import { MN_CONFERENCES, mnConference } from '@/lib/mn-conferences';
import { COLLEGE_CONFERENCES } from '@/lib/college-conferences';
import { groupCollegesByConference, searchColleges } from '@/components/CollegePicker';
import { SignOutEverywhereButton } from '@/components/SignOutEverywhereButton';
import { ProfilePhotoPicker } from '@/components/ProfilePhotoPicker';
import { AthleteAvatar } from '@/components/AthleteAvatar';
import { PendingInvites, type PendingInviteRow } from '@/components/PendingInvites';
import { AcademyTab } from './AcademyTab';
import { LeaderboardSettingsTab } from './LeaderboardSettingsTab';
import { DrillsTab } from './DrillsTab';
import { ProgramsTab } from './ProgramsTab';
import { JournalTab } from './JournalTab';
import { IntegrationsTab } from './IntegrationsTab';
import { LiftingTab } from './LiftingTab';
import nextDynamic from 'next/dynamic';
import styles from './page.module.css';
import eduStyles from '../education/page.module.css';
import dashStyles from '../page.module.css';
import theme from '../dashTheme.module.css';
import { EduHeader, IconGear } from '../education/EduHeader';

/* The athlete's My Profile tab IS the profile's Edit Profile window (same
   form, every field), loaded only when an athlete opens the tab. */
const ReportModal = nextDynamic(
  () => import('@/app/athletes/[id]/ReportModal').then((m) => m.ReportModal),
  { ssr: false },
);

import {
  getAllCameraLabels, setCameraLabel, syncCameraSettings, getRecordingQuality, setRecordingQuality,
  type RecordingQuality,
} from '@/lib/camera-labels';
import { tzOpt } from '@/lib/academy';
import { useTheme, type Theme } from '@/lib/theme-context';

type TabKey = 'account' | 'notifications' | 'data' | 'teams' | 'drills' | 'programs' | 'journal' | 'cameras' | 'myProfile' | 'staff' | 'academy' | 'integrations' | 'lifting' | 'leaderboards';

export default function SettingsPage() {
  const router = useRouter();
  const { user, isLoading, isCoach, isAdmin, isViewer, logout } = useAuth();
  const [tab, setTab] = useState<TabKey>('account');
  // Coach config tools (import/manage) are for editing coaches; viewers are read-only.
  const isEditorCoach = isCoach && !isViewer;

  useEffect(() => {
    if (!isLoading && !user) router.replace('/login');
  }, [isLoading, user, router]);

  /* Deep links: /settings?tab=lifting (the Lifting page's "Edit layout"),
     /settings?tab=integrations (an emailed report that needs attention). */
  useEffect(() => {
    const want = new URLSearchParams(window.location.search).get('tab');
    if (want === 'lifting' || want === 'integrations') setTab(want);
  }, []);

  if (isLoading || !user) return null;

  const playerId: string | null = (user as any)?.playerId || null;

  const tabs: Array<{ key: TabKey; label: string }> = [
    { key: 'account', label: 'Account' },
    ...(!isCoach && playerId ? ([{ key: 'myProfile' as TabKey, label: 'My Profile' }]) : []),
    /* Athletes have no notification settings: report, video and Coach
       Review notifications always reach them. */
    ...(isCoach ? ([{ key: 'notifications' as TabKey, label: 'Notifications' }]) : []),
    ...(isEditorCoach ? ([{ key: 'teams' as TabKey, label: 'Teams & Colleges' }]) : []),
    /* The drill library as a spreadsheet; typing in its blank bottom row
       adds a drill (view-only coaches just see the lists). */
    ...(isCoach ? ([{ key: 'drills' as TabKey, label: 'Drills' }]) : []),
    /* Facility programs: season dates + weekday start times (view-only
       coaches see them read-only). */
    ...(isCoach ? ([{ key: 'programs' as TabKey, label: 'Programs' }]) : []),
    /* The questions athletes answer in each area's journal (view-only
       coaches see them read-only). */
    ...(isCoach ? ([{ key: 'journal' as TabKey, label: 'Journal' }]) : []),
    /* Admin-only "Staff" tab — create + manage coach accounts and access levels. */
    ...(isAdmin ? ([{ key: 'staff' as TabKey, label: 'Staff' }]) : []),
    /* Admin-only "Academy" tab — name, logos, contact info, email wording,
       reply-to, new-athlete switch, time zone. */
    ...(isAdmin ? ([{ key: 'academy' as TabKey, label: 'Academy' }]) : []),
    /* Admin-only "Leaderboards" tab -- which boards show, board size, whose
       results count and whether athletes can see them. */
    ...(isAdmin ? ([{ key: 'leaderboards' as TabKey, label: 'Leaderboards' }]) : []),
    /* Integrations: the Connections list (status + sales-rep contacts, which
       replaced the Data & Integrations tab) for coaches; API keys and what
       partners sent stay Admin-only. Hidden from viewers. */
    ...(isEditorCoach ? ([{ key: 'integrations' as TabKey, label: 'Integrations' }]) : []),
    /* Lifting Dashboard layout -- Admins + coaches switched on as Lifting
       editors (the tab itself tells other coaches they can't edit). */
    ...(isEditorCoach ? ([{ key: 'lifting' as TabKey, label: 'Lifting' }]) : []),
    /* Coach "Cameras" tab — OBS-style friendly names for each attached video
       input, used by Live Training's multi-angle recording. Hidden from viewers. */
    ...(isEditorCoach ? ([{ key: 'cameras' as TabKey, label: 'Cameras' }]) : []),
  ];

  return (
    <div className={`${eduStyles.page} ${dashStyles.coachDash}`}>
      <EduHeader
        tone="light"
        chipInline
        icon={<IconGear />}
        eyebrow="Preferences"
        title="Settings"
        accent="Hub"
        subtitle="Manage your account and preferences"
      />

      {/* Tab chips in a lined bubble (like the Athlete Hub's positions):
          solid .field chips, the active one solid off-white / ink. */}
      <div className={`${styles.tabs} ${theme.bubble} ${theme.pad}`}>
        {tabs.map((t) => (
          <button
            key={t.key}
            className={`${styles.tab} ${tab === t.key ? styles.tabActive : theme.field} ${theme.firm}`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* The active tab's cards sit inside one lined bubble (Video Library
          layering): plain cards, lighter inputs. */}
      <div className={`${theme.bubble} ${styles.contentBubble}`}>
      {tab === 'account' && <AccountTab user={user} onLogout={logout} isCoach={isCoach} />}
      {tab === 'myProfile' && !isCoach && playerId && <MyProfileTab playerId={playerId} />}
      {tab === 'notifications' && isCoach && <NotificationsTab isCoach={isCoach} />}
      {tab === 'teams' && isEditorCoach && <TeamsAndCollegesTab />}
      {tab === 'drills' && isCoach && <DrillsTab />}
      {tab === 'programs' && isCoach && <ProgramsTab />}
      {tab === 'journal' && isCoach && <JournalTab />}
      {tab === 'staff' && isAdmin && <StaffTab />}
      {tab === 'academy' && isAdmin && <AcademyTab />}
      {tab === 'leaderboards' && isAdmin && <LeaderboardSettingsTab />}
      {tab === 'integrations' && isEditorCoach && <IntegrationsTab isAdmin={isAdmin} />}
      {tab === 'lifting' && isEditorCoach && <LiftingTab />}
      {tab === 'cameras' && isEditorCoach && <CamerasTab />}
      </div>
    </div>
  );
}

/* ─── Cameras ──────────────────────────────────────────────────
   Lists every detected video input device (built-in cameras, USB
   webcams, capture cards). The coach types a friendly OBS-style
   label per device; labels are saved to localStorage via the shared
   helper and consumed by Live Training's multi-angle capture flow.

   Permission gating: browsers hide device labels until the page has
   been granted camera access at least once. The panel surfaces a
   "Grant camera access" button when needed so coaches see actual
   names like "Logitech BRIO" instead of "Camera 1" / "Camera 2".
   ──────────────────────────────────────────────────────────────── */
/* Recording quality choices (Settings → Cameras). Phones and tablets top
   out at 60 fps at 1080p whatever is picked here. */
const QUALITY_OPTIONS: { value: RecordingQuality; label: string; sub: string }[] = [
  { value: 'high', label: 'High speed', sub: '1080p, up to 240 fps on desktop high-speed cameras (60 fps on phones and iPads). Biggest files.' },
  { value: 'standard', label: 'Standard', sub: '1080p, up to 60 fps on every device. Smaller desktop files.' },
  { value: 'saver', label: 'Data saver', sub: '720p, up to 30 fps. Smallest files and uploads.' },
];

function CamerasTab() {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [labels, setLabels] = useState(() => getAllCameraLabels());
  const [quality, setQuality] = useState<RecordingQuality>(() => getRecordingQuality());
  const [qualityMsg, setQualityMsg] = useState('');
  const [permissionState, setPermissionState] = useState<'unknown' | 'granted' | 'denied'>('unknown');
  const [refreshKey, setRefreshKey] = useState(0);

  /* Names + quality are academy-wide (saved on the server): load the
     latest, and follow changes saved while this tab is open. */
  useEffect(() => {
    const reread = () => { setLabels(getAllCameraLabels()); setQuality(getRecordingQuality()); };
    void syncCameraSettings().then(reread);
    window.addEventListener('camera-labels:changed', reread);
    return () => window.removeEventListener('camera-labels:changed', reread);
  }, []);

  const pickQuality = async (q: RecordingQuality) => {
    const prev = quality;
    setQuality(q);
    setQualityMsg('');
    try {
      await setRecordingQuality(q);
      setQualityMsg('Saved');
      window.setTimeout(() => setQualityMsg(''), 1500);
    } catch (e: any) {
      setQuality(prev);
      setQualityMsg(e?.message || 'Could not save');
    }
  };

  /* Refresh the device list. Calls enumerateDevices() and filters
     to video inputs only. Re-runs when `refreshKey` bumps (after
     a permission grant) so the now-labeled devices appear. */
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return;
    let cancelled = false;
    navigator.mediaDevices.enumerateDevices().then((list) => {
      if (cancelled) return;
      /* Hide virtual cameras (OBS Virtual Camera, NVIDIA Broadcast,
         etc.) — they wrap physical cams and just clutter the
         settings list. Same filter the Live Training page uses so
         the two surfaces report the same camera roster. */
      const VIRTUAL_CAM_PATTERNS = [
        /obs\s*virtual/i,
        /\bvirtual\s*camera\b/i,
        /nvidia\s*broadcast/i,
        /snap\s*camera/i,
        /xsplit\s*vcam/i,
      ];
      const isVirtual = (label: string | undefined) =>
        !!label && VIRTUAL_CAM_PATTERNS.some((re) => re.test(label));
      const videoInputs = list.filter(
        (d) => d.kind === 'videoinput' && !isVirtual(d.label),
      );
      setDevices(videoInputs);
      /* If any device reports an empty `label`, permission probably
         hasn't been granted yet — Chrome / Firefox hide the label
         until then. Surface the prompt button below. */
      const anyEmpty = videoInputs.some((d) => !d.label);
      setPermissionState(anyEmpty ? 'unknown' : 'granted');
    }).catch(() => { /* ignore */ });
    return () => { cancelled = true; };
  }, [refreshKey]);

  async function requestPermission() {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true });
      /* Immediately stop the stream — we only needed the permission
         grant; the device list will refresh with real labels on the
         next enumerateDevices() pass below. */
      stream.getTracks().forEach((t) => t.stop());
      setPermissionState('granted');
      setRefreshKey((k) => k + 1);
    } catch {
      setPermissionState('denied');
    }
  }

  /* Two connected cameras with the same hardware name (two of the same
     model) can't be told apart on another computer, so their names are
     only kept for this browser's device ids. */
  const hardwareCount = (hw: string) => devices.filter((d) => d.label === hw).length;

  function handleLabelChange(d: MediaDeviceInfo, newLabel: string) {
    setCameraLabel(d.deviceId, newLabel, d.label, !!d.label && hardwareCount(d.label) === 1);
    setLabels(getAllCameraLabels());
  }

  return (
    <div className={styles.section}>
      <div className={styles.card}>
        <h2 className={styles.cardTitle}>Camera Inputs</h2>
        <p className={styles.cardDesc}>
          Type a friendly name for each connected camera (OBS-style).
          Names are used by Live Training&apos;s multi-angle recording —
          each saved clip&apos;s title appends the camera label so the
          gallery reads at a glance. Names are saved for the whole academy,
          so they follow each camera to any computer it&apos;s plugged into.
        </p>

        {permissionState !== 'granted' && (
          <div style={{ marginBottom: 12 }}>
            <button
              type="button"
              className={styles.btn}
              onClick={requestPermission}
            >
              Grant camera access
            </button>
            {permissionState === 'denied' && (
              <p style={{ marginTop: 8, color: 'var(--danger, #fda4af)', fontSize: rem(12) }}>
                Camera permission was denied. Enable it in your browser settings, then refresh.
              </p>
            )}
          </div>
        )}

        {devices.length === 0 ? (
          <p className={styles.cardDesc}>No cameras detected. Plug one in and refresh the page.</p>
        ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {devices.map((d, i) => {
            const fallback = d.label || `Camera ${i + 1}`;
            const saved = labels.byId[d.deviceId] || (d.label && hardwareCount(d.label) === 1 ? labels.byLabel[d.label] : '') || '';
            return (
              <div
                key={d.deviceId || i}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: 12,
                  alignItems: 'center',
                  padding: '10px 12px',
                  background: 'rgba(255,255,255,0.04)',
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                }}
              >
                <div>
                  <div style={{ fontSize: rem(13), fontWeight: 600, color: 'var(--text)' }}>
                    {fallback}
                  </div>
                  <div style={{ fontSize: rem(10), color: 'var(--text-muted)', fontFamily: "'DM Mono', ui-monospace, monospace", marginTop: 2 }}>
                    {/* Short id chip so the coach can match the
                        camera back if browsers display the same name
                        for two devices. */}
                    {d.deviceId.slice(0, 8) || '—'}
                  </div>
                </div>
                <input
                  type="text"
                  placeholder="e.g. Side Angle, Bullpen Mound, Cage Front"
                  value={saved}
                  onChange={(e) => handleLabelChange(d, e.target.value)}
                  style={{
                    background: 'rgba(255,255,255,0.04)',
                    border: '1px solid var(--border)',
                    borderRadius: 6,
                    padding: '8px 10px',
                    color: 'var(--text)',
                    fontSize: rem(13),
                    fontFamily: 'inherit',
                    width: '100%',
                    boxSizing: 'border-box',
                  }}
                />
              </div>
            );
          })}
        </div>
        )}
      </div>

      <div className={styles.card}>
        <h2 className={styles.cardTitle}>
          Recording quality
          {qualityMsg && (
            <span style={{ marginLeft: 8, fontSize: rem(12), fontWeight: 600, color: qualityMsg === 'Saved' ? '#34D399' : '#E11D48' }}>
              {qualityMsg}
            </span>
          )}
        </h2>
        <p className={styles.cardDesc}>
          What the app&apos;s own recorders ask the camera for: Live Training, Live At-Bat and
          Record video on a player profile. Applies to every coach and device.
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {QUALITY_OPTIONS.map((o) => (
            <label
              key={o.value}
              style={{
                display: 'flex', alignItems: 'flex-start', gap: 10, cursor: 'pointer',
                padding: '10px 12px', borderRadius: 8,
                border: `1px solid ${quality === o.value ? 'var(--accent)' : 'var(--border)'}`,
              }}
            >
              <input
                type="radio"
                name="recording-quality"
                checked={quality === o.value}
                onChange={() => void pickQuality(o.value)}
                style={{ marginTop: 3 }}
              />
              <span>
                <span style={{ display: 'block', fontSize: rem(13), fontWeight: 700, color: 'var(--text)' }}>{o.label}</span>
                <span style={{ display: 'block', fontSize: rem(12), color: 'var(--text-muted)', marginTop: 2 }}>{o.sub}</span>
              </span>
            </label>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ─── Account ──────────────────────────────────────────────── */

/* Light / Dark / Mixed (was the sidebar's cycle button). Saved per device,
   like before -- a phone and the facility TV can each keep their own. */
const APPEARANCE_OPTIONS: { value: Theme; label: string; sub: string }[] = [
  { value: 'light', label: 'Light', sub: 'Light bubbles on a light background' },
  { value: 'dark', label: 'Dark', sub: 'Dark bubbles on a dark background' },
  { value: 'mixed', label: 'Mixed', sub: 'Dark bubbles on a light background' },
];

function AppearanceCard() {
  const { theme: current, setTheme } = useTheme();
  return (
    <div className={styles.card}>
      <h3 className={styles.cardTitle}>Appearance</h3>
      <p className={styles.cardDesc}>How the app looks on this device.</p>
      <div role="radiogroup" aria-label="Appearance" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8 }}>
        {APPEARANCE_OPTIONS.map((o) => {
          const on = current === o.value;
          return (
            <button
              key={o.value}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => setTheme(o.value)}
              style={{
                textAlign: 'left', cursor: 'pointer', padding: '10px 12px', borderRadius: 10,
                border: `1px solid ${on ? 'var(--accent)' : 'var(--border)'}`,
                background: on ? 'rgba(127,127,127,0.12)' : 'transparent',
                color: 'var(--text)', fontFamily: 'inherit',
              }}
            >
              <span style={{ display: 'block', fontSize: rem(13), fontWeight: 700 }}>{o.label}</span>
              <span style={{ display: 'block', fontSize: rem(11), color: 'var(--text-muted)', marginTop: 2 }}>{o.sub}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function AccountTab({ user, onLogout, isCoach }: { user: any; onLogout: () => void; isCoach: boolean }) {
  const { refresh, isAdmin, isViewer, isParent } = useAuth();
  /* Account types. Viewer-level coaches are Coaches with view-only access,
     noted underneath. */
  const accountType = isParent ? 'Parent' : !isCoach ? 'Athlete' : isAdmin ? 'Coach Admin' : 'Coach';
  const [profile, setProfile] = useState<api.AccountProfile | null>(null);
  const [email, setEmail] = useState(user.email || '');
  /* Asked for only when the login email is being changed. */
  const [emailPw, setEmailPw] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [phone, setPhone] = useState('');
  const [position, setPosition] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileMsg, setProfileMsg] = useState('');
  const [profileErr, setProfileErr] = useState('');

  // Change-password form
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [savingPw, setSavingPw] = useState(false);
  const [pwMsg, setPwMsg] = useState('');
  const [pwErr, setPwErr] = useState('');

  useEffect(() => {
    api.getMe()
      .then((p) => {
        setProfile(p);
        const nameParts = (p.name || '').trim().split(/\s+/);
        setFirstName(nameParts[0] || '');
        setLastName(nameParts.slice(1).join(' '));
        setPhone(p.phone || '');
        setPosition(p.position || '');
        setEmail(p.email || user.email || '');
      })
      .catch(() => { /* fall back to session values below */ });
  }, []);

  const emailChanging = email.trim().toLowerCase() !== (profile?.email || user.email || '').toLowerCase();

  const saveProfile = async () => {
    if (emailChanging && !emailPw) { setProfileErr('Enter your current password to change your email'); return; }
    setSavingProfile(true);
    setProfileMsg('');
    setProfileErr('');
    try {
      const fullName = [firstName.trim(), lastName.trim()].filter(Boolean).join(' ');
      /* An athlete's name is edited in My Profile (the player profile), not
         here -- so their save leaves the account name alone. */
      const updated = await api.updateAccount({
        ...(isCoach ? { name: fullName, position } : {}),
        email,
        phone,
        ...(emailChanging ? { currentPassword: emailPw } : {}),
      });
      setProfile(updated);
      setEmailPw('');
      // The login email may have changed -- refresh the session so the stored
      // email (and what they sign in with) reflects it.
      await refresh();
      setProfileMsg('Saved.');
      setTimeout(() => setProfileMsg(''), 2000);
    } catch (e: any) {
      setProfileErr(e?.message || 'Save failed');
    } finally {
      setSavingProfile(false);
    }
  };

  const savePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwErr('');
    setPwMsg('');
    if (newPw.length < 8) { setPwErr('New password must be at least 8 characters'); return; }
    if (newPw !== confirmPw) { setPwErr('Passwords do not match'); return; }
    setSavingPw(true);
    try {
      await api.changePassword(curPw, newPw);
      setPwMsg('Password changed. Your other devices were signed out.');
      setCurPw(''); setNewPw(''); setConfirmPw('');
      setTimeout(() => setPwMsg(''), 4000);
    } catch (e: any) {
      setPwErr(e?.message || 'Could not change password');
    } finally {
      setSavingPw(false);
    }
  };

  const isPrimaryAdmin = profile?.isPrimaryAdmin ?? false;

  return (
    <div className={styles.section}>
      <div className={styles.card}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 2 }}>
          <h3 className={styles.cardTitle} style={{ margin: 0 }}>Account Information</h3>
          {/* Coaches sign themselves out everywhere here; athletes have it
              in its own card further down, above Delete account. */}
          {isCoach && <span className={styles.signOutWrap} style={{ marginLeft: 'auto' }}><SignOutEverywhereButton /></span>}
          {isPrimaryAdmin && (
            <span
              style={{
                fontSize: rem(10), fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase',
                color: 'var(--admin-tag, #3d8bfd)', border: '1px solid var(--admin-tag-border, rgba(61,139,253,0.4))', borderRadius: 999,
                padding: '3px 9px',
              }}
            >
              Primary Admin
            </span>
          )}
        </div>
        <p className={styles.cardDesc}>Your account details and contact info.</p>

        {/* Coaches' own picture (athletes set theirs on My Profile). Saves
            straight away; the sidebar picks it up via refresh(). */}
        {isCoach && profile && (
          <ProfilePhotoPicker
            firstName={firstName || profile.name?.split(/\s+/)[0] || ''}
            lastName={lastName || profile.name?.split(/\s+/).slice(1).join(' ') || ''}
            initialPhoto={profile.photo}
            onSave={async (dataUrl) => (await api.setMyPhoto(dataUrl)).photo}
            onRemove={async () => { await api.removeMyPhoto(); }}
            onChange={() => { void refresh(); }}
          />
        )}

        <div className={styles.row}>
          <div className={styles.rowLabel}>
            <span className={styles.rowTitle}>Email</span>
            <span className={styles.rowSub}>The email you sign in with — update it here</span>
          </div>
          <input
            className={styles.input}
            type="email"
            autoComplete="off"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
          />
        </div>
        {emailChanging && (
          <div className={styles.row}>
            <div className={styles.rowLabel}>
              <span className={styles.rowTitle}>Current password</span>
              <span className={styles.rowSub}>Needed to change the email you sign in with</span>
            </div>
            <input
              className={styles.input}
              type="password"
              autoComplete="current-password"
              value={emailPw}
              onChange={(e) => setEmailPw(e.target.value)}
              placeholder="Current password"
            />
          </div>
        )}
        <div className={styles.row}>
          <div className={styles.rowLabel}>
            <span className={styles.rowTitle}>Account type</span>
            {isViewer && <span className={styles.rowSub}>View-only access</span>}
          </div>
          <span className={styles.rowSub}>{accountType}{isPrimaryAdmin ? ' · Primary Admin' : ''}</span>
        </div>
        {isCoach && (
          <>
            <div className={styles.row}>
              <div className={styles.rowLabel}>
                <span className={styles.rowTitle}>First name</span>
                <span className={styles.rowSub}>Shown in place of your email where supported</span>
              </div>
              <input className={styles.input} value={firstName} onChange={(e) => setFirstName(e.target.value)} placeholder="e.g. Connor" />
            </div>
            <div className={styles.row}>
              <div className={styles.rowLabel}>
                <span className={styles.rowTitle}>Last name</span>
              </div>
              <input className={styles.input} value={lastName} onChange={(e) => setLastName(e.target.value)} placeholder="e.g. Olson" />
            </div>
          </>
        )}
        <div className={styles.row}>
          <div className={styles.rowLabel}>
            <span className={styles.rowTitle}>Phone</span>
          </div>
          <input className={styles.input} type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="(555) 123-4567" />
        </div>
        {isCoach && (
          <div className={styles.row}>
            <div className={styles.rowLabel}>
              <span className={styles.rowTitle}>Position</span>
              <span className={styles.rowSub}>Your role at the facility</span>
            </div>
            <input className={styles.input} value={position} onChange={(e) => setPosition(e.target.value)} placeholder="e.g. Hitting Coordinator" />
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 14 }}>
          <button className={styles.btn} onClick={saveProfile} disabled={savingProfile}>
            {savingProfile ? 'Saving…' : 'Save'}
          </button>
        </div>
        {profileErr && <div className={`${styles.feedback} ${styles.feedbackErr}`}>{profileErr}</div>}
        {profileMsg && <div className={`${styles.feedback} ${styles.feedbackOk}`}>{profileMsg}</div>}
      </div>

      <AppearanceCard />

      <form className={styles.card} onSubmit={savePassword} autoComplete="off">
        <h3 className={styles.cardTitle}>Change password</h3>
        <p className={styles.cardDesc}>Update the password you sign in with.</p>
        <div className={styles.row}>
          <div className={styles.rowLabel}><span className={styles.rowTitle}>Current password</span></div>
          <input className={styles.input} type="password" value={curPw} onChange={(e) => setCurPw(e.target.value)} autoComplete="current-password" />
        </div>
        <div className={styles.row}>
          <div className={styles.rowLabel}><span className={styles.rowTitle}>New password</span><span className={styles.rowSub}>At least 8 characters</span></div>
          <input className={styles.input} type="password" value={newPw} onChange={(e) => setNewPw(e.target.value)} autoComplete="new-password" />
        </div>
        <div className={styles.row}>
          <div className={styles.rowLabel}><span className={styles.rowTitle}>Confirm new password</span></div>
          <input className={styles.input} type="password" value={confirmPw} onChange={(e) => setConfirmPw(e.target.value)} autoComplete="new-password" />
        </div>
        {pwErr && <div className={`${styles.feedback} ${styles.feedbackErr}`}>{pwErr}</div>}
        {pwMsg && <div className={`${styles.feedback} ${styles.feedbackOk}`}>{pwMsg}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 14 }}>
          <button className={styles.btn} type="submit" disabled={savingPw}>
            {savingPw ? 'Saving…' : 'Change Password'}
          </button>
        </div>
      </form>

      <div className={styles.card}>
        <h3 className={styles.cardTitle}>Session</h3>
        <p className={styles.cardDesc}>Sign out of this device</p>
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button className={styles.btnDanger} onClick={onLogout}>Sign Out</button>
        </div>
      </div>

      {!isCoach && (
        <div className={styles.card}>
          <h3 className={styles.cardTitle}>Sign out of all devices</h3>
          <p className={styles.cardDesc}>
            Signs you out everywhere you&rsquo;re signed in, including this device. Useful after losing a phone
            or using a shared computer.
          </p>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <SignOutEverywhereButton />
          </div>
        </div>
      )}

      {!isCoach && !isParent && <DeleteAccountCard profile={profile} onChange={setProfile} />}
      {isParent && <ParentDeleteCard onDeleted={onLogout} />}
    </div>
  );
}

/* Parents delete their own login here (password to confirm). It removes
   only the parent account, its athlete links, messages and notifications --
   never any athlete data -- so it needs no admin step. */
function ParentDeleteCard({ onDeleted }: { onDeleted: () => void }) {
  const [open, setOpen] = useState(false);
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const confirmDelete = async () => {
    setErr('');
    if (!pw) { setErr('Enter your password to confirm.'); return; }
    setBusy(true);
    try {
      await api.deleteMyParentAccount(pw);
      onDeleted();
    } catch (e: any) {
      setErr(e?.message || 'Could not delete your account.');
      setBusy(false);
    }
  };
  return (
    <div className={styles.card}>
      <h3 className={styles.cardTitle}>Delete account</h3>
      <p className={styles.cardDesc}>
        Permanently deletes your parent account, your messages and your links to your athletes.
        Your athletes&rsquo; profiles and data are not affected. This can&rsquo;t be undone.
      </p>
      {!open ? (
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button className={styles.btnDanger} onClick={() => setOpen(true)}>Delete my account</button>
        </div>
      ) : (
        <>
          <div className={styles.row}>
            <div className={styles.rowLabel}><span className={styles.rowTitle}>Password</span><span className={styles.rowSub}>Enter it to confirm</span></div>
            <input className={styles.input} type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" />
          </div>
          {err && <div className={`${styles.feedback} ${styles.feedbackErr}`}>{err}</div>}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
            <button className={styles.btn} onClick={() => { setOpen(false); setPw(''); setErr(''); }} disabled={busy}>Cancel</button>
            <button className={styles.btnDanger} onClick={() => void confirmDelete()} disabled={busy}>
              {busy ? 'Deleting…' : 'Permanently delete'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/* Athletes ask for their account and data to be deleted here; an admin
   confirms on the athlete's profile, which deletes everything. (Coach
   accounts are removed by an admin in Staff.) */
function DeleteAccountCard({ profile, onChange }: {
  profile: api.AccountProfile | null;
  onChange: (p: api.AccountProfile) => void;
}) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const requestedAt = profile?.deletionRequestedAt ? new Date(profile.deletionRequestedAt) : null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!understood) { setErr('Tick the box to confirm you understand.'); return; }
    if (!password) { setErr('Enter your password.'); return; }
    setBusy(true); setErr('');
    try {
      onChange(await api.requestAccountDeletion(password));
      setOpen(false); setPassword(''); setUnderstood(false);
    } catch (e: any) {
      setErr(e?.message || 'Could not send the request.');
    } finally {
      setBusy(false);
    }
  };

  const withdraw = async () => {
    setBusy(true); setErr('');
    try {
      onChange(await api.cancelAccountDeletion());
    } catch (e: any) {
      setErr(e?.message || 'Could not cancel the request.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.card}>
      <h3 className={styles.cardTitle}>Delete account</h3>
      {requestedAt ? (
        <>
          <p className={styles.cardDesc}>
            You asked for your account to be deleted on {requestedAt.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric', ...tzOpt() })}.
            Our staff will confirm it, and then your account and all of your data are permanently deleted.
            Changed your mind? Cancel the request.
          </p>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button className={styles.btn} onClick={withdraw} disabled={busy}>
              {busy ? 'Cancelling…' : 'Cancel request'}
            </button>
          </div>
        </>
      ) : !open ? (
        <>
          <p className={styles.cardDesc}>
            Ask for your account and everything in it (profile, reports, videos, stats and messages) to be
            permanently deleted. Our staff confirm the request first.
          </p>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button className={styles.btnDanger} onClick={() => { setOpen(true); setErr(''); }}>
              Request account deletion
            </button>
          </div>
        </>
      ) : (
        <form onSubmit={submit} autoComplete="off">
          <p className={styles.cardDesc}>
            Once our staff confirm it, your account, profile, photo, reports, measurements, videos, schedule,
            stats and messages are permanently deleted. This can&rsquo;t be undone.
          </p>
          <div className={styles.row}>
            <div className={styles.rowLabel}><span className={styles.rowTitle}>Password</span><span className={styles.rowSub}>To confirm it&rsquo;s you</span></div>
            <input className={styles.input} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
          </div>
          <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', marginTop: 12, cursor: 'pointer' }}>
            <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} style={{ marginTop: 3 }} />
            <span className={styles.cardDesc} style={{ margin: 0 }}>I understand my account and data will be permanently deleted.</span>
          </label>
          {err && <div className={`${styles.feedback} ${styles.feedbackErr}`}>{err}</div>}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 14 }}>
            <button type="button" className={styles.btn} onClick={() => { setOpen(false); setErr(''); setPassword(''); setUnderstood(false); }} disabled={busy}>
              Never mind
            </button>
            <button type="submit" className={styles.btnDanger} disabled={busy}>
              {busy ? 'Sending…' : 'Request deletion'}
            </button>
          </div>
        </form>
      )}
      {requestedAt && err && <div className={`${styles.feedback} ${styles.feedbackErr}`}>{err}</div>}
    </div>
  );
}

/* ─── Staff (coach account creation) ──────────────────────────
   Coach-only. Creates another COACH login via the `register`
   endpoint (role = COACH). The new coach signs in at /login with
   the email + password set here. */
function StaffTab() {
  const { user: me } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [level, setLevel] = useState<'ADMIN' | 'COACH' | 'VIEWER'>('COACH');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [coaches, setCoaches] = useState<api.CoachAccount[]>([]);
  const [loadingCoaches, setLoadingCoaches] = useState(true);

  const LEVEL_LABEL: Record<string, string> = { ADMIN: 'Admin', COACH: 'Coach', VIEWER: 'Viewer' };

  /** Admin changes another coach's access level inline. */
  const changeLevel = async (coachId: string, newLevel: 'ADMIN' | 'COACH' | 'VIEWER') => {
    try {
      await api.setCoachLevel(coachId, newLevel);
      loadCoaches();
    } catch (e: any) {
      setError(e?.message || 'Could not change access level');
    }
  };

  // Per-coach "Set password" inline form state
  const [pwForId, setPwForId] = useState<string | null>(null);
  const [pwValue, setPwValue] = useState('');
  const [pwSaving, setPwSaving] = useState(false);
  const [pwMsg, setPwMsg] = useState('');

  const savePassword = async (coachId: string) => {
    if (pwValue.length < 8) { setPwMsg('At least 8 characters'); return; }
    setPwSaving(true);
    setPwMsg('');
    try {
      await api.setUserPassword(coachId, pwValue);
      setPwMsg('Password updated.');
      setPwValue('');
      setTimeout(() => { setPwForId(null); setPwMsg(''); }, 1500);
    } catch (e: any) {
      setPwMsg(e?.message || 'Could not update password');
    } finally {
      setPwSaving(false);
    }
  };

  // Per-coach inline "Edit name" — admin edits another coach's display name.
  const [nameForId, setNameForId] = useState<string | null>(null);
  const [nameFirst, setNameFirst] = useState('');
  const [nameLast, setNameLast] = useState('');
  const [nameSaving, setNameSaving] = useState(false);
  const [nameMsg, setNameMsg] = useState('');
  /* ── Pause / remove / change email (admin) ── */
  const [pausedOpen, setPausedOpen] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rowMsg, setRowMsg] = useState<{ id: string; text: string; ok: boolean } | null>(null);
  const [emailForId, setEmailForId] = useState<string | null>(null);
  const [emailValue, setEmailValue] = useState('');

  const flash = (id: string, text: string, ok: boolean) => {
    setRowMsg({ id, text, ok });
    window.setTimeout(() => setRowMsg((m) => (m && m.id === id && m.text === text ? null : m)), 2600);
  };

  const setPaused = async (c: api.CoachAccount, paused: boolean) => {
    setBusyId(c.id);
    try {
      await api.setCoachStatus(c.id, paused ? 'LOCKED' : 'ACTIVE');
      await loadCoaches();
      flash(c.id, paused ? 'Paused — they can’t sign in.' : 'Unpaused.', true);
    } catch (e: any) {
      flash(c.id, e?.message || 'Could not update', false);
    } finally {
      setBusyId(null);
    }
  };

  const removeCoach = async (c: api.CoachAccount) => {
    setBusyId(c.id);
    try {
      await api.deleteCoach(c.id);
      setConfirmDeleteId(null);
      await loadCoaches();
    } catch (e: any) {
      flash(c.id, e?.message || 'Could not delete', false);
    } finally {
      setBusyId(null);
    }
  };

  const saveEmail = async (c: api.CoachAccount) => {
    setBusyId(c.id);
    try {
      await api.setUserEmail(c.id, emailValue.trim());
      setEmailForId(null);
      await loadCoaches();
      flash(c.id, 'Email updated.', true);
    } catch (e: any) {
      flash(c.id, e?.message || 'Could not update email', false);
    } finally {
      setBusyId(null);
    }
  };

  /* ── Invite by email ── */
  const [invFirst, setInvFirst] = useState('');
  const [invLast, setInvLast] = useState('');
  const [invEmail, setInvEmail] = useState('');
  const [invLevel, setInvLevel] = useState<'ADMIN' | 'COACH' | 'VIEWER'>('COACH');
  const [inviting, setInviting] = useState(false);
  const [invMsg, setInvMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const sendInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setInvMsg(null);
    const em = invEmail.trim();
    if (!em) { setInvMsg({ text: 'Email is required', ok: false }); return; }
    setInviting(true);
    try {
      const name = [invFirst.trim(), invLast.trim()].filter(Boolean).join(' ') || undefined;
      const res = await api.inviteCoach({ email: em, name, coachLevel: invLevel });
      setInvMsg(res.emailed
        ? { text: `Invite sent to ${res.email}. They'll set their own password from the email.`, ok: true }
        : { text: `Account created for ${res.email}, but the email could not be sent. Use "Set password" on their row instead.`, ok: false });
      setInvFirst(''); setInvLast(''); setInvEmail(''); setInvLevel('COACH');
      loadCoaches();
    } catch (err: any) {
      setInvMsg({ text: err?.message || 'Could not send the invite', ok: false });
    } finally {
      setInviting(false);
    }
  };

  const saveName = async (coachId: string) => {
    setNameSaving(true);
    setNameMsg('');
    try {
      await api.setUserName(coachId, [nameFirst.trim(), nameLast.trim()].filter(Boolean).join(' '));
      setNameMsg('Name updated.');
      loadCoaches();
      setTimeout(() => { setNameForId(null); setNameMsg(''); }, 1200);
    } catch (e: any) {
      setNameMsg(e?.message || 'Could not update name');
    } finally {
      setNameSaving(false);
    }
  };

  const loadCoaches = async () => {
    try {
      setCoaches(await api.getCoaches());
    } catch {
      /* non-critical — the create form still works without the list */
    } finally {
      setLoadingCoaches(false);
    }
  };
  useEffect(() => { loadCoaches(); }, []);

  /* Invited coaches who haven't set up their account yet sit in Pending
     Invites at the bottom of the card, not the main list. */
  const activeCoaches = coaches.filter((c) => c.status !== 'LOCKED' && !c.invitedAt);
  const pausedCoaches = coaches.filter((c) => c.status === 'LOCKED');
  const pendingCoachRows: PendingInviteRow[] = coaches
    .filter((c) => c.status !== 'LOCKED' && c.invitedAt)
    .sort((a, b) => new Date(b.invitedAt!).getTime() - new Date(a.invitedAt!).getTime())
    .map((c) => ({
      key: c.id,
      name: c.name,
      email: c.email,
      sentAt: c.invitedAt!,
      resend: () => api.resendAccountInvite(c.id),
      /* Withdrawing a coach invite removes the unused account. */
      remove: () => api.deleteCoach(c.id),
    }));

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    const em = email.trim();
    if (!em) { setError('Email is required'); return; }
    if (!password.trim()) { setError('Create Password to Continue'); return; }
    if (password.length < 8) { setError('Password must be at least 8 characters'); return; }
    if (password !== confirm) { setError('Passwords do not match'); return; }
    setSubmitting(true);
    try {
      const coachName = [firstName.trim(), lastName.trim()].filter(Boolean).join(' ') || undefined;
      await api.register(em, password, 'COACH', level, coachName);
      setSuccess(`${LEVEL_LABEL[level]} account created for ${em}. They can sign in now with this email + password.`);
      setFirstName('');
      setLastName('');
      setEmail('');
      setPassword('');
      setConfirm('');
      setLevel('COACH');
      loadCoaches();
    } catch (err: any) {
      setError(err?.message || 'Failed to create coach account');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className={styles.section}>
      {/* Invite by email: the coach sets their own password from the link. */}
      <form className={styles.card} onSubmit={sendInvite} autoComplete="off">
        <h3 className={styles.cardTitle}>Invite coach by email</h3>
        <p className={styles.cardDesc}>We create their account and email them a link to set their own password (good for 7 days).</p>
        <div className={styles.row}>
          <div className={styles.rowLabel}><span className={styles.rowTitle}>First name</span></div>
          <input className={styles.input} type="text" value={invFirst} onChange={(e) => setInvFirst(e.target.value)} placeholder="First name" autoComplete="off" />
        </div>
        <div className={styles.row}>
          <div className={styles.rowLabel}><span className={styles.rowTitle}>Last name</span></div>
          <input className={styles.input} type="text" value={invLast} onChange={(e) => setInvLast(e.target.value)} placeholder="Last name" autoComplete="off" />
        </div>
        <div className={styles.row}>
          <div className={styles.rowLabel}><span className={styles.rowTitle}>Email</span><span className={styles.rowSub}>Where the invite goes, and their login</span></div>
          <input className={styles.input} type="email" value={invEmail} onChange={(e) => setInvEmail(e.target.value)} placeholder="coach@example.com" autoComplete="off" />
        </div>
        <div className={styles.row}>
          <div className={styles.rowLabel}><span className={styles.rowTitle}>Access level</span></div>
          <select className={styles.input} value={invLevel} onChange={(e) => setInvLevel(e.target.value as 'ADMIN' | 'COACH' | 'VIEWER')}>
            <option value="ADMIN">Admin</option>
            <option value="COACH">Coach</option>
            <option value="VIEWER">Viewer</option>
          </select>
        </div>
        {invMsg && (
          <div className={`${styles.feedback} ${invMsg.ok ? styles.feedbackOk : ''}`} style={invMsg.ok ? undefined : { color: '#E11D48' }}>{invMsg.text}</div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 14 }}>
          <button className={styles.btn} type="submit" disabled={inviting}>{inviting ? 'Sending…' : 'Send Invite'}</button>
        </div>
      </form>

      <form className={styles.card} onSubmit={handleCreate} autoComplete="off">
        <h3 className={styles.cardTitle}>Create coach account</h3>
        <p className={styles.cardDesc}>Add another coach to the facility. They sign in at the login page with the email + password you set here.</p>

        <div className={styles.row}>
          <div className={styles.rowLabel}>
            <span className={styles.rowTitle}>First name</span>
            <span className={styles.rowSub}>Optional — shown in place of their email</span>
          </div>
          <input className={styles.input} type="text" value={firstName} onChange={(e) => setFirstName(e.target.value)} placeholder="Connor" autoComplete="off" />
        </div>

        <div className={styles.row}>
          <div className={styles.rowLabel}>
            <span className={styles.rowTitle}>Last name</span>
          </div>
          <input className={styles.input} type="text" value={lastName} onChange={(e) => setLastName(e.target.value)} placeholder="Olson" autoComplete="off" />
        </div>

        <div className={styles.row}>
          <div className={styles.rowLabel}>
            <span className={styles.rowTitle}>Email</span>
            <span className={styles.rowSub}>Login email for the new coach</span>
          </div>
          <input
            className={styles.input}
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="coach@example.com"
            autoComplete="off"
          />
        </div>

        <div className={styles.row}>
          <div className={styles.rowLabel}>
            <span className={styles.rowTitle}>Password</span>
            <span className={styles.rowSub}>At least 8 characters</span>
          </div>
          <input
            className={styles.input}
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password"
            autoComplete="new-password"
          />
        </div>

        <div className={styles.row}>
          <div className={styles.rowLabel}>
            <span className={styles.rowTitle}>Confirm password</span>
            <span className={styles.rowSub}>Re-enter the password</span>
          </div>
          <input
            className={styles.input}
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder="Confirm password"
            autoComplete="new-password"
          />
        </div>

        <div className={styles.row}>
          <div className={styles.rowLabel}>
            <span className={styles.rowTitle}>Access level</span>
            <span className={styles.rowSub}>Admin manages coach accounts &amp; approvals · Coach edits players, data &amp; schedules · Viewer is read-only</span>
          </div>
          <select
            className={styles.input}
            value={level}
            onChange={(e) => setLevel(e.target.value as 'ADMIN' | 'COACH' | 'VIEWER')}
          >
            <option value="ADMIN">Admin</option>
            <option value="COACH">Coach</option>
            <option value="VIEWER">Viewer</option>
          </select>
        </div>

        {error && <div className={styles.feedback} style={{ color: '#E11D48' }}>{error}</div>}
        {success && <div className={`${styles.feedback} ${styles.feedbackOk}`}>{success}</div>}

        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 14 }}>
          <button className={styles.btn} type="submit" disabled={submitting}>
            {submitting ? 'Creating…' : 'Create Coach Account'}
          </button>
        </div>
      </form>

      <div className={styles.card} style={{ order: -1 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
          <div>
            <h3 className={styles.cardTitle}>Coaches</h3>
            <p className={styles.cardDesc}>Everyone with a coach login.</p>
          </div>
          {/* Paused coaches live behind this lock until unpaused. */}
          <button
            type="button"
            className={styles.btnSecondary}
            onClick={() => setPausedOpen((o) => !o)}
            aria-expanded={pausedOpen}
            title="Paused coach accounts"
          >
            🔒 Paused ({pausedCoaches.length})
          </button>
        </div>
        {pausedOpen && (
          <div className={styles.pausedPanel}>
            {pausedCoaches.length === 0 ? (
              <div className={styles.rowSub}>No paused coaches.</div>
            ) : pausedCoaches.map((c) => (
              <div key={c.id} className={styles.row}>
                <div className={styles.rowLabel}>
                  <span className={styles.rowTitle}>{c.name || c.email.split('@')[0]}</span>
                  <span className={styles.rowSub}>{c.email} · Paused — can’t sign in</span>
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  {rowMsg?.id === c.id && (
                    <span className={styles.rowSub} style={{ color: rowMsg.ok ? '#34D399' : '#E11D48' }}>{rowMsg.text}</span>
                  )}
                  <button type="button" className={styles.btn} disabled={busyId === c.id} onClick={() => void setPaused(c, false)}>
                    {busyId === c.id ? '…' : 'Unpause'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        {loadingCoaches ? (
          <div className={styles.rowSub}>Loading…</div>
        ) : activeCoaches.length === 0 ? (
          <div className={styles.rowSub}>No coach accounts yet.</div>
        ) : (
          activeCoaches.map((c) => {
            /* Never on your own row: your own password and email change in
               Account, which asks for your current password. The primary
               admin's are theirs alone. (Both enforced server-side too.) */
            const canSetPw = c.id !== me?.id && !c.isPrimaryAdmin;
            /* Pause / delete: never yourself, never the primary admin
               (both enforced server-side too). */
            const manageable = c.id !== me?.id && !c.isPrimaryAdmin;
            const canSetEmail = c.id !== me?.id && !c.isPrimaryAdmin;
            return (
              <div key={c.id}>
                <div className={`${styles.row} ${styles.staffRow}`}>
                  <AthleteAvatar
                    photo={c.photo}
                    firstName={(c.name || c.email).split(/\s+/)[0]}
                    lastName={(c.name || '').split(/\s+/)[1]}
                    className={styles.staffAvatar}
                  />
                  <div className={styles.rowLabel}>
                    <span className={styles.rowTitle}>
                      {c.name || c.email.split('@')[0]}
                      {c.isPrimaryAdmin && (
                        <span style={{
                          marginLeft: 8, fontSize: rem(9), fontWeight: 700,
                          letterSpacing: '0.08em', textTransform: 'uppercase',
                          color: 'var(--admin-tag, #3d8bfd)', border: '1px solid var(--admin-tag-border, rgba(61,139,253,0.4))',
                          borderRadius: 999, padding: '2px 8px', verticalAlign: 'middle',
                        }}>
                          Primary Admin
                        </span>
                      )}
                    </span>
                    <span className={styles.rowSub}>
                      {c.email}{c.position ? ` · ${c.position}` : ''} · Added {new Date(c.createdAt).toLocaleDateString(undefined, tzOpt())}
                      {' · '}
                      {c.lastLoginAt
                        ? `Last sign-in ${new Date(c.lastLoginAt).toLocaleString(undefined, { ...tzOpt(), month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })}`
                        : 'Never signed in'}
                    </span>
                  </div>
                  <div className={styles.staffActions}>
                    {/* Access level — admin can change any coach except the
                        primary admin (who can only be changed by themselves). */}
                    <select
                      className={styles.input}
                      style={{ maxWidth: 120, padding: '6px 8px' }}
                      value={c.coachLevel || 'ADMIN'}
                      disabled={c.isPrimaryAdmin && c.id !== me?.id}
                      onChange={(e) => changeLevel(c.id, e.target.value as 'ADMIN' | 'COACH' | 'VIEWER')}
                      title="Access level"
                    >
                      <option value="ADMIN">Admin</option>
                      <option value="COACH">Coach</option>
                      <option value="VIEWER">Viewer</option>
                    </select>
                    {canSetPw && (
                      <button
                        type="button"
                        className={styles.btnSecondary}
                        onClick={() => {
                          setPwForId(pwForId === c.id ? null : c.id);
                          setPwValue('');
                          setPwMsg('');
                        }}
                      >
                        {pwForId === c.id ? 'Cancel' : 'Set password'}
                      </button>
                    )}
                    <button
                      type="button"
                      className={styles.btnSecondary}
                      onClick={() => {
                        setNameForId(nameForId === c.id ? null : c.id);
                        const parts = (c.name || '').trim().split(/\s+/);
                        setNameFirst(parts[0] || '');
                        setNameLast(parts.slice(1).join(' '));
                        setNameMsg('');
                      }}
                    >
                      {nameForId === c.id ? 'Cancel' : 'Edit name'}
                    </button>
                    {canSetEmail && (
                      <button
                        type="button"
                        className={styles.btnSecondary}
                        onClick={() => {
                          setEmailForId(emailForId === c.id ? null : c.id);
                          setEmailValue(c.email);
                        }}
                      >
                        {emailForId === c.id ? 'Cancel' : 'Edit email'}
                      </button>
                    )}
                    {manageable && (
                      <>
                        <button
                          type="button"
                          className={styles.iconBtn}
                          onClick={() => void setPaused(c, true)}
                          disabled={busyId === c.id}
                          title={`Pause ${c.name || c.email} — they can't sign in until unpaused`}
                          aria-label={`Pause ${c.name || c.email}`}
                        >🔒</button>
                        <button
                          type="button"
                          className={`${styles.iconBtn} ${styles.iconBtnDanger}`}
                          onClick={() => setConfirmDeleteId(confirmDeleteId === c.id ? null : c.id)}
                          disabled={busyId === c.id}
                          title={`Delete ${c.name || c.email} permanently`}
                          aria-label={`Delete ${c.name || c.email}`}
                        >×</button>
                      </>
                    )}
                  </div>
                </div>
                {rowMsg?.id === c.id && (
                  <div className={styles.rowSub} style={{ padding: '0 0 10px', color: rowMsg.ok ? '#34D399' : '#E11D48' }}>{rowMsg.text}</div>
                )}
                {confirmDeleteId === c.id && (
                  <div className={styles.deleteConfirm}>
                    <span>
                      Delete <strong>{c.name || c.email}</strong> permanently? Their account, posts, messages and
                      notifications are erased. Athletes&rsquo; reports and at-bats they recorded stay with the athletes.
                    </span>
                    <span style={{ display: 'inline-flex', gap: 8 }}>
                      <button type="button" className={styles.btnDanger} disabled={busyId === c.id} onClick={() => void removeCoach(c)}>
                        {busyId === c.id ? 'Deleting…' : 'Yes, delete'}
                      </button>
                      <button type="button" className={styles.btnSecondary} onClick={() => setConfirmDeleteId(null)}>No</button>
                    </span>
                  </div>
                )}
                {emailForId === c.id && (
                  <div style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '4px 0 12px', flexWrap: 'wrap' }}>
                    <input
                      className={styles.input}
                      type="email"
                      value={emailValue}
                      onChange={(e) => setEmailValue(e.target.value)}
                      placeholder="coach@example.com"
                      autoComplete="off"
                      style={{ maxWidth: 280 }}
                    />
                    <button type="button" className={styles.btn} disabled={busyId === c.id} onClick={() => void saveEmail(c)}>
                      {busyId === c.id ? 'Saving…' : 'Save'}
                    </button>
                  </div>
                )}
                {pwForId === c.id && (
                  <div style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '4px 0 12px', flexWrap: 'wrap' }}>
                    <input
                      className={styles.input}
                      type="password"
                      value={pwValue}
                      onChange={(e) => setPwValue(e.target.value)}
                      placeholder="New password (min 6 chars)"
                      autoComplete="new-password"
                      style={{ maxWidth: 260 }}
                    />
                    <button
                      type="button"
                      className={styles.btn}
                      disabled={pwSaving}
                      onClick={() => void savePassword(c.id)}
                    >
                      {pwSaving ? 'Saving…' : 'Save'}
                    </button>
                    {pwMsg && (
                      <span className={styles.rowSub} style={pwMsg === 'Password updated.' ? { color: '#34D399' } : { color: '#E11D48' }}>
                        {pwMsg}
                      </span>
                    )}
                  </div>
                )}
                {nameForId === c.id && (
                  <div style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '4px 0 12px', flexWrap: 'wrap' }}>
                    <input className={styles.input} type="text" value={nameFirst} onChange={(e) => setNameFirst(e.target.value)} placeholder="First name" autoComplete="off" style={{ maxWidth: 160 }} />
                    <input className={styles.input} type="text" value={nameLast} onChange={(e) => setNameLast(e.target.value)} placeholder="Last name" autoComplete="off" style={{ maxWidth: 160 }} />
                    <button type="button" className={styles.btn} disabled={nameSaving} onClick={() => void saveName(c.id)}>
                      {nameSaving ? 'Saving…' : 'Save'}
                    </button>
                    {nameMsg && (
                      <span className={styles.rowSub} style={nameMsg === 'Name updated.' ? { color: '#34D399' } : { color: '#E11D48' }}>
                        {nameMsg}
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
        <PendingInvites rows={pendingCoachRows} onChanged={() => void loadCoaches()} tone="plain" inCard />
      </div>
    </div>
  );
}

/* ─── Notifications ──────────────────────────────────────── */

/* Delivery channels (the three "bubbles") + the role-specific subjects.
   Subject keys MUST match the backend notification `type` so the App-channel
   toggle actually gates in-app notifications. Email/Phone are saved but not
   delivered yet (no provider until go-live). */
const NOTIF_CHANNELS: { key: keyof api.NotifChannelPrefs; label: string; sub: string }[] = [
  { key: 'app', label: 'App', sub: 'In-app bell notifications' },
  { key: 'email', label: 'Email', sub: 'Your login email' },
];
const NOTIF_CHANNEL_DEFAULTS: api.NotifChannelPrefs = { app: true, email: true, phone: false };
type NotifSubject = { key: string; label: string; adminOnly?: boolean; sub?: string };
const NOTIF_SUBJECTS_PLAYER: NotifSubject[] = [
  { key: 'ANNOUNCEMENT', label: 'Dashboard Announcements' },
  { key: 'SCHEDULE', label: 'Training Schedule Updates' },
  { key: 'REPORT', label: 'New Reports' },
  { key: 'VIDEO', label: 'New Videos' },
  { key: 'COACH_REVIEW', label: 'Coach Reviews' },
];
/* adminOnly: only admins receive these (they're the ones who can act). */
const NOTIF_SUBJECTS_COACH: NotifSubject[] = [
  { key: 'ANNOUNCEMENT', label: 'Dashboard Posts' },
  { key: 'ACCOUNT_REQUEST', label: 'Account Creation Requests', adminOnly: true },
  { key: 'PARENT_LINK_REQUEST', label: 'Parent Link Requests', adminOnly: true },
  { key: 'INVITE_ACCEPTED', label: 'Invites Accepted' },
  { key: 'ACCOUNT_DELETION', label: 'Account Deletion Requests', adminOnly: true },
  { key: 'VIDEO', label: 'Athlete Video Uploads' },
  { key: 'INQUIRY', label: 'New Inquiries' },
  { key: 'MESSAGE', label: 'New Messages' },
  { key: 'PROFILE_UPDATE', label: 'Athlete Profile & Stats Updates' },
  { key: 'CHECK_IN_ALERT', label: 'Check-In Alerts', sub: 'Low ratings (1–2 of 5) right away · missed check-ins at 8 PM' },
  { key: 'JOURNAL_ENTRY', label: 'Athlete Journal Entries' },
  { key: 'DATA_IMPORT', label: 'VALD, MOVE & TrackMan Imports', sub: 'Automatic VALD pulls · unmatched MOVE sessions or emailed reports' },
];
/* Subjects that are also emailed (must match the API's EMAIL_SUBJECTS for
   coaches). Others are in-app only. */
const EMAIL_SUBJECTS = new Set([
  'ACCOUNT_REQUEST', 'PARENT_LINK_REQUEST', 'ACCOUNT_DELETION', 'INQUIRY', 'MESSAGE', 'VIDEO', 'PROFILE_UPDATE',
  'DATA_IMPORT', 'CHECK_IN_ALERT', 'JOURNAL_ENTRY',
]);
/* Alerts that can come often: their email starts off until turned on
   (matches the API's EMAIL_DEFAULT_OFF). */
const EMAIL_DEFAULT_OFF = new Set(['MESSAGE', 'VIDEO', 'PROFILE_UPDATE', 'CHECK_IN_ALERT', 'JOURNAL_ENTRY']);
const channelDefault = (subject: string, channel: keyof api.NotifChannelPrefs) =>
  channel === 'email' ? !EMAIL_DEFAULT_OFF.has(subject) : NOTIF_CHANNEL_DEFAULTS[channel];

function NotificationsTab({ isCoach }: { isCoach: boolean }) {
  const { isAdmin } = useAuth();
  const subjects = (isCoach ? NOTIF_SUBJECTS_COACH : NOTIF_SUBJECTS_PLAYER)
    .filter((s) => !s.adminOnly || isAdmin);
  const [prefs, setPrefs] = useState<api.NotificationPrefs>({});
  const [loading, setLoading] = useState(true);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api.getNotificationPrefs()
      .then((p) => setPrefs(p || {}))
      .catch(() => setPrefs({}))
      .finally(() => setLoading(false));
  }, []);

  const isOn = (subject: string, channel: keyof api.NotifChannelPrefs) =>
    prefs[subject]?.[channel] ?? channelDefault(subject, channel);

  const toggle = async (subject: string, channel: keyof api.NotifChannelPrefs) => {
    const saved: Partial<api.NotifChannelPrefs> = prefs[subject] || {};
    const current: api.NotifChannelPrefs = {
      app: saved.app ?? channelDefault(subject, 'app'),
      email: saved.email ?? channelDefault(subject, 'email'),
      phone: saved.phone ?? channelDefault(subject, 'phone'),
    };
    const next: api.NotificationPrefs = {
      ...prefs,
      [subject]: { ...current, [channel]: !current[channel] },
    };
    setPrefs(next);
    setSaved(false);
    try {
      await api.setNotificationPrefs(next);
      setSaved(true);
      window.setTimeout(() => setSaved(false), 1500);
    } catch {
      /* keep optimistic state; a reload reconciles with the server */
    }
  };

  if (loading) {
    return (
      <div className={styles.section}>
        <div className={styles.card}><div className={styles.empty}>Loading preferences…</div></div>
      </div>
    );
  }

  return (
    <div className={styles.section}>
      <div className={styles.card}>
        <h3 className={styles.cardTitle}>Notification delivery</h3>
        <p className={styles.cardDesc}>
          Turn each delivery type on or off per subject.
          {saved && <span style={{ marginLeft: 8, color: '#34D399', fontWeight: 600 }}>Saved</span>}
        </p>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))',
          gap: 16,
        }}
      >
        {NOTIF_CHANNELS.map((ch) => (
          <div key={ch.key} className={styles.card}>
            <h3 className={styles.cardTitle}>{ch.label}</h3>
            <p className={styles.cardDesc}>{ch.sub}</p>
            {subjects.map((s) => {
              /* Account requests are mandatory in-app so a coach can never
                 miss a pending player \u2014 lock that one toggle on. */
              const locked = ch.key === 'app' && (s.key === 'ACCOUNT_REQUEST' || s.key === 'PARENT_LINK_REQUEST');
              /* Subjects that aren't emailed show "In-app only" instead of a switch. */
              const emailNotWired = ch.key === 'email' && !EMAIL_SUBJECTS.has(s.key);
              const on = locked || isOn(s.key, ch.key);
              return (
                <div key={s.key} className={styles.row}>
                  <div className={styles.rowLabel}>
                    <span className={styles.rowTitle}>{s.label}</span>
                    {locked && <span className={styles.rowSub}>Always on · required</span>}
                    {!locked && ch.key === 'app' && s.sub && <span className={styles.rowSub}>{s.sub}</span>}
                  </div>
                  {emailNotWired ? (
                    <span
                      className={styles.rowSub}
                      title="This one only shows in the app's bell"
                      style={{ opacity: 0.7 }}
                    >
                      In-app only
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={locked}
                      aria-label={`${ch.label} \u2014 ${s.label}${locked ? ' (required)' : ''}`}
                      title={locked ? 'Account requests are always on so you never miss one' : undefined}
                      className={`${styles.toggle} ${on ? styles.toggleOn : ''}`}
                      style={locked ? { opacity: 0.65, cursor: 'not-allowed' } : undefined}
                      onClick={() => { if (!locked) toggle(s.key, ch.key); }}
                    />
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ─── Teams & Colleges (COACH) ───────────────────────────── */

function TeamsAndCollegesTab() {
  return (
    <div className={styles.section}>
      <EntityCrudCard
        kind="clubTeam"
        title="Club Teams"
        description="Teams coaches can pick from when filling out a player's report. Logo and website are optional."
        addLabel="Add Club Team"
      />
      <EntityCrudCard
        kind="college"
        title="Colleges"
        description="The College and Committed To drop-downs on athlete profiles, Add Athlete and sign-up, grouped by division and conference. Renaming one here renames it on every athlete who lists it."
        addLabel="Add College"
      />
      <EntityCrudCard
        kind="highSchool"
        title="High Schools"
        description="The High School drop-down on athlete profiles, Add Athlete, sign-up and the inquiry form, grouped by conference. Renaming one here renames it on every athlete who lists it."
        addLabel="Add High School"
      />
    </div>
  );
}

type EntityKind = 'clubTeam' | 'college' | 'highSchool';
type EntityRecord = ClubTeam | College | HighSchool;

/* The three lists share one card; this picks the right endpoints. All three
   are stored on athletes by NAME, so rename/delete carry to them. */
const ENTITY_API: Record<EntityKind, {
  list: () => Promise<EntityRecord[]>;
  create: (d: ClubTeamInput | CollegeInput | HighSchoolInput) => Promise<unknown>;
  update: (id: string, d: ClubTeamInput | CollegeInput | HighSchoolInput) => Promise<{ athletesUpdated?: number }>;
  remove: (id: string) => Promise<{ athletesCleared: number }>;
  usage: (id: string) => Promise<{ athletes: number }>;
  what: string;
  placeholder: string;
}> = {
  clubTeam: {
    list: api.getClubTeams, create: api.createClubTeam, update: api.updateClubTeam, remove: api.deleteClubTeam,
    usage: api.getClubTeamUsage, what: 'club team', placeholder: 'Canes National',
  },
  college: {
    list: api.getColleges, create: api.createCollege, update: api.updateCollege, remove: api.deleteCollege,
    usage: api.getCollegeUsage, what: 'commitment', placeholder: 'University of Florida',
  },
  highSchool: {
    list: api.getHighSchools, create: api.createHighSchool, update: api.updateHighSchool, remove: api.deleteHighSchool,
    usage: api.getHighSchoolUsage, what: 'high school', placeholder: 'Lincoln High School',
  },
};

function EntityCrudCard({
  kind,
  title,
  description,
  addLabel,
}: {
  kind: EntityKind;
  title: string;
  description: string;
  addLabel: string;
}) {
  const [records, setRecords] = useState<EntityRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>('');
  const [feedback, setFeedback] = useState<string>('');

  // Inline form state for add/edit
  const [editingId, setEditingId] = useState<string | null>(null); // null = no form open; 'new' = adding
  const [formName, setFormName] = useState('');
  const [formLogo, setFormLogo] = useState('');
  /* Logo file uploader state — when set, the file's contents win over
     `formLogo` (the URL field) on save. We read the file with
     FileReader → base64 data URL and persist that into the same
     `logoUrl` column on the College / ClubTeam record. */
  const [formLogoFile, setFormLogoFile] = useState<File | null>(null);
  const [formLogoDataUrl, setFormLogoDataUrl] = useState<string | null>(null);
  const logoFileInputRef = useRef<HTMLInputElement>(null);
  const [formWebsite, setFormWebsite] = useState('');
  /* Division applies to Colleges only -- Club Teams have no such
     concept, so the picker below is gated on `kind`. Kept as a plain
     string so an unrecognised legacy value survives an edit round-trip
     instead of being silently reset. */
  const [formDivision, setFormDivision] = useState('');
  /* High Schools only: conference (+ a second one a few schools have) and city. */
  const [formConference, setFormConference] = useState('');
  const [formConference2, setFormConference2] = useState('');
  const [formCity, setFormCity] = useState('');
  /* Colleges only: two-letter state (conference + city share the fields above). */
  const [formState, setFormState] = useState('');
  /* High Schools / Colleges list: search + which conference groups are open. */
  const [hsQuery, setHsQuery] = useState('');
  const [openConfs, setOpenConfs] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);

  async function load() {
    setLoading(true);
    setError('');
    try {
      const list = await ENTITY_API[kind].list();
      setRecords(list);
    } catch (e: any) {
      setError(e?.message || `Failed to load ${title.toLowerCase()}`);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);

  function openAdd() {
    setEditingId('new');
    setFormName('');
    setFormLogo('');
    setFormLogoFile(null);
    setFormLogoDataUrl(null);
    setFormWebsite('');
    setFormDivision('');
    setFormConference('');
    setFormConference2('');
    setFormCity('');
    setFormState('');
  }

  function openEdit(r: EntityRecord) {
    setEditingId(r.id);
    setFormName(r.name);
    setFormLogo(r.logoUrl || '');
    setFormLogoFile(null);
    setFormLogoDataUrl(null);
    setFormWebsite(r.websiteUrl || '');
    setFormDivision((r as College).division || '');
    setFormConference((r as HighSchool).conference || '');
    setFormConference2((r as HighSchool).conference2 || '');
    setFormCity((r as HighSchool).city || '');
    setFormState((r as College).state || '');
  }

  function cancel() {
    setEditingId(null);
    setFormName('');
    setFormLogo('');
    setFormLogoFile(null);
    setFormLogoDataUrl(null);
    setFormWebsite('');
    setFormDivision('');
    setFormConference('');
    setFormConference2('');
    setFormCity('');
    setFormState('');
  }

  /* Read the picked logo file into a base64 data URL. Stored in
     `formLogoDataUrl`; on save this value wins over the typed-in
     Logo URL so the file upload takes precedence when both are
     populated. */
  function handleLogoFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-selecting the same file later
    if (!file) return;
    setFormLogoFile(file);
    const reader = new FileReader();
    reader.onload = () => setFormLogoDataUrl(typeof reader.result === 'string' ? reader.result : null);
    reader.onerror = () => {
      setError('Failed to read file');
      setFormLogoFile(null);
      setFormLogoDataUrl(null);
    };
    reader.readAsDataURL(file);
  }

  function clearLogoFile() {
    setFormLogoFile(null);
    setFormLogoDataUrl(null);
  }

  async function save() {
    const trimmed = formName.trim();
    if (!trimmed) {
      setError('Name is required');
      return;
    }
    setSaving(true);
    setError('');
    try {
      /* Precedence for the logo column: an uploaded file (read as a
         base64 data URL) overrides any URL typed into the URL field.
         If neither is present, the column is cleared to null. */
      const resolvedLogo =
        formLogoDataUrl
          ? formLogoDataUrl
          : (formLogo.trim() || null);
      const payload: ClubTeamInput | CollegeInput | HighSchoolInput = {
        name: trimmed,
        logoUrl: resolvedLogo,
        websiteUrl: formWebsite.trim() || null,
        /* Colleges only. The ClubTeam DTO has no `division`, so it is
           spread in conditionally rather than always sent as null. */
        ...(kind === 'college' ? {
          division: formDivision || null,
          conference: formConference.trim() || null,
          city: formCity.trim() || null,
          state: formState.trim() || null,
        } : {}),
        ...(kind === 'highSchool' ? {
          conference: formConference || null,
          conference2: (formConference2 && formConference2 !== formConference) ? formConference2 : null,
          city: formCity.trim() || null,
        } : {}),
      };
      if (editingId === 'new') {
        await ENTITY_API[kind].create(payload);
        setFeedback(`${title.replace(/s$/, '')} added.`);
      } else if (editingId) {
        const res = await ENTITY_API[kind].update(editingId, payload);
        const n = res.athletesUpdated ?? 0;
        setFeedback(n > 0 ? `Saved. Updated ${n} athlete${n === 1 ? '' : 's'} to the new name.` : 'Saved.');
      }
      cancel();
      await load();
      setTimeout(() => setFeedback(''), 2500);
    } catch (e: any) {
      setError(e?.message || 'Save failed');
    } finally {
      setSaving(false);
    }
  }

  const [importing, setImporting] = useState(false);
  async function addFromAthletes() {
    setImporting(true);
    setError('');
    try {
      const { added } = await api.addHighSchoolsFromAthletes();
      await load();
      setFeedback(added ? `Added ${added} school${added === 1 ? '' : 's'} from athlete profiles.` : 'Every school on athlete profiles is already on the list.');
      setTimeout(() => setFeedback(''), 3500);
    } catch (e: any) {
      setError(e?.message || 'Could not add schools');
    } finally {
      setImporting(false);
    }
  }

  /* High Schools: the Minnesota list by conference (GoBound, double-checked
     against each school page, the Wikipedia MSHSL list and every MSHSL
     school page), then an offer to switch athletes whose school is spelled
     differently. */
  async function importMinnesota() {
    if (!confirm('Add the Minnesota high schools (about 520), grouped by conference, with their logos?\n\n'
      + 'About 80 smaller schools whose conference isn\'t certain are added without one (the drop-down lists them under "Other schools").\n\n'
      + 'Schools already on your list keep their names; only an empty conference, city or logo is filled in. Nothing on athlete profiles changes.')) return;
    setImporting(true);
    setError('');
    try {
      const r = await api.importMinnesotaHighSchools();
      await load();
      const kept = r.matched.length ? ` ${r.matched.length} you already had (spelled your way) ${r.matched.length === 1 ? 'was' : 'were'} kept.` : '';
      setFeedback(`Added ${r.added} school${r.added === 1 ? '' : 's'}; filled in ${r.updated}.${kept}`);
      setTimeout(() => setFeedback(''), 6000);
      const m = await api.getHighSchoolAthleteMatches().catch(() => null);
      if (m && m.changes.length) void matchAthletes(m.changes);
    } catch (e: any) {
      setError(e?.message || 'Could not add the Minnesota schools');
    } finally {
      setImporting(false);
    }
  }

  /* Colleges: every NCAA D1/D2/D3 school by conference, replacing the
     hand-made list -- a school already on it is matched and renamed to the
     national spelling (its athletes follow), JUCO / NAIA entries are kept.
     The confirm lists every rename first. */
  async function importNcaa() {
    setImporting(true);
    setError('');
    try {
      const p = await api.previewNcaaColleges();
      const parts = [
        `Add the NCAA colleges: ${p.total} Division I, II and III schools, grouped by conference, with logos?`,
        `• ${p.add} new school${p.add === 1 ? '' : 's'} added`,
        `• ${p.update} already on your list get their division, conference and city (logos and websites you set are kept)`,
      ];
      if (p.renamed.length) {
        const lines = p.renamed.slice(0, 12).map((r) => `   "${r.from}" → "${r.to}"${r.athletes ? ` (${r.athletes} athlete${r.athletes === 1 ? '' : 's'})` : ''}`);
        if (p.renamed.length > 12) lines.push(`   and ${p.renamed.length - 12} more`);
        parts.push(`• ${p.renamed.length} renamed to the NCAA's spelling (athletes follow):\n${lines.join('\n')}`);
      }
      if (p.kept) parts.push(`• ${p.kept} not in the NCAA (JUCO, NAIA...) stay exactly as they are`);
      if (p.unsure.length) {
        parts.push(`• ${p.unsure.length} left alone -- check them by hand:\n${p.unsure.slice(0, 8).map((u) => `   "${u.name}": ${u.why}`).join('\n')}`);
      }
      parts.push('Nothing is deleted.');
      if (!confirm(parts.join('\n\n'))) return;
      const r = await api.importNcaaColleges();
      await load();
      const ren = r.renamed.length ? ` Renamed ${r.renamed.length}.` : '';
      setFeedback(`Added ${r.added} college${r.added === 1 ? '' : 's'}; updated ${r.updated}.${ren}`);
      setTimeout(() => setFeedback(''), 6000);
    } catch (e: any) {
      setError(e?.message || 'Could not add the NCAA colleges');
    } finally {
      setImporting(false);
    }
  }

  async function matchAthletes(known?: { from: string; to: string; athletes: number }[]) {
    setError('');
    try {
      const changes = known ?? (await api.getHighSchoolAthleteMatches()).changes;
      if (!changes.length) {
        setFeedback("Every athlete's school already matches the list (or isn't on it).");
        setTimeout(() => setFeedback(''), 4000);
        return;
      }
      const total = changes.reduce((n, c) => n + c.athletes, 0);
      const lines = changes.slice(0, 15).map((c) => `• "${c.from}" → "${c.to}" (${c.athletes})`).join('\n');
      const more = changes.length > 15 ? `\n• and ${changes.length - 15} more` : '';
      if (!confirm(`${total} athlete${total === 1 ? ' has' : 's have'} a high school spelled differently from the list:\n\n${lines}${more}\n\nSwitch them to the list's spelling?`)) return;
      const r = await api.applyHighSchoolAthleteMatches();
      setFeedback(`Updated ${r.athletesUpdated} athlete${r.athletesUpdated === 1 ? '' : 's'} to the list's spelling.`);
      setTimeout(() => setFeedback(''), 5000);
    } catch (e: any) {
      setError(e?.message || 'Could not match athletes');
    }
  }

  async function remove(id: string, name: string) {
    /* Athletes store the name, so deleting clears it from them: say how
       many first. */
    let used = 0;
    try {
      used = (await ENTITY_API[kind].usage(id)).athletes;
    } catch { /* count unavailable -- still ask */ }
    const what = ENTITY_API[kind].what;
    const warn = used > 0
      ? `\n\n${used} athlete${used === 1 ? '' : 's'} ${used === 1 ? 'has' : 'have'} this as their ${what}. It will be removed from ${used === 1 ? 'their profile' : 'their profiles'}.`
      : '';
    if (!confirm(`Delete "${name}"? This cannot be undone.${warn}`)) return;
    try {
      const res = await ENTITY_API[kind].remove(id);
      await load();
      const n = res?.athletesCleared ?? 0;
      if (n > 0) {
        setFeedback(`Deleted. Removed from ${n} athlete${n === 1 ? '' : 's'}.`);
        setTimeout(() => setFeedback(''), 3500);
      }
    } catch (e: any) {
      setError(e?.message || 'Delete failed');
    }
  }

  /* One record row. Extracted so the flat (Club Teams) and the
     division-grouped (Colleges) lists render byte-identical rows
     instead of keeping two copies of this markup in sync. */
  const renderRecordRow = (r: EntityRecord) => (
            <div key={r.id} className={styles.row}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                {r.logoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={r.logoUrl}
                    alt=""
                    style={{
                      width: 36, height: 36, borderRadius: 8, objectFit: kind === 'highSchool' ? 'contain' : 'cover',
                      background: 'rgba(255,255,255,0.05)',
                      border: '1px solid var(--border)',
                      flexShrink: 0,
                    }}
                  />
                ) : (
                  <div
                    aria-hidden="true"
                    style={{
                      width: 36, height: 36, borderRadius: 8,
                      background: 'rgba(255,255,255,0.04)',
                      border: '1px dashed var(--border)',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      color: 'var(--muted)', fontSize: rem(13), fontWeight: 700,
                      flexShrink: 0,
                    }}
                  >
                    {r.name.charAt(0).toUpperCase()}
                  </div>
                )}
                <div className={styles.rowLabel}>
                  <span className={styles.rowTitle}>{r.name}</span>
                  {kind === 'highSchool' && ((r as HighSchool).city || (r as HighSchool).conference2) && (
                    <span className={styles.rowSub}>
                      {[(r as HighSchool).city, (r as HighSchool).conference2 && `Also in ${(r as HighSchool).conference2}`].filter(Boolean).join(' · ')}
                    </span>
                  )}
                  {kind === 'college' && ((r as College).city || (r as College).state) && (
                    <span className={styles.rowSub}>
                      {[(r as College).city, (r as College).state].filter(Boolean).join(', ')}
                    </span>
                  )}
                  {r.websiteUrl && (
                    <span className={styles.rowSub}>
                      <a
                        href={r.websiteUrl}
                        target="_blank"
                        rel="noreferrer noopener"
                        style={{ color: 'var(--muted)' }}
                      >
                        {r.websiteUrl.replace(/^https?:\/\//, '')}
                      </a>
                    </span>
                  )}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className={styles.btnSecondary} onClick={() => openEdit(r)}>Edit</button>
                <button className={styles.btnDanger} onClick={() => remove(r.id, r.name)}>Delete</button>
              </div>
            </div>
  );

  return (
    <div className={styles.card}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, marginBottom: 12 }}>
        <div>
          <h3 className={styles.cardTitle}>{title}</h3>
          <p className={styles.cardDesc} style={{ marginBottom: 0 }}>{description}</p>
        </div>
        {editingId === null && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            {kind === 'college' && (
              <button className={styles.btnSecondary} onClick={() => void importNcaa()} disabled={importing}
                title="Every NCAA Division I, II and III school by conference, with logos (safe to run again)">
                {importing ? 'Adding…' : 'Add NCAA colleges'}
              </button>
            )}
            {kind === 'highSchool' && (
              <>
                <button className={styles.btnSecondary} onClick={() => void importMinnesota()} disabled={importing}
                  title="The Minnesota high schools by conference, with logos (safe to run again)">
                  {importing ? 'Adding…' : 'Add Minnesota schools'}
                </button>
                <button className={styles.btnSecondary} onClick={() => void addFromAthletes()} disabled={importing}
                  title="Adds every school already typed on athlete profiles">
                  Add from athletes
                </button>
                <button className={styles.btnSecondary} onClick={() => void matchAthletes()} disabled={importing}
                  title="Switch athletes whose school is spelled differently (e.g. 'Rockford HS') to the list's name">
                  Match athletes
                </button>
              </>
            )}
            <button className={styles.btn} onClick={openAdd}>+ {addLabel}</button>
          </div>
        )}
      </div>

      {error && <div className={`${styles.feedback} ${styles.feedbackErr}`}>{error}</div>}
      {feedback && <div className={`${styles.feedback} ${styles.feedbackOk}`}>{feedback}</div>}

      {/* Inline add/edit form */}
      {editingId !== null && (
        <div
          style={{
            background: 'rgba(255,255,255,0.02)',
            border: '1px solid var(--border)',
            borderRadius: 10,
            padding: 14,
            marginTop: 6,
            marginBottom: 12,
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 10,
          }}
        >
          {/* TOP ROW — Name (full width) */}
          <div className={styles.builderField} style={{ gridColumn: '1 / -1' }}>
            <label>Name</label>
            <input
              className={styles.input}
              value={formName}
              onChange={(e) => setFormName(e.target.value)}
              placeholder={ENTITY_API[kind].placeholder}
              autoFocus
            />
          </div>

          {/* MIDDLE ROW — Logo URL + Logo File Upload, side by side.
              When both are populated, the uploaded file wins on save
              (see `resolvedLogo` in the save handler). */}
          <div className={styles.builderField}>
            <label>Logo URL (optional)</label>
            <input
              className={styles.input}
              value={formLogo}
              onChange={(e) => setFormLogo(e.target.value)}
              placeholder="https://..."
              /* Visually de-emphasize the URL field when a file is
                 staged, so it's clear the file takes precedence. */
              style={formLogoFile ? { opacity: 0.55 } : undefined}
            />
          </div>
          <div className={styles.builderField}>
            <label>
              Logo File (optional)
              {formLogoFile && (
                <span style={{
                  marginLeft: 8,
                  fontSize: rem(10),
                  fontWeight: 700,
                  color: 'var(--accent-light, #7eb6ff)',
                  letterSpacing: '0.08em',
                }}>
                  ACTIVE
                </span>
              )}
            </label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <button
                type="button"
                className={styles.btnSecondary}
                onClick={() => logoFileInputRef.current?.click()}
                style={{ flexShrink: 0 }}
              >
                {formLogoFile ? 'Replace file…' : 'Choose file…'}
              </button>
              {formLogoFile ? (
                <>
                  <span style={{
                    flex: 1,
                    minWidth: 0,
                    fontSize: rem(12),
                    color: 'var(--text-bright, #ffffff)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }} title={formLogoFile.name}>
                    {formLogoFile.name}
                  </span>
                  <button
                    type="button"
                    className={styles.btnDanger}
                    onClick={clearLogoFile}
                    style={{ flexShrink: 0, padding: '4px 10px', fontSize: rem(11) }}
                  >
                    Remove
                  </button>
                </>
              ) : (
                <span style={{ fontSize: rem(12), color: 'var(--muted)', opacity: 0.7 }}>
                  No file chosen
                </span>
              )}
              <input
                ref={logoFileInputRef}
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                onChange={handleLogoFileChange}
              />
            </div>
          </div>

          {/* THIRD ROW — Website URL (full width) */}
          <div className={styles.builderField} style={{ gridColumn: '1 / -1' }}>
            <label>Website URL (optional)</label>
            <input
              className={styles.input}
              value={formWebsite}
              onChange={(e) => setFormWebsite(e.target.value)}
              placeholder="https://..."
            />
          </div>

          {/* FOURTH ROW — Division (Colleges only). Club Teams have no
              governing body, so this whole field is omitted for them and
              the Website row above keeps the full width it always had.
              Blank option = unassigned, which the list groups last. A
              legacy value that is not in COLLEGE_DIVISIONS is preserved
              as an extra option so editing a school can't silently drop
              a division nobody has migrated yet. */}
          {kind === 'college' && (
            <div className={styles.builderField} style={{ gridColumn: '1 / -1' }}>
              <label>Division (optional)</label>
              <select
                className={styles.select}
                value={formDivision}
                onChange={(e) => setFormDivision(e.target.value)}
              >
                <option value="">— Unassigned —</option>
                {api.COLLEGE_DIVISIONS.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
                {formDivision
                  && !(api.COLLEGE_DIVISIONS as readonly string[]).includes(formDivision) && (
                  <option value={formDivision}>{formDivision} (legacy)</option>
                )}
              </select>
            </div>
          )}
          {kind === 'college' && (
            <>
              <div className={styles.builderField} style={{ gridColumn: '1 / -1' }}>
                <label>Conference (optional)</label>
                <input
                  className={styles.input}
                  value={formConference}
                  onChange={(e) => setFormConference(e.target.value)}
                  list="college-conference-names"
                  placeholder="Big Ten Conference"
                />
                <datalist id="college-conference-names">
                  {COLLEGE_CONFERENCES.map((c) => <option key={c.name} value={c.name} />)}
                </datalist>
              </div>
              <div className={styles.builderField}>
                <label>City (optional)</label>
                <input className={styles.input} value={formCity} onChange={(e) => setFormCity(e.target.value)} placeholder="Minneapolis" />
              </div>
              <div className={styles.builderField}>
                <label>State (optional)</label>
                <input className={styles.input} value={formState} onChange={(e) => setFormState(e.target.value.toUpperCase().slice(0, 2))} placeholder="MN" maxLength={2} />
              </div>
            </>
          )}

          {/* High Schools: conference (the list and the drop-down group by
              it), an optional second one, and city. An unknown conference
              is kept as an extra option so an edit can't drop it. */}
          {kind === 'highSchool' && (
            <>
              <div className={styles.builderField}>
                <label>Conference</label>
                <select className={styles.select} value={formConference} onChange={(e) => setFormConference(e.target.value)}>
                  <option value="">— No conference —</option>
                  {MN_CONFERENCES.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
                  {formConference && !mnConference(formConference) && <option value={formConference}>{formConference}</option>}
                </select>
              </div>
              <div className={styles.builderField}>
                <label>Also in (optional)</label>
                <select className={styles.select} value={formConference2} onChange={(e) => setFormConference2(e.target.value)}>
                  <option value="">— None —</option>
                  {MN_CONFERENCES.filter((c) => c.name !== formConference).map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
                  {formConference2 && !mnConference(formConference2) && <option value={formConference2}>{formConference2}</option>}
                </select>
              </div>
              <div className={styles.builderField} style={{ gridColumn: '1 / -1' }}>
                <label>City (optional)</label>
                <input className={styles.input} value={formCity} onChange={(e) => setFormCity(e.target.value)} placeholder="Rochester" />
              </div>
            </>
          )}

          <div style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
            <button className={styles.btnSecondary} onClick={cancel} disabled={saving}>Cancel</button>
            <button className={styles.btn} onClick={save} disabled={saving}>
              {saving ? 'Saving…' : editingId === 'new' ? 'Create' : 'Save'}
            </button>
          </div>
        </div>
      )}

      {/* List */}
      {loading ? (
        <div className={styles.empty}>Loading…</div>
      ) : records.length === 0 ? (
        <div className={styles.empty}>No {title.toLowerCase()} yet. Click "{addLabel}" to create one.</div>
      ) : kind === 'college' ? (
        renderCollegeGroups(records as College[])
      ) : kind === 'highSchool' ? (
        renderHighSchoolGroups(records as HighSchool[])
      ) : (
        <div>{records.map(renderRecordRow)}</div>
      )}
    </div>
  );

  /* Colleges: division headings (NCAA D1, D2, D3, then JUCO / NAIA /
     unassigned), conferences inside them A-Z. Conference groups start
     closed -- the national list is 1,000+ schools -- and a search (same
     rules as the College drop-down: "SEC", "D2", a city or state) opens
     every group with a match. */
  function renderCollegeGroups(list: College[]) {
    const q = hsQuery.trim();
    const sections = groupCollegesByConference(q ? searchColleges(list, q) : list);
    const toggle = (n: string) => setOpenConfs((prev) => {
      const next = new Set(prev);
      if (next.has(n)) next.delete(n); else next.add(n);
      return next;
    });
    const divCount = new Map<string, number>();
    for (const sec of sections) divCount.set(sec.division, (divCount.get(sec.division) ?? 0) + sec.colleges.length);
    let lastDivision = '';
    return (
      <div>
        <input
          className={styles.input}
          value={hsQuery}
          onChange={(e) => setHsQuery(e.target.value)}
          placeholder={`Search ${list.length} colleges, conferences ("SEC"), cities or states…`}
          aria-label="Search colleges"
          style={{ marginTop: 6, marginBottom: 4 }}
        />
        {sections.length === 0 && <div className={styles.empty}>No college matches “{q}”.</div>}
        {sections.map((sec) => {
          const key = `${sec.division}|${sec.conference}`;
          const open = !!q || openConfs.has(key);
          const divider = sec.division !== lastDivision;
          lastDivision = sec.division;
          return (
            <div key={key}>
              {divider && (
                <div
                  style={{
                    display: 'flex', marginTop: 18, padding: '0 0 6px',
                    fontSize: rem(12), fontWeight: 800, letterSpacing: '0.1em',
                    textTransform: 'uppercase', color: 'var(--accent)',
                  }}
                >
                  <span>{sec.division}</span>
                  <span style={{ marginLeft: 'auto', fontWeight: 600, letterSpacing: 0, color: 'var(--muted)' }}>{divCount.get(sec.division)}</span>
                </div>
              )}
              <div style={{ marginTop: 6 }}>
                <button
                  type="button"
                  onClick={() => toggle(key)}
                  aria-expanded={open}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 8, width: '100%',
                    padding: '0 0 6px', marginBottom: 2, background: 'none', border: 'none',
                    borderBottom: '1px solid var(--border)', cursor: 'pointer', textAlign: 'left',
                    fontSize: rem(11), fontWeight: 700, letterSpacing: '0.08em',
                    textTransform: 'uppercase', color: 'var(--text-bright, #ffffff)',
                  }}
                >
                  <span aria-hidden="true" style={{ width: 10, display: 'inline-block', transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .15s' }}>▸</span>
                  {sec.logo
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img src={sec.logo} alt="" style={{ width: 20, height: 20, objectFit: 'contain' }} />
                    : null}
                  <span>{sec.conference}</span>
                  <span style={{ marginLeft: 'auto', fontWeight: 600, letterSpacing: 0, color: 'var(--muted)' }}>{sec.colleges.length}</span>
                </button>
                {open && (sec.colleges as College[]).map(renderRecordRow)}
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  /* High Schools group by conference (A-Z, no conference last). Groups
     start closed -- the Minnesota list is 400+ schools -- and a search
     opens every group with a match. */
  function renderHighSchoolGroups(list: HighSchool[]) {
    const q = hsQuery.trim().toLowerCase();
    const shown = q
      ? list.filter((h) => `${h.name} ${h.city ?? ''} ${h.conference ?? ''} ${h.conference2 ?? ''}`.toLowerCase().includes(q))
      : list;
    const NONE = 'No conference';
    const groups = new Map<string, HighSchool[]>();
    for (const h of shown) {
      const k = h.conference || NONE;
      groups.set(k, [...(groups.get(k) ?? []), h]);
    }
    const names = [...groups.keys()].sort((a, b) => (a === NONE ? 1 : b === NONE ? -1 : a.localeCompare(b)));
    const toggle = (n: string) => setOpenConfs((prev) => {
      const next = new Set(prev);
      if (next.has(n)) next.delete(n); else next.add(n);
      return next;
    });
    return (
      <div>
        <input
          className={styles.input}
          value={hsQuery}
          onChange={(e) => setHsQuery(e.target.value)}
          placeholder={`Search ${list.length} schools, cities or conferences…`}
          aria-label="Search high schools"
          style={{ marginTop: 6, marginBottom: 4 }}
        />
        {names.length === 0 && <div className={styles.empty}>No school matches “{hsQuery.trim()}”.</div>}
        {names.map((n) => {
          const open = !!q || openConfs.has(n);
          const logo = mnConference(n)?.logo;
          const rows = groups.get(n)!.slice().sort((a, b) => a.name.localeCompare(b.name));
          return (
            <div key={n} style={{ marginTop: 10 }}>
              <button
                type="button"
                onClick={() => toggle(n)}
                aria-expanded={open}
                style={{
                  display: 'flex', alignItems: 'center', gap: 8, width: '100%',
                  padding: '0 0 6px', marginBottom: 2, background: 'none', border: 'none',
                  borderBottom: '1px solid var(--border)', cursor: 'pointer', textAlign: 'left',
                  fontSize: rem(11), fontWeight: 700, letterSpacing: '0.08em',
                  textTransform: 'uppercase', color: 'var(--text-bright, #ffffff)',
                }}
              >
                <span aria-hidden="true" style={{ width: 10, display: 'inline-block', transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .15s' }}>▸</span>
                {logo
                  // eslint-disable-next-line @next/next/no-img-element
                  ? <img src={logo} alt="" style={{ width: 20, height: 20, objectFit: 'contain' }} />
                  : null}
                <span>{n}</span>
                <span style={{ marginLeft: 'auto', fontWeight: 600, letterSpacing: 0, color: 'var(--muted)' }}>{rows.length}</span>
              </button>
              {open && rows.map(renderRecordRow)}
            </div>
          );
        })}
      </div>
    );
  }
}

/* ─── My Profile (athlete) ─────────────────────────────────────
   The profile's own Edit Profile form -- every field (personal info,
   Goals, Training History / Availability, Other Sports, Injury History,
   rankings ...) -- shown right in the tab, so Settings and the profile
   can never drift apart. */
function MyProfileTab({ playerId }: { playerId: string }) {
  const { user } = useAuth();
  const [player, setPlayer] = useState<api.Player | null>(null);
  const [error, setError] = useState('');

  const load = () => {
    api.getPlayer(playerId)
      .then((p) => setPlayer(p as api.Player))
      .catch((e) => setError(e?.message || 'Failed to load your profile'));
  };
  useEffect(load, [playerId]);

  const userId = (user as any)?.id || (user as any)?.sub || '';

  if (error) {
    return (
      <div className={styles.section}>
        <div className={styles.card}><div className={`${styles.feedback} ${styles.feedbackErr}`}>{error}</div></div>
      </div>
    );
  }
  if (!player) {
    return (
      <div className={styles.section}>
        <div className={styles.card}><div className={styles.empty}>Loading your profile…</div></div>
      </div>
    );
  }
  return (
    <div className={styles.section}>
      <ReportModal
        player={player}
        userId={userId}
        initialReportType="SUMMARY"
        profileOnly
        inline
        onClose={() => {}}
        onSaved={load}
      />
    </div>
  );
}
