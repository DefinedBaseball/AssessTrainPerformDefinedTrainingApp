'use client';

/* ─────────────────────────────────────────────────────────────────────
   /register — public player self-registration.

   The form deliberately MIRRORS the Edit Profile form (ReportModal's
   SummaryForm): same fields, same order, same controls. An athlete who
   fills this in has entered everything a coach would otherwise have to
   type for them, so there is nothing left to re-key on approval.

   Three deliberate differences, none of them cosmetic:

     • Row 2 is Email + Password + Confirm. Edit Profile shows the login
       address with Change Email / Reset Password beside it, which is
       meaningless before the account exists.

     • Athlete Type is absent. It is coach-input only (it drives the Hub
       filter and program post audiences), so a public form must not be
       able to set it — the same rule the save payload in SummaryForm
       enforces.

     • One-Off Logo is absent. It is a coach-supplied asset for the PDF
       cover, not something an athlete provides about themselves.

   On submit /auth/signup creates the player account:

     • Invited by a coach (the emailed ?invite= link, same address) — the
       account is active at once and the response IS the session, so they
       land straight in the app.
     • Anyone else — the account waits for a coach to approve it. Sign-in
       refuses it until then, so we don't try: the page shows a "you're
       all set" confirmation instead. (Trying used to leave the form showing
       an error, and pressing Create again then said "Email already
       registered" for the account that had just been made.)

   Coaches are NOT created here — this page only makes player accounts.
   ───────────────────────────────────────────────────────────────────── */

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useAuth } from '@/lib/auth-context';
import { useAcademy, AcademyContactLine } from '@/lib/academy';
import * as api from '@/lib/api';
import { DobPicker } from '@/components/DobPicker';
import { HighSchoolPicker, usePublicHighSchools } from '@/components/HighSchoolPicker';
import { CollegePicker, usePublicColleges } from '@/components/CollegePicker';
import { normalizePositionsForSave } from '../athletes/[id]/helpers';
import styles from './page.module.css';
import { AccountTypeToggle } from './AccountTypeToggle';

/* Errors that are about the password, shown under the Password field too.
   Exact strings from the submit handler (and the API, which uses the same
   wording), so a server-side rejection lands in the same place. */
const PASSWORD_ERRORS = new Set([
  'Create Password to Continue',
  'Password must be at least 8 characters',
  'Passwords do not match',
]);

/* The SPECIFIC position codes, matching Edit Profile. The old umbrella set
   (INF / OF / UTIL) is what made players print as "INF · OF" on the PDF
   cover; `normalizePositionsForSave` cleans those up on the way out. */
const POSITIONS = ['P', 'C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF', 'Utility'];
const PLAYING_LEVELS = ['High School', 'College', 'D3', 'D2', 'D1', 'Professional'];

function buildHeightOptions(): string[] {
  const opts: string[] = [];
  for (let ft = 4; ft <= 7; ft++) {
    for (let inc = 0; inc < 12; inc++) {
      if (ft === 7 && inc > 0) break;
      opts.push(`${ft}'${inc}"`);
    }
  }
  return opts;
}
const HEIGHT_OPTIONS = buildHeightOptions();

function heightToInches(h: string): number | undefined {
  const m = h.match(/^(\d+)'(\d+)"$/);
  if (!m) return undefined;
  return parseInt(m[1]) * 12 + parseInt(m[2]);
}

export default function RegisterPage() {
  const router = useRouter();
  const { user, isLoading, adoptSession } = useAuth();
  const { academy, appLogoUrl } = useAcademy();
  /* ?invite= from a coach-sent registration email -- opens the form even
     while new athletes are switched off. Read on the client (no Suspense
     boundary needed, same as /reset-password). */
  const [inviteCode, setInviteCode] = useState('');
  useEffect(() => {
    setInviteCode(new URLSearchParams(window.location.search).get('invite') || '');
  }, []);

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [birthDate, setBirthDate] = useState('');
  const [gradYear, setGradYear] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const passwordRef = useRef<HTMLInputElement>(null);
  const [phone, setPhone] = useState('');
  const [parentEmail, setParentEmail] = useState('');
  const [parentPhone, setParentPhone] = useState('');
  const [positions, setPositions] = useState<string[]>([]);
  const [bats, setBats] = useState('');
  const [throws_, setThrows] = useState('');
  const [height, setHeight] = useState('');
  const [weight, setWeight] = useState('');
  const [highSchool, setHighSchool] = useState('');
  const highSchoolList = usePublicHighSchools();
  const collegeList = usePublicColleges();
  const [clubTeam, setClubTeam] = useState('');
  const [college, setCollege] = useState('');
  const [professionalTeam, setProfessionalTeam] = useState('');
  const [playingLevelGoal, setPlayingLevelGoal] = useState('');
  const [goals, setGoals] = useState('');
  const [pbrNational, setPbrNational] = useState('');
  const [pbrState, setPbrState] = useState('');
  const [pbrPosition, setPbrPosition] = useState('');
  const [pgScore, setPgScore] = useState('');
  const [collegeCommit, setCollegeCommit] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  /* Created and waiting for a coach's approval -> confirmation screen. */
  const [awaitingApproval, setAwaitingApproval] = useState(false);
  /* The address already has an account -> point them to sign in / reset. */
  const [emailTaken, setEmailTaken] = useState(false);

  // Already signed in → no need to register.
  useEffect(() => {
    if (!isLoading && user) router.replace('/');
  }, [isLoading, user, router]);

  const togglePosition = (pos: string) => {
    setPositions((prev) => (prev.includes(pos) ? prev.filter((p) => p !== pos) : [...prev, pos]));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firstName.trim() || !lastName.trim()) return setError('First and last name are required');
    if (positions.length === 0) return setError('Select at least one position');
    if (!email.trim()) return setError('Email is required');
    if (!password.trim()) {
      passwordRef.current?.focus();
      return setError('Create Password to Continue');
    }
    if (password.length < 8) {
      passwordRef.current?.focus();
      return setError('Password must be at least 8 characters');
    }
    if (password !== confirm) return setError('Passwords do not match');

    setError('');
    setEmailTaken(false);
    setSubmitting(true);
    try {
      const res = await api.signupPlayer({
        email: email.trim(),
        password,
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        /* Same normalization Edit Profile applies, so a self-registered
           athlete's positions print identically to a coach-entered one. */
        positions: normalizePositionsForSave(positions).join(','),
        heightInches: heightToInches(height),
        weightLbs: weight ? parseInt(weight) : undefined,
        gradYear: gradYear ? parseInt(gradYear) : undefined,
        bats: bats || undefined,
        throws: throws_ || undefined,
        birthDate: birthDate || undefined,
        phone: phone.trim() || undefined,
        parentEmail: parentEmail.trim() || undefined,
        parentPhone: parentPhone.trim() || undefined,
        highSchool: highSchool.trim() || undefined,
        clubTeam: clubTeam.trim() || undefined,
        college: college.trim() || undefined,
        professionalTeam: professionalTeam.trim() || undefined,
        playingLevelGoal: playingLevelGoal || undefined,
        goals: goals.trim() || undefined,
        collegeCommit: collegeCommit.trim() || undefined,
        pbrNational: pbrNational ? parseInt(pbrNational) : undefined,
        pbrState: pbrState ? parseInt(pbrState) : undefined,
        pbrPosition: pbrPosition ? parseInt(pbrPosition) : undefined,
        pgScore: pgScore ? parseFloat(pgScore) : undefined,
        inviteCode: inviteCode || undefined,
      });

      /* Invited: active now, and this response is their session. */
      if (res.status === 'ACTIVE' && res.token) {
        adoptSession(res);
        router.push('/');
        return;
      }
      /* Otherwise a coach approves first -- no sign-in attempt (it would be
         refused); show the confirmation. */
      setAwaitingApproval(true);
      window.scrollTo({ top: 0 });
    } catch (err: any) {
      if ((err as { status?: number })?.status === 409) setEmailTaken(true);
      else setError(err?.message || 'Could not create your account. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  if (!isLoading && user) return null;

  /* Created -- waiting for a coach to approve it. */
  if (awaitingApproval) {
    return (
      <div className={styles.container}>
        <div className={styles.card}>
          <div className={styles.brandRow}>
            <img src={appLogoUrl} alt="" width={34} height={34} />
          </div>
          <h1 className={styles.title}>You&apos;re all set{firstName.trim() ? `, ${firstName.trim()}` : ''}!</h1>
          <p className={styles.subtitle}>
            Your account has been created. A coach will review it shortly, and we&apos;ll email{' '}
            <strong>{email.trim()}</strong> as soon as you&apos;re approved. Then sign in with the password you just chose.
          </p>
          <p className={styles.footerLink}>
            <Link href="/login">Go to sign in</Link>
          </p>
          <AcademyContactLine />
        </div>
      </div>
    );
  }

  /* Switched off in Settings → Academy, and not a coach-sent link. */
  if (!academy.acceptingAthletes && !inviteCode) {
    return (
      <div className={styles.container}>
        <div className={styles.card}>
          <div className={styles.brandRow}>
            <img src={appLogoUrl} alt="" width={34} height={34} />
          </div>
          {/* Parents can still sign up while athlete sign-up is closed. */}
          <AccountTypeToggle active="athlete" />
          <h1 className={styles.title}>{academy.name}</h1>
          <p className={styles.subtitle} style={{ whiteSpace: 'pre-line' }}>{academy.closedMessage}</p>
          <AcademyContactLine style={{ marginTop: 12 }} />
          <p className={styles.footerLink}>
            Already have an account? <Link href="/login">Sign in</Link>
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.container}>
      <div className={styles.card}>
        <div className={styles.brandRow}>
          <img src={appLogoUrl} alt="" width={34} height={34} />
        </div>
        <AccountTypeToggle active="athlete" />
        <h1 className={styles.title}>Create your athlete account</h1>
        <p className={styles.subtitle}>
          Fill out your player profile below. A coach will review and approve your access.
        </p>

        <form onSubmit={handleSubmit} className={styles.form}>
          <div className={styles.sectionLabel}>Player Information</div>

          {/* Row 1 — matches Edit Profile */}
          <div className={styles.row4}>
            <div className={styles.fieldGroup}>
              <label className={styles.label}>First Name *</label>
              <input type="text" value={firstName} onChange={(e) => setFirstName(e.target.value)} required />
            </div>
            <div className={styles.fieldGroup}>
              <label className={styles.label}>Last Name *</label>
              <input type="text" value={lastName} onChange={(e) => setLastName(e.target.value)} required />
            </div>
            <div className={styles.fieldGroup}>
              <label className={styles.label}>Birthday</label>
              <DobPicker value={birthDate} onChange={setBirthDate} />
            </div>
            <div className={styles.fieldGroup}>
              <label className={styles.label}>Grad Year</label>
              <select value={gradYear} onChange={(e) => setGradYear(e.target.value)}>
                <option value="">--</option>
                {[2025, 2026, 2027, 2028, 2029, 2030, 2031, 2032].map((y) => (
                  <option key={y} value={y}>{y}</option>
                ))}
                <option value={api.GRAD_COLLEGE}>College</option>
                <option value={api.GRAD_PRO}>Professional</option>
              </select>
            </div>
          </div>

          {/* Row 2 — where Edit Profile shows the login address plus Change
              Email / Reset Password, this sets the credentials instead. */}
          <div className={styles.row3}>
            <div className={styles.fieldGroup}>
              <label className={styles.label}>Email *</label>
              <input
                type="email"
                autoComplete="off"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                required
              />
            </div>
            <div className={styles.fieldGroup}>
              <label className={styles.label}>Password *</label>
              <input
                type="password"
                autoComplete="new-password"
                value={password}
                ref={passwordRef}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 8 characters"
              />
              {PASSWORD_ERRORS.has(error) && (
                <div className={styles.error} role="alert" style={{ marginTop: 6 }}>{error}</div>
              )}
            </div>
            <div className={styles.fieldGroup}>
              <label className={styles.label}>Confirm Password *</label>
              <input
                type="password"
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                placeholder="Re-enter password"
              />
            </div>
          </div>

          {/* Row 3 */}
          <div className={styles.row3}>
            <div className={styles.fieldGroup}>
              <label className={styles.label}>Phone</label>
              <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="(407) 555-0100" />
            </div>
            <div className={styles.fieldGroup}>
              <label className={styles.label}>Parent Email</label>
              <input type="email" value={parentEmail} onChange={(e) => setParentEmail(e.target.value)} placeholder="parent@example.com" />
            </div>
            <div className={styles.fieldGroup}>
              <label className={styles.label}>Parent Phone</label>
              <input type="tel" value={parentPhone} onChange={(e) => setParentPhone(e.target.value)} placeholder="(407) 555-0100" />
            </div>
          </div>

          {/* Positions */}
          <div className={styles.fieldGroup}>
            <label className={styles.label}>Position(s) *</label>
            <div className={styles.chipRow}>
              {POSITIONS.map((pos) => (
                <button
                  key={pos}
                  type="button"
                  className={`${styles.chip} ${positions.includes(pos) ? styles.chipActive : ''}`}
                  onClick={() => togglePosition(pos)}
                >
                  {pos}
                </button>
              ))}
            </div>
          </div>

          {/* Row 5 */}
          <div className={styles.row4}>
            <div className={styles.fieldGroup}>
              <label className={styles.label}>Bats</label>
              <select value={bats} onChange={(e) => setBats(e.target.value)}>
                <option value="">Select...</option>
                <option value="R">R</option>
                <option value="L">L</option>
                <option value="S">S</option>
              </select>
            </div>
            <div className={styles.fieldGroup}>
              <label className={styles.label}>Throws</label>
              <select value={throws_} onChange={(e) => setThrows(e.target.value)}>
                <option value="">Select...</option>
                <option value="R">R</option>
                <option value="L">L</option>
              </select>
            </div>
            <div className={styles.fieldGroup}>
              <label className={styles.label}>Height</label>
              <select value={height} onChange={(e) => setHeight(e.target.value)}>
                <option value="">Select...</option>
                {HEIGHT_OPTIONS.map((h) => <option key={h} value={h}>{h}</option>)}
              </select>
            </div>
            <div className={styles.fieldGroup}>
              <label className={styles.label}>Weight (lbs)</label>
              <input type="number" value={weight} onChange={(e) => setWeight(e.target.value)} placeholder="lbs" min={80} max={300} />
            </div>
          </div>

          {/* Row 6 */}
          <div className={styles.row4}>
            <div className={styles.fieldGroup}>
              <label className={styles.label}>High School</label>
              <HighSchoolPicker value={highSchool} onChange={setHighSchool} schools={highSchoolList} />
            </div>
            <div className={styles.fieldGroup}>
              <label className={styles.label}>Club Team</label>
              <input type="text" value={clubTeam} onChange={(e) => setClubTeam(e.target.value)} placeholder="Club name" />
            </div>
            <div className={styles.fieldGroup}>
              <label className={styles.label}>College</label>
              <CollegePicker value={college} onChange={setCollege} colleges={collegeList} placeholder="Current college" aria-label="Current college" />
            </div>
            <div className={styles.fieldGroup}>
              <label className={styles.label}>Professional Team</label>
              <input type="text" value={professionalTeam} onChange={(e) => setProfessionalTeam(e.target.value)} placeholder="Pro club" />
            </div>
          </div>

          {/* Athlete Type sits here in Edit Profile. Omitted on purpose —
              it is coach-input only. */}

          <div className={styles.sectionLabel}>Goals &amp; Aspirations</div>
          <div className={styles.row2}>
            <div className={styles.fieldGroup}>
              <label className={styles.label}>Playing Level Goal</label>
              <select value={playingLevelGoal} onChange={(e) => setPlayingLevelGoal(e.target.value)}>
                <option value="">Select...</option>
                {PLAYING_LEVELS.map((lv) => <option key={lv} value={lv}>{lv}</option>)}
              </select>
            </div>
          </div>
          <div className={styles.fieldGroup}>
            <label className={styles.label}>Goals</label>
            <textarea
              value={goals}
              onChange={(e) => setGoals(e.target.value)}
              placeholder="Your personal goals…"
              rows={4}
              style={{ resize: 'vertical', minHeight: 80 }}
            />
          </div>

          <div className={styles.sectionLabel}>Rankings &amp; Scores</div>
          <div className={styles.row4}>
            <div className={styles.fieldGroup}>
              <label className={styles.label}>PBR National</label>
              <input type="number" value={pbrNational} onChange={(e) => setPbrNational(e.target.value)} placeholder="#" min={1} />
            </div>
            <div className={styles.fieldGroup}>
              <label className={styles.label}>PBR State</label>
              <input type="number" value={pbrState} onChange={(e) => setPbrState(e.target.value)} placeholder="#" min={1} />
            </div>
            <div className={styles.fieldGroup}>
              <label className={styles.label}>PBR Position</label>
              <input type="number" value={pbrPosition} onChange={(e) => setPbrPosition(e.target.value)} placeholder="Position ranking" min={1} />
            </div>
            <div className={styles.fieldGroup}>
              <label className={styles.label}>PG Score</label>
              <input type="number" value={pgScore} onChange={(e) => setPgScore(e.target.value)} placeholder="0.0" min={0} max={10} step={0.1} />
            </div>
          </div>

          <div className={styles.sectionLabel}>College Commitment</div>
          <div className={styles.row2}>
            <div className={styles.fieldGroup}>
              <label className={styles.label}>Committed To</label>
              <CollegePicker value={collegeCommit} onChange={setCollegeCommit} colleges={collegeList} emptyLabel="Uncommitted" aria-label="Committed to" />
            </div>
          </div>
          {/* One-Off Logo sits beside Committed To in Edit Profile. Omitted
              on purpose — it is a coach-supplied PDF cover asset. */}

          {error && <div className={styles.error}>{error}</div>}
          {emailTaken && (
            <div className={styles.error} role="alert">
              An account with this email already exists.{' '}
              <Link href="/login">Sign in</Link> or <Link href="/forgot-password">reset your password</Link>.
            </div>
          )}

          <button type="submit" className={styles.submit} disabled={submitting}>
            {submitting ? 'Creating account…' : 'Create Account'}
          </button>

          <p className={styles.footerLink}>
            Already have an account? <Link href="/login">Sign in</Link>
          </p>
          <AcademyContactLine />
        </form>
      </div>
    </div>
  );
}
