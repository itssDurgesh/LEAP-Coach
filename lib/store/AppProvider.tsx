"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import {
  Announcement,
  AppNotification,
  Article,
  Assignment,
  Book,
  CommunityPost,
  Coupon,
  Course,
  CourseRating,
  DailyIdea,
  DailyTip,
  Enrollment,
  Faq,
  Gender,
  LeaderboardEntry,
  LeadershipTrack,
  LiveSession,
  ManualReview,
  Note,
  NotificationType,
  Payment,
  Permission,
  PostComment,
  PricingTiers,
  Question,
  RecommendedResource,
  Role,
  SiteContent,
  Submission,
  TeamMember,
  TopicReview,
  User,
  Video,
  VideoComment,
  VideoProgress,
} from "@/lib/types";
import { DEFAULT_TRACKS, DEFAULT_PRICING, DEFAULT_SITE_CONTENT, DEFAULT_PRIVACY_POLICY, courseCategories, isOwner, hasPermission, roleLabel } from "@/lib/types";
import { courseAccessExpiry, isCourseAccessExpired } from "@/lib/access";
import {
  seedArticles,
  seedBooks,
  seedComments,
  seedCommunity,
  seedCoupons,
  seedCourses,
  seedEnrollments,
  seedNotes,
  seedNotifications,
  seedProgress,
  seedResources,
  seedSessions,
  seedSubmissions,
  seedTeam,
  seedTips,
  seedUsers,
  seedVideoComments,
  seedAnnouncements,
  seedFaqs,
} from "@/lib/mock/seed";
import { getSupabase, setSupabaseTokenGetter } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { isClerkConfigured } from "@/lib/clerk/config";
import * as db from "@/lib/supabase/db";
import { normalizeCode } from "@/lib/coupons";
import { topicCredit, topicComplete } from "@/lib/credits";
import { baseUsername, uniqueUsername } from "@/lib/username";
import { clearPaintCaches, paintCacheKey } from "@/lib/store/paint-cache";
import { refreshCredits, submitCheckpoint, type Credits } from "@/lib/checkpoint";
import type { AuthBridge } from "@/lib/auth/types";
import type { RealtimePostgresChangesPayload } from "@supabase/supabase-js";

const STORAGE_KEY = "leap-coach-state-v1";
// Per-user stale-while-revalidate cache for Supabase mode (paint-cache.ts): paint
// instantly from the last snapshot on reload, then refresh in the background. Keyed
// by user id so one account never sees another's cached data.

/**
 * Run `fn` once the browser is idle, at least `delayMs` from now (and at most ~2s
 * after that, so it still happens on a busy page). Returns a cancel function.
 */
function afterIdle(delayMs: number, fn: () => void): () => void {
  let idleId: number | undefined;
  const timer = setTimeout(() => {
    if (typeof window.requestIdleCallback === "function") idleId = window.requestIdleCallback(fn, { timeout: 2000 });
    else fn();
  }, delayMs);
  return () => {
    clearTimeout(timer);
    if (idleId !== undefined) window.cancelIdleCallback?.(idleId);
  };
}

/** Same notifications, same order, same read state: nothing for the bell to redraw. */
function sameNotifications(a: AppNotification[], b: AppNotification[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i].id !== b[i].id || a[i].read !== b[i].read) return false;
  return true;
}

// Real backend = Clerk for auth + Supabase for data. Active only when both are
// configured; otherwise the whole app runs on the localStorage mock. Clerk owns
// session resolution and OAuth redirects, so the old `?code=`/`#access_token`
// URL-sniffing race machinery is gone.
const realMode = isClerkConfigured && isSupabaseConfigured;

const PASS_MARK = 60;
const MAX_ATTEMPTS = 10;

// Learning credits are earned per TOPIC (max 100 each), finalized once the learner
// completes the topic and keeping the best result. Total learningCredits = the sum
// of every topic's best credit. Pure so the local state update and the Supabase
// write both derive from the exact same computation.
function applyTopicCredit(
  users: User[],
  courses: Course[],
  courseId: string,
  userId: string,
  submissions: Submission[],
  progress: VideoProgress[],
): { users: User[]; patch: { learning_credits: number; topic_credits: Record<string, number> } | null } {
  const course = courses.find((c) => c.id === courseId);
  if (!course || !topicComplete(course, userId, submissions, progress)) return { users, patch: null };
  const user = users.find((u) => u.id === userId);
  if (!user) return { users, patch: null };
  const prev = user.topicCredits?.[courseId] ?? 0;
  const credit = topicCredit(course, userId, submissions).credit;
  if (credit <= prev) return { users, patch: null }; // no improvement (or a question-less topic) → nothing to record
  const topicCredits = { ...(user.topicCredits ?? {}), [courseId]: credit };
  const learningCredits = Object.values(topicCredits).reduce((sum, v) => sum + v, 0);
  const nextUsers = users.map((u) =>
    u.id === userId ? { ...u, topicCredits, learningCredits, lastActiveAt: new Date().toISOString() } : u,
  );
  return { users: nextUsers, patch: { learning_credits: learningCredits, topic_credits: topicCredits } };
}

// ── Lookup indexes ──
// The store's lookup helpers run during render, often inside loops: the admin
// overview calls courseProgress for every enrollment, and each call checked every
// video against the WHOLE progress list. That cost grew as users × progress rows,
// so at 3,000 learners one render of the admin overview took ~10 seconds, and a
// learner's pages slowed down the same way as their history grew. The indexes are
// built once per change of the array they cover. Each keeps the FIRST match, so a
// lookup returns exactly what the Array.find / Array.some it replaced returned.

/** Composite key for (user, thing) lookups. NUL cannot occur inside an id. */
const pair = (a: string, b: string) => `${a}\u0000${b}`;

function firstBy<T>(items: T[], key: (item: T) => string): Map<string, T> {
  const map = new Map<string, T>();
  for (const item of items) {
    const k = key(item);
    if (!map.has(k)) map.set(k, item);
  }
  return map;
}

/** Group in original order, then sort each group: same result as filter-then-sort. */
function groupSorted<T>(items: T[], key: (item: T) => string, compare: (a: T, b: T) => number): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = map.get(k);
    if (list) list.push(item);
    else map.set(k, [item]);
  }
  for (const list of map.values()) list.sort(compare);
  return map;
}

interface CourseIndex {
  byId: Map<string, Course>;
  bySlug: Map<string, Course>;
  /** First course (in store order) holding each video id, as the old loop over courses found it. */
  video: Map<string, { course: Course; video: Video }>;
  assignment: Map<string, { course: Course; assignment: Assignment }>;
}

function indexCourses(courses: Course[]): CourseIndex {
  const idx: CourseIndex = { byId: new Map(), bySlug: new Map(), video: new Map(), assignment: new Map() };
  for (const course of courses) {
    if (!idx.byId.has(course.id)) idx.byId.set(course.id, course);
    if (!idx.bySlug.has(course.slug)) idx.bySlug.set(course.slug, course);
    // `?? []`: this runs for every page, inside the provider around the whole site.
    // One malformed topic must break only the screens that show it (each caught by
    // app/error.tsx), not every page at once.
    for (const video of course.videos ?? []) if (!idx.video.has(video.id)) idx.video.set(video.id, { course, video });
    for (const assignment of course.assignments ?? [])
      if (!idx.assignment.has(assignment.id)) idx.assignment.set(assignment.id, { course, assignment });
  }
  return idx;
}

const NO_SUBMISSIONS: Submission[] = [];
const NO_PROGRESS: VideoProgress[] = [];

/** ISO time → ms since epoch; 0 for missing or unreadable values. */
const ms = (iso?: string | null) => {
  const n = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(n) ? n : 0;
};

/**
 * The leaderboard worked out from the profiles in the store: used in the local demo,
 * and in real mode until the database's leaderboard() function exists. Same rules
 * as that function: learners of the track, admins and suspended accounts left out,
 * ranked by banked credits (equal credits share a rank), top `limit` plus `meId`.
 */
function localLeaderboard(users: User[], role: Role, meId: string | null | undefined, limit: number): LeaderboardEntry[] {
  const board = users
    .filter((u) => u.role === role && !u.isAdmin && !u.banned)
    .sort((a, b) => (b.learningCredits ?? 0) - (a.learningCredits ?? 0) || ms(a.createdAt) - ms(b.createdAt) || (a.id < b.id ? -1 : 1));
  const entries: LeaderboardEntry[] = [];
  let rank = 0;
  board.forEach((u, i) => {
    const credits = u.learningCredits ?? 0;
    if (i === 0 || credits !== (board[i - 1].learningCredits ?? 0)) rank = i + 1;
    if (i < limit || u.id === meId)
      entries.push({ userId: u.id, name: u.name, username: u.username, avatarUrl: u.avatarUrl ?? null, credits, rank, total: board.length });
  });
  return entries;
}

/** Admin → Reviews: one topic's learner ratings (with who wrote them) and hand-added reviews. */
export interface AdminReviews {
  ratings: (CourseRating & { name: string; title: string })[];
  manual: ManualReview[] | null; // null = the 2026-12-11 database update has not run
}

/** Where the local copy of "last opened Announcements" is kept, per user. */
const annSeenKey = (userId: string) => `leap:announcements-seen:${userId}`;

interface AppState {
  users: User[];
  courses: Course[];
  tracks: LeadershipTrack[];
  tips: DailyTip[];
  sessions: LiveSession[];
  resources: RecommendedResource[];
  community: CommunityPost[];
  comments: PostComment[];
  videoComments: VideoComment[];
  notifications: AppNotification[];
  teamMembers: TeamMember[];
  books: Book[];
  articles: Article[];
  announcements: Announcement[];
  faqs: Faq[];
  ideas: DailyIdea[];
  privacyPolicy: string;
  siteContent: SiteContent;
  enrollments: Enrollment[];
  progress: VideoProgress[];
  submissions: Submission[];
  notes: Note[];
  courseRatings: CourseRating[];
  manualReviews: ManualReview[]; // local demo only; the database keeps its own
  coupons: Coupon[];
  payments: Payment[];
  pricing: PricingTiers;
  currentUserId: string | null;
}

function seedState(): AppState {
  return {
    users: seedUsers,
    courses: seedCourses,
    tracks: DEFAULT_TRACKS,
    tips: seedTips,
    sessions: seedSessions,
    resources: seedResources,
    community: seedCommunity,
    comments: seedComments,
    videoComments: seedVideoComments,
    notifications: seedNotifications,
    teamMembers: seedTeam,
    books: seedBooks,
    articles: seedArticles,
    announcements: seedAnnouncements,
    faqs: seedFaqs,
    ideas: [],
    privacyPolicy: DEFAULT_PRIVACY_POLICY,
    siteContent: DEFAULT_SITE_CONTENT,
    enrollments: seedEnrollments,
    progress: seedProgress,
    submissions: seedSubmissions,
    notes: seedNotes,
    courseRatings: [],
    manualReviews: [],
    coupons: seedCoupons,
    payments: [],
    pricing: DEFAULT_PRICING,
    currentUserId: null,
  };
}

function emptyState(): AppState {
  return {
    users: [], courses: [], tracks: DEFAULT_TRACKS, tips: [], sessions: [], resources: [],
    community: [], comments: [], videoComments: [], notifications: [], teamMembers: [], books: [], articles: [],
    announcements: [], faqs: [], ideas: [], privacyPolicy: DEFAULT_PRIVACY_POLICY,
    siteContent: DEFAULT_SITE_CONTENT, enrollments: [], progress: [], submissions: [], notes: [], courseRatings: [], manualReviews: [], coupons: [],
    payments: [], pricing: DEFAULT_PRICING, currentUserId: null,
  };
}

// A lighter copy of the state for the localStorage paint-cache, so JSON.stringify
// stays fast and we don't blow the ~5MB localStorage quota. Used for the
// Supabase-mode snapshot only. Leaves out what is fetched on demand anyway:
// transcripts (a topic an admin just saved carries them; undefined = "not loaded")
// and video discussions (each lesson page fetches its own).
function cacheSnapshot(state: AppState): AppState {
  return {
    ...state,
    videoComments: [],
    courses: state.courses.map((c) =>
      c.videos.some((v) => v.transcript !== undefined)
        ? { ...c, videos: c.videos.map((v) => (v.transcript !== undefined ? { ...v, transcript: undefined } : v)) }
        : c,
    ),
  };
}

export interface SignUpData {
  name: string;
  email: string;
  password?: string;
  age?: number;
  gender?: Gender;
  phone?: string;
  phoneVerified?: boolean;
  company?: string;
  nationality?: string;
  region?: string;
  role?: Role | null;
}

type AuthResult = { ok: boolean; error?: string; user?: User; needsVerification?: boolean };

interface AppContextValue extends AppState {
  hydrated: boolean;
  /**
   * True once this page load holds the database's own copy. `hydrated` can turn true
   * earlier, from the localStorage paint cache, which leaves transcripts out and may
   * be old. A screen that writes a whole record back (the topic editor) must wait
   * for this, or it saves the cache's gaps over the real data.
   */
  fresh: boolean;
  /** Set when a change the screen already shows was refused by, or never reached, the database. */
  saveError: string | null;
  dismissSaveError(): void;
  currentUser: User | null;
  supabaseMode: boolean;
  // auth
  signIn(email: string, password?: string): Promise<AuthResult>;
  signUp(data: SignUpData): Promise<AuthResult>;
  verifyEmailCode(code: string): Promise<AuthResult>;
  resendEmailCode(): Promise<{ ok: boolean; error?: string }>;
  adminSignIn(email: string, password: string): Promise<AuthResult>;
  oauthSignIn(provider: "google"): Promise<{ ok: boolean; error?: string }>;
  /** Forgot password: email a 6-digit reset code to the account's address. */
  requestPasswordReset(email: string): Promise<{ ok: boolean; error?: string }>;
  /** Verify the emailed code + save the new password (kept in Clerk); signs in on success. */
  resetPassword(code: string, newPassword: string): Promise<AuthResult>;
  signOut(): Promise<void>;
  setRole(role: Role): void;
  // access / enrollment
  isEnrolled(courseId: string, userId?: string): boolean;
  hasAccess(courseId: string, userId?: string): boolean;
  // entitlement to a course IGNORING time-expiry (owns it / subscription / category / free)
  hasGrant(courseId: string, userId?: string): boolean;
  // when the user's access to this topic lapses = latest 1-year window across their entitlements; null = never (free/lifetime)
  courseExpiresAt(courseId: string, userId?: string): string | null;
  // restart a free topic's enrollment timestamp (paid access is time-boxed and must be re-purchased to renew)
  renewEnrollment(courseId: string): void;
  enrollFree(courseId: string): void;
  // skipPersist: the grant was already written server-side (after verified payment),
  // so only update in-memory state — don't fire a client Supabase write.
  purchaseCourse(courseId: string, skipPersist?: boolean): void;
  subscribeAllAccess(skipPersist?: boolean): void;
  // category-bundle pass: grant access to all topics in the given categories.
  purchaseBundle(categories: Role[], skipPersist?: boolean): void;
  savePricing(tiers: PricingTiers): void;
  /** The beta switch: every topic free, no prices or plans shown. Owner only. */
  saveFreeMode(on: boolean): Promise<{ ok: boolean; error?: string }>;
  // progress
  isVideoCompleted(videoId: string, userId?: string): boolean;
  markVideoComplete(videoId: string): void;
  /**
   * Remember where the learner is in a video (players call this on pause, on leaving
   * and every half minute of playback). Drives resume on any device and "continue
   * where you stopped" across topics.
   */
  recordWatch(videoId: string, positionSeconds: number): void;
  /** The saved place in a video and when it was saved; null when there is none. */
  watchPosition(videoId: string, userId?: string): { seconds: number; at: number } | null;
  /** The learner's latest activity in a topic (watching or finishing a video), ms since epoch; 0 = none. */
  lastActivityAt(courseId: string, userId?: string): number;
  /** The video of this topic the learner watched most recently, if any. */
  lastWatchedVideo(courseId: string, userId?: string): { videoId: string; seconds: number; at: number } | null;
  /** Top learners of a track plus the signed-in learner's own row (ranked by banked credits). */
  fetchLeaderboard(role: Role): Promise<LeaderboardEntry[]>;
  isVideoUnlocked(courseId: string, order: number, userId?: string): boolean;
  courseProgress(courseId: string, userId?: string): { completed: number; total: number; pct: number };
  // assignments
  assignmentUnlocked(assignmentId: string, userId?: string): boolean;
  assignmentResult(
    assignmentId: string,
    userId?: string,
  ): { attempts: number; passed: boolean; bestScore: number; last?: Submission };
  // attempts: tries-per-question from the interactive checkpoint (1 = first-try correct),
  // used for the topic performance rating. Optional for backward compatibility.
  /**
   * Record a finished checkpoint attempt. In real mode, when the questions came
   * without their answers (the database no longer sends them), the server grades it
   * from the tries it recorded and writes the submission; `answers` and `attempts`
   * are then ignored. Otherwise (local demo, or a database without the 2026-11-05
   * update) it is graded here as before.
   */
  submitAssignment(
    assignmentId: string,
    answers: Record<string, string>,
    attempts?: Record<string, number>,
  ): Promise<{ ok: true; submission: Submission } | { ok: false; error: string }>;
  // notes
  notesFor(videoId: string, userId?: string): Note[];
  notesForCourse(courseId: string, userId?: string): Note[];
  // ratings — one per learner per topic; the DB trigger recomputes course.rating
  myRatingFor(courseId: string, userId?: string): CourseRating | undefined;
  /** True once every video AND every gated checkpoint in the topic is done. */
  isCourseComplete(courseId: string, userId?: string): boolean;
  submitCourseRating(courseId: string, stars: number, review?: string): void;
  // reviews shown in the topic preview (courseId) or on the home page (null)
  loadTopicReviews(courseId: string | null): Promise<TopicReview[]>;
  // admin — reviews
  loadAdminReviews(courseId: string | null): Promise<AdminReviews>;
  setRatingFlags(id: string, flags: { hidden?: boolean; featured?: boolean }): Promise<{ ok: boolean; error?: string }>;
  saveManualReview(r: ManualReview): Promise<{ ok: boolean; error?: string }>;
  deleteManualReview(id: string): Promise<{ ok: boolean; error?: string }>;
  // announcements the learner has not seen yet (menu badge)
  unreadAnnouncements: number;
  /** When the learner last opened Announcements (null = never): the page marks newer ones as new. */
  announcementsSeenAt: string | null;
  markAnnouncementsSeen(): void;
  /** Pull team portraits into the store — only the pages that render them call this. */
  ensureTeamPhotos(): Promise<void>;
  /** Class-notes file URL for one video, fetched on demand (kept out of loadAll). */
  videoNotesUrl(videoId: string): Promise<string | null>;
  addNote(videoId: string, text: string): void;
  deleteNote(noteId: string): void;
  // community
  postMessage(text: string): void;
  editMessage(id: string, text: string): void;
  deleteMessage(id: string): void;
  toggleLike(id: string): void;
  // discussion board — threaded comments
  commentsFor(postId: string): PostComment[];
  addComment(postId: string, text: string, parentId?: string | null, mentionIds?: string[]): void;
  editComment(id: string, text: string): void;
  deleteComment(id: string): void;
  toggleCommentLike(id: string): void;
  // per-video discussion (YouTube-style comments under a topic video)
  /**
   * Fetch (or refresh) one video's discussion into the store. The bulk load leaves
   * discussions out; the lesson page calls this for the video it shows.
   */
  loadVideoComments(videoId: string): Promise<void>;
  /** How many discussion comments a person has written; null if it could not be counted. */
  countVideoComments(userId: string): Promise<number | null>;
  videoCommentsFor(videoId: string): VideoComment[];
  addVideoComment(videoId: string, courseId: string, text: string, parentId?: string | null, mentionIds?: string[]): void;
  editVideoComment(id: string, text: string, mentionIds?: string[]): void;
  deleteVideoComment(id: string): void;
  toggleVideoCommentLike(id: string): void;
  // notifications
  markNotificationRead(id: string): void;
  markAllNotificationsRead(): void;
  // profile — self-service account editing
  updateProfileInfo(patch: Partial<User>): void;
  // sessions
  toggleAttendance(sessionId: string): void;
  // admin — courses
  /** Resolves once the database has the topic, or says why not. The editor waits for it before leaving. */
  saveCourse(course: Course): Promise<{ ok: boolean; error?: string }>;
  deleteCourse(courseId: string): void;
  togglePublish(courseId: string): void;
  toggleTrending(courseId: string): void;
  approveCourse(courseId: string): void;
  rejectCourse(courseId: string): void;
  saveQuestion(courseId: string, assignmentId: string, question: Question): void;
  deleteQuestion(courseId: string, assignmentId: string, questionId: string): void;
  // admin — tips / tracks / sessions / users
  saveTip(tip: DailyTip): void;
  deleteTip(tipId: string): void;
  addTrack(label: string): string;
  saveSession(s: LiveSession): void;
  deleteSession(id: string): void;
  markSessionNotified(id: string, notifiedAt: string | null, notifiedUserIds: string[]): void;
  setBanned(userId: string, banned: boolean): Promise<{ ok: boolean; error?: string }>;
  deleteUser(userId: string): Promise<{ ok: boolean; error?: string }>;
  setSubAdmin(userId: string, permissions: Permission[]): Promise<{ ok: boolean; error?: string }>;
  revokeAdmin(userId: string): Promise<{ ok: boolean; error?: string }>;
  // admin — coupons
  saveCoupon(coupon: Coupon): void;
  deleteCoupon(code: string): void;
  getCoupon(code: string): Coupon | undefined;
  // payments — owner refund + admin retry of a flagged (grant_failed) payment
  refundPayment(paymentId: string): Promise<{ ok: boolean; error?: string }>;
  retryGrant(paymentId: string): Promise<{ ok: boolean; error?: string }>;
  // live refresh of the payments list (for the admin payments/subscriptions dashboard)
  refreshPayments(): Promise<void>;
  // admin — homepage CMS / team / books
  saveSiteContent(content: SiteContent): Promise<{ ok: boolean; error?: string }>;
  saveTeamMember(member: TeamMember): void;
  deleteTeamMember(id: string): void;
  saveBook(book: Book): void;
  saveArticle(article: Article): void;
  deleteArticle(id: string): void;
  // admin — announcements
  /** Resolves once the database has it, so an email sent straight after reads this version. */
  saveAnnouncement(a: Announcement): Promise<{ ok: boolean }>;
  deleteAnnouncement(id: string): void;
  markAnnouncementNotified(id: string, notifiedAt: string | null, notifiedUserIds: string[]): void;
  // admin — FAQ + privacy
  saveFaq(f: Faq): void;
  // admin — Idea of the day (gated under "content", like the daily tips)
  saveIdea(idea: DailyIdea): void;
  deleteIdea(id: string): void;
  deleteFaq(id: string): void;
  savePrivacyPolicy(text: string): void;
  deleteBook(id: string): void;
  // lookups
  getCourse(id: string): Course | undefined;
  getCourseBySlug(slug: string): Course | undefined;
  getVideoById(id: string): { course: Course; video: Video } | undefined;
  resetDemo(): void;
}

const AppContext = React.createContext<AppContextValue | null>(null);

const SAVE_ERROR = "Your last change could not be saved. Check your connection, then reload the page to see what was saved.";

function uid(prefix: string) {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/** `freeMode`: the beta switch as the server last read it, so the first paint already hides prices. */
export function AppProvider({ auth, freeMode, children }: { auth: AuthBridge; freeMode: boolean; children: React.ReactNode }) {
  const [state, setState] = React.useState<AppState>(() => {
    const s = realMode ? emptyState() : seedState();
    return { ...s, pricing: { ...s.pricing, freeMode } };
  });
  const [hydrated, setHydrated] = React.useState(false);
  const [fresh, setFresh] = React.useState(false); // see AppContextValue.fresh
  const [saveError, setSaveError] = React.useState<string | null>(null);
  // Sign-up extras (age/gender/phone/…) collected before the profile row exists;
  // applied by the hydration effect once Clerk has a session + the row is provisioned.
  const pendingSignup = React.useRef<SignUpData | null>(null);
  // The team-photo read in flight, if any (see ensureTeamPhotos).
  const teamPhotosLoad = React.useRef<Promise<void> | null>(null);
  // The latest auth bridge, read when a sign-in/out method actually runs. Clerk
  // gives the bridge a new identity whenever its own state ticks (a session-token
  // refresh, the tab regaining focus); with the bridge in the context value's
  // dependencies, each tick re-rendered every screen of the app for nothing.
  const authRef = React.useRef(auth);
  authRef.current = auth;

  // Feed the Clerk session-token getter to the Supabase data client so every query
  // carries the user's JWT (for RLS). Set during render so it's in place before the
  // hydration effect's loadAll runs.
  if (realMode) setSupabaseTokenGetter(auth.getToken);

  // ── Hydration: Clerk session → Supabase data, or localStorage (mock) ──
  React.useEffect(() => {
    // Mock mode: hydrate the seeded state from localStorage.
    if (!realMode) {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) setState({ ...seedState(), ...(JSON.parse(raw) as Partial<AppState>) });
      } catch {
        /* ignore corrupt storage */
      }
      setHydrated(true);
      setFresh(true);
      return;
    }

    // Real mode: wait for Clerk to resolve the session, then load from Supabase.
    if (!auth.isLoaded) return;
    const sb = getSupabase();
    if (!sb) {
      setHydrated(true);
      setFresh(true);
      return;
    }
    const userId = auth.userId;
    setFresh(false); // a different session: what is in the store is not this user's load yet

    // Instant paint from this user's cached snapshot (stale-while-revalidate), so
    // pages don't sit on a spinner waiting for the full load on every reload.
    if (userId) {
      try {
        const raw = localStorage.getItem(paintCacheKey(userId));
        if (raw) {
          const cached = JSON.parse(raw) as Partial<AppState>;
          setState((s) => ({ ...s, ...cached, currentUserId: userId }));
          setHydrated(true);
        }
      } catch {
        /* ignore corrupt cache */
      }
    }

    let active = true;
    (async () => {
      // First sign-in: provision the profile row keyed by the Clerk user id (the
      // old auth.users → handle_new_user trigger is gone). No-op if it already exists.
      // Run in parallel with loadAll — ensureProfile is an ignoreDuplicates upsert so
      // it's safe to race; and loadAll's fetchUser fallback (below) covers the case
      // where the new row isn't in the initial profiles result yet.
      const ensurePromise =
        userId && auth.identity
          ? db.ensureProfile(sb, userId, auth.identity.email, auth.identity.name).then(
              ({ error }) => { if (error) console.error("[supabase] ensureProfile", error); },
              (e: unknown) => { console.error("[supabase] ensureProfile", e); },
            )
          : Promise.resolve();

      let [data] = await Promise.all([db.loadAll(sb, userId), ensurePromise]);
      if (!active) return;

      // Guarantee the signed-in user is in `users` (loadAll can miss a just-created
      // row due to RLS/replication lag) — else currentUser is null and guards bounce.
      let users = data.users;
      if (userId && !users.some((u) => u.id === userId)) {
        const me = await db.fetchUser(sb, userId);
        if (!active) return;
        if (me) users = [...users, me];
      }

      // The Clerk role and the profile disagree: let the server settle it, and load
      // again if that changed what this person may see. An owner who was never given the
      // role in Clerk also asks, and stays an owner.
      const me = users.find((u) => u.id === userId);
      if (me && auth.identity && auth.identity.adminRole !== isOwner(me)) {
        const changed = await fetch("/api/auth/sync-admin", { method: "POST" })
          .then(async (r) => r.ok && !!(await r.json()).changed)
          .catch(() => false);
        if (changed) {
          data = await db.loadAll(sb, userId);
          users = data.users;
        }
        if (!active) return;
      }

      // Suspended account → sign out and stay logged out.
      if (userId && users.find((u) => u.id === userId)?.banned) {
        pendingSignup.current = null;
        await auth.signOut();
        if (!active) return;
        setState((s) => ({ ...s, currentUserId: null }));
        setHydrated(true);
        return;
      }

      // Apply any pending sign-up extras now that the row exists + token is active.
      const pending = pendingSignup.current;
      if (userId && pending) {
        pendingSignup.current = null;
        const taken = new Set(users.map((u) => u.username).filter(Boolean) as string[]);
        const username = uniqueUsername(baseUsername(pending.name, pending.email), taken);
        const patch = {
          name: pending.name,
          username,
          age: pending.age ?? null,
          gender: pending.gender ?? null,
          phone: pending.phone ?? null,
          phone_verified: pending.phoneVerified ?? false,
          company: pending.company ?? null,
          nationality: pending.nationality ?? null,
          region: pending.region ?? null,
        };
        Promise.resolve(db.updateProfile(sb, userId, patch)).catch((e) => console.error("[supabase]", e));
        users = users.map((u) =>
          u.id === userId
            ? {
                ...u,
                name: pending.name,
                username,
                age: pending.age,
                gender: pending.gender,
                phone: pending.phone,
                phoneVerified: pending.phoneVerified ?? false,
                company: pending.company,
                nationality: pending.nationality,
                region: pending.region,
              }
            : u,
        );
      }

      setState((s) => ({
        ...s,
        ...data,
        users,
        pricing: data.pricing ?? s.pricing,
        siteContent: data.siteContent ? { ...DEFAULT_SITE_CONTENT, ...data.siteContent } : s.siteContent,
        privacyPolicy: data.privacyPolicy ?? DEFAULT_PRIVACY_POLICY,
        currentUserId: userId,
      }));
      setHydrated(true);
      setFresh(true);
    })();

    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth.isLoaded, auth.userId]);

  // ── Persist to localStorage, DEBOUNCED (mock mode only) ──
  // Serializing the whole app state on every state change is wasteful; debounce so a
  // burst of changes (or a background poll) writes at most once per ~500ms, and do
  // it when the browser is idle so the serialization never lands mid-interaction.
  React.useEffect(() => {
    if (!hydrated || realMode) return;
    return afterIdle(500, () => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch {
        /* ignore quota errors */
      }
    });
  }, [state, hydrated]);

  // ── Cache the per-user snapshot (Supabase mode) for instant reloads — DEBOUNCED + slimmed ──
  // Stringifying the store is synchronous and grows with the data; on a phone it
  // could stall a tap or a keystroke, so it waits for an idle moment as well.
  React.useEffect(() => {
    if (!hydrated || !realMode || !state.currentUserId) return;
    const key = paintCacheKey(state.currentUserId);
    return afterIdle(500, () => {
      try {
        localStorage.setItem(key, JSON.stringify(cacheSnapshot(state)));
      } catch {
        // Over quota: drop stale snapshots (older versions, other accounts) and retry once.
        clearPaintCaches(key);
        try {
          localStorage.setItem(key, JSON.stringify(cacheSnapshot(state)));
        } catch {
          /* still too big — falls back to a full load next time */
        }
      }
    });
  }, [state, hydrated]);

  // Older snapshot versions and other accounts' snapshots only take up quota.
  React.useEffect(() => {
    if (realMode && hydrated && state.currentUserId) clearPaintCaches(paintCacheKey(state.currentUserId));
  }, [hydrated, state.currentUserId]);

  // ── Ensure the signed-in user has a unique @username (tagging resolves by handle).
  // Covers OAuth signups and profiles created before usernames existed.
  React.useEffect(() => {
    if (!hydrated) return;
    const u = state.users.find((x) => x.id === state.currentUserId);
    if (!u || u.username) return;
    const taken = new Set(state.users.map((x) => x.username).filter(Boolean) as string[]);
    const username = uniqueUsername(baseUsername(u.name, u.email), taken);
    setState((s) => ({
      ...s,
      users: s.users.map((x) => (x.id === u.id ? { ...x, username } : x)),
    }));
    const sb = getSupabase();
    if (sb) Promise.resolve(db.updateProfile(sb, u.id, { username })).then(undefined, (e) => console.error("[supabase]", e));
  }, [hydrated, state.currentUserId, state.users]);

  // ── Notification polling (real mode): replies/@mentions reach the bell
  // without a full reload — refresh every 60s and whenever the tab regains focus.
  React.useEffect(() => {
    if (!hydrated || !realMode || !state.currentUserId) return;
    const sb = getSupabase();
    if (!sb) return;
    const uid = state.currentUserId;
    let active = true;
    const refresh = async () => {
      // A tab in the background has no bell to show: skip it, and let the focus
      // handler catch up on return. Every open tab of every learner used to query
      // the database once a minute, all day.
      if (document.hidden) return;
      try {
        const mine = await db.fetchNotifications(sb, uid);
        // null = the request failed: keep what the bell shows rather than empty it.
        if (!active || !mine) return;
        // Unchanged (the usual case) → keep the same state object, so React skips
        // the re-render. Replacing it re-rendered every screen and re-saved the
        // whole snapshot each minute and on each tab focus.
        setState((s) =>
          s.currentUserId !== uid || sameNotifications(s.notifications, mine) ? s : { ...s, notifications: mine },
        );
      } catch {
        /* transient network error — next tick will retry */
      }
    };
    const id = setInterval(refresh, 60_000);
    const onFocus = () => refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      active = false;
      clearInterval(id);
      window.removeEventListener("focus", onFocus);
    };
  }, [hydrated, state.currentUserId]);

  // ── Live topic updates (real mode, signed in) ──
  // Pages read topics from this store, which is loaded once per visit, so a topic
  // the owner publishes did not reach a learner's open tab until they reloaded.
  // `courses` is in the supabase_realtime publication. A change to a topic this tab
  // has applies the row's live fields (published, approval, featured, price,
  // ratings, counts) in place, with no read: the rating trigger updates a topic's
  // row on every rating, and re-reading the catalogue each time would make every
  // open tab download all of it whenever anyone rated anything. Only a topic this
  // tab has never seen is read, on its own. Visitors are not subscribed: the public
  // pages do not need it, and each subscription holds a Realtime connection.
  const liveRef = React.useRef<{ courses: Course[]; admin: boolean }>({ courses: [], admin: false });
  React.useEffect(() => {
    if (!hydrated || !realMode || !state.currentUserId) return;
    const sb = getSupabase();
    if (!sb) return;
    let active = true;
    const timers = new Map<string, ReturnType<typeof setTimeout>>();

    // A new topic is saved row by row (the topic, then its sessions and checkpoints),
    // so read it once the writes have settled, and add it only if this tab still
    // has not got it (an admin's own save adds it first). Admin tabs never take a
    // tree from here: the topic editor saves the tree it holds, and a tree read
    // halfway through someone's save would be missing questions.
    const readNew = (id: string) => {
      clearTimeout(timers.get(id));
      timers.set(
        id,
        setTimeout(() => {
          timers.delete(id);
          db.fetchCourse(sb, id).then(
            (course) => {
              if (!active || !course) return;
              setState((s) => (s.courses.some((c) => c.id === id) ? s : { ...s, courses: [course, ...s.courses] }));
            },
            (e) => console.error("[supabase] live topic", e),
          );
        }, 3000),
      );
    };

    const onChange = (payload: RealtimePostgresChangesPayload<Record<string, unknown>>) => {
      if (payload.eventType === "DELETE") {
        const id = payload.old?.id;
        if (typeof id !== "string") return;
        clearTimeout(timers.get(id));
        setState((s) => (s.courses.some((c) => c.id === id) ? { ...s, courses: s.courses.filter((c) => c.id !== id) } : s));
        return;
      }
      const row = payload.new ?? {};
      const id = row.id;
      if (typeof id !== "string") return;
      if (!liveRef.current.courses.some((c) => c.id === id)) {
        if (!liveRef.current.admin) readNew(id);
        return;
      }
      const live = db.liveCourseFields(row);
      const keys = Object.keys(live) as (keyof typeof live)[];
      setState((s) => {
        let changed = false;
        const courses = s.courses.map((c) => {
          if (c.id !== id || keys.every((k) => c[k] === live[k])) return c;
          changed = true;
          return { ...c, ...live };
        });
        return changed ? { ...s, courses } : s;
      });
    };

    const channel = sb
      .channel("courses-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "courses" }, onChange)
      .subscribe();
    return () => {
      active = false;
      timers.forEach(clearTimeout);
      void sb.removeChannel(channel);
    };
  }, [hydrated, state.currentUserId]);

  // Lookup indexes (see the note above `pair`). Separate memos, so a change to one
  // list (a new notification, a like) does not rebuild the indexes of the others.
  // Beta switch: outside the admin panel every topic costs nothing, so each screen and
  // access check treats it as free (the database does the same). The stored prices are
  // untouched, and the admin panel keeps reading and saving those.
  const inAdmin = usePathname().startsWith("/admin");
  const allFree = !!state.pricing.freeMode && !inAdmin;
  const courses = React.useMemo(
    () => (allFree ? state.courses.map((c) => (c.price > 0 ? { ...c, price: 0 } : c)) : state.courses),
    [state.courses, allFree],
  );
  const courseIdx = React.useMemo(() => indexCourses(courses), [courses]);
  const userById = React.useMemo(() => firstBy(state.users, (u) => u.id), [state.users]);
  liveRef.current = {
    courses: state.courses,
    admin: !!(state.currentUserId && userById.get(state.currentUserId)?.isAdmin),
  };
  const completedVideos = React.useMemo(() => {
    const done = new Set<string>();
    for (const p of state.progress) if (p.completed) done.add(pair(p.userId, p.videoId));
    return done;
  }, [state.progress]);
  const enrolledPairs = React.useMemo(
    () => new Set(state.enrollments.map((e) => pair(e.userId, e.courseId))),
    [state.enrollments],
  );
  const submissionsByPair = React.useMemo(
    () => groupSorted(state.submissions, (s) => pair(s.userId, s.assignmentId), (a, b) => a.attemptNumber - b.attemptNumber),
    [state.submissions],
  );
  const ratingByPair = React.useMemo(
    () => firstBy(state.courseRatings, (r) => pair(r.userId, r.courseId)),
    [state.courseRatings],
  );
  // A learner's progress rows by topic, and by video (one row per user + video).
  const progressByCourse = React.useMemo(
    () => groupSorted(state.progress, (p) => pair(p.userId, p.courseId), () => 0),
    [state.progress],
  );
  const progressRow = React.useMemo(() => firstBy(state.progress, (p) => pair(p.userId, p.videoId)), [state.progress]);
  const commentsByVideo = React.useMemo(
    () => groupSorted(state.videoComments, (c) => c.videoId, (a, b) => (a.createdAt < b.createdAt ? -1 : 1)),
    [state.videoComments],
  );

  // When the signed-in learner last opened the Announcements page. Read from this
  // browser first (instant), then from the database so the count follows them
  // across devices; the later of the two wins.
  const [annSeen, setAnnSeen] = React.useState<{ userId: string; at: string | null } | null>(null);
  React.useEffect(() => {
    const userId = state.currentUserId;
    if (!hydrated || !userId) return;
    let local: string | null = null;
    try {
      local = localStorage.getItem(annSeenKey(userId));
    } catch {
      /* private mode */
    }
    setAnnSeen({ userId, at: local });
    const sb = realMode ? getSupabase() : null;
    if (!sb) return;
    let active = true;
    db.fetchAnnouncementsSeenAt(sb, userId).then((remote) => {
      if (!active || !remote) return;
      setAnnSeen((cur) => (cur && cur.userId === userId && cur.at && cur.at > remote ? cur : { userId, at: remote }));
    });
    return () => {
      active = false;
    };
  }, [hydrated, state.currentUserId]);

  const value = React.useMemo<AppContextValue>(() => {
    // The local demo (no Clerk) keeps everything in localStorage. It has no session,
    // so the database would refuse every write anyway; sending them only made a local
    // run fire rejected requests at the real project.
    const sb = realMode ? getSupabase() : null;
    const currentUser = (state.currentUserId && userById.get(state.currentUserId)) || null;
    const who = (userId?: string) => userId ?? state.currentUserId ?? "";
    const userFor = (userId?: string) => userById.get(who(userId));

    // ── helpers ──
    const getCourse = (id: string) => courseIdx.byId.get(id);
    const getCourseBySlug = (slug: string) => courseIdx.bySlug.get(slug);
    const getVideoById = (id: string) => courseIdx.video.get(id);

    const isEnrolled = (courseId: string, userId?: string) => enrolledPairs.has(pair(who(userId), courseId));

    // Entitlement to a course, IGNORING time-expiry (owns it / all-access / category pass / free).
    const hasGrant = (courseId: string, userId?: string) => {
      const course = getCourse(courseId);
      if (!course) return false;
      if (course.price === 0) return true;
      const u = userFor(userId);
      if (!u) return false;
      if (u.subscriptionPlan === "all_access") return true;
      if (courseCategories(course).some((c) => (u.ownedCategories ?? []).includes(c))) return true; // category pass
      return u.ownedCourseIds.includes(courseId);
    };

    // A subscription-type entitlement (free / all-access / category pass). À-la-carte
    // ownership does NOT count — those buyers must re-purchase to restart expired access.
    const subEntitled = (courseId: string, userId?: string) => {
      const course = getCourse(courseId);
      if (!course) return false;
      if (course.price === 0) return true;
      const u = userFor(userId);
      if (!u) return false;
      if (u.subscriptionPlan === "all_access") return true;
      return courseCategories(course).some((c) => (u.ownedCategories ?? []).includes(c));
    };

    // When this user's access to the topic lapses = the LATEST one-year window
    // across every entitlement that grants it (à-la-carte purchase, catalog pass,
    // all-access). null = never expires (free topic / undated legacy entitlement).
    const courseExpiresAt = (courseId: string, userId?: string) =>
      courseAccessExpiry(userFor(userId), getCourse(courseId));
    const courseExpired = (courseId: string, userId?: string) =>
      isCourseAccessExpired(userFor(userId), getCourse(courseId));

    // Access = a valid entitlement AND the per-course timer hasn't lapsed (applies to everyone).
    const hasAccess = (courseId: string, userId?: string) =>
      hasGrant(courseId, userId) && !courseExpired(courseId, userId);

    const isVideoCompleted = (videoId: string, userId?: string) => completedVideos.has(pair(who(userId), videoId));

    const watchPosition = (videoId: string, userId?: string) => {
      const row = progressRow.get(pair(who(userId), videoId));
      return row && row.positionSeconds != null ? { seconds: row.positionSeconds, at: ms(row.lastWatchedAt) } : null;
    };
    const lastActivityAt = (courseId: string, userId?: string) => {
      let latest = 0;
      for (const p of progressByCourse.get(pair(who(userId), courseId)) ?? NO_PROGRESS)
        latest = Math.max(latest, ms(p.lastWatchedAt), ms(p.completedAt));
      return latest;
    };
    const lastWatchedVideo = (courseId: string, userId?: string) => {
      let best: { videoId: string; seconds: number; at: number } | null = null;
      for (const p of progressByCourse.get(pair(who(userId), courseId)) ?? NO_PROGRESS) {
        const at = ms(p.lastWatchedAt);
        if (at && (!best || at > best.at)) best = { videoId: p.videoId, seconds: p.positionSeconds ?? 0, at };
      }
      return best;
    };

    /** This user's attempts at one checkpoint, oldest first. Shared: never mutate it. */
    const submissionsFor = (assignmentId: string, userId?: string) =>
      submissionsByPair.get(pair(who(userId), assignmentId)) ?? NO_SUBMISSIONS;

    const assignmentResult = (assignmentId: string, userId?: string) => {
      const subs = submissionsFor(assignmentId, userId);
      const passed = subs.some((s) => s.passed);
      const bestScore = subs.reduce((m, s) => Math.max(m, s.score), 0);
      return { attempts: subs.length, passed, bestScore, last: subs[subs.length - 1] };
    };

    const isVideoUnlocked = (courseId: string, order: number, userId?: string) => {
      const course = getCourse(courseId);
      if (!course) return false;
      if (order <= 1) return true;
      const prev = course.videos.find((v) => v.order === order - 1);
      if (!prev || !isVideoCompleted(prev.id, userId)) return false;
      const gate = course.assignments.find((a) => a.afterVideoOrder === prev.order);
      if (gate) {
        const r = assignmentResult(gate.id, userId);
        if (!r.passed && r.attempts < MAX_ATTEMPTS) return false;
      }
      return true;
    };

    const courseProgress = (courseId: string, userId?: string) => {
      const course = getCourse(courseId);
      const total = course?.videos.length ?? 0;
      const completed = course
        ? course.videos.filter((v) => isVideoCompleted(v.id, userId)).length
        : 0;
      return { completed, total, pct: total ? Math.round((completed / total) * 100) : 0 };
    };

    const assignmentUnlocked = (assignmentId: string, userId?: string) => {
      const found = courseIdx.assignment.get(assignmentId);
      if (!found) return false;
      const gateVideo = found.course.videos.find((v) => v.order === found.assignment.afterVideoOrder);
      return gateVideo ? isVideoCompleted(gateVideo.id, userId) : false;
    };

    // ── state setters ──
    const patchUser = (userId: string, fn: (u: User) => User) =>
      setState((s) => ({ ...s, users: s.users.map((u) => (u.id === userId ? fn(u) : u)) }));

    // Sends a write the screen has already applied. supabase-js resolves with
    // `{ error }` instead of throwing, so a refused write (expired session, a database
    // rule, a clash) used to pass as success: the screen kept the change and the next
    // reload silently lost it. Both shapes are checked now, logged, and shown to the
    // person (SaveErrorBanner). `quiet` = log only, for writes the database refuses by
    // design because the server makes them for real.
    const fire = (p: PromiseLike<unknown> | undefined, quiet = false) => {
      if (!p) return;
      const failed = (e: unknown) => {
        console.error("[supabase] write failed", e);
        if (!quiet) setSaveError(SAVE_ERROR);
      };
      Promise.resolve(p).then((r) => {
        const error = (r as { error?: unknown } | null | undefined)?.error;
        if (error) failed(error);
      }, failed);
    };

    // Owner-only user mutations (grant/revoke/ban/delete) go through a service-role
    // route: profiles.is_admin/permissions/banned are pinned by the DB trigger for
    // browser writes, so a direct client update silently no-ops. See app/api/admin/users.
    const adminUserAction = async (payload: {
      action: "grant" | "revoke" | "ban" | "delete";
      userId: string;
      permissions?: Permission[];
      banned?: boolean;
    }): Promise<{ ok: boolean; error?: string }> => {
      try {
        const res = await fetch("/api/admin/users", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return { ok: false, error: data.error || "The change couldn't be saved." };
        return { ok: true };
      } catch {
        return { ok: false, error: "Network error. The change couldn't be saved." };
      }
    };

    // Credits are banked by the server (learners may no longer write them): apply what
    // it reports to this user's row, so the dashboard shows it straight away.
    const applyCredits = (userId: string, credits: Credits | null) => {
      if (!credits) return;
      patchUser(userId, (u) =>
        u.learningCredits === credits.learningCredits && JSON.stringify(u.topicCredits ?? {}) === JSON.stringify(credits.topicCredits)
          ? u
          : { ...u, learningCredits: credits.learningCredits, topicCredits: credits.topicCredits },
      );
    };

    // The owner's publish, approval and featuring switches go through a service-role
    // route (app/api/admin/courses). A browser write that RLS filters out matches no
    // rows and still reports success, so the switch flipped, nothing was saved, and
    // learners kept the old state. Shown on screen first; if the server refuses, the
    // topic is put back (unless it has been switched again since) and the reason shown.
    type CourseFlags = Pick<Course, "published" | "pendingApproval" | "trending">;
    const adminCourseAction = (
      course: Course,
      action: "approve" | "reject" | "publish" | "unpublish" | "feature" | "unfeature",
      after: Partial<CourseFlags>,
    ) => {
      const before: CourseFlags = { published: course.published, pendingApproval: course.pendingApproval, trending: course.trending };
      void (async () => {
        let error = "The change couldn't be saved.";
        try {
          const res = await fetch("/api/admin/courses", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action, courseId: course.id }),
          });
          if (res.ok) return;
          const data = await res.json().catch(() => ({}));
          if (typeof data.error === "string" && data.error) error = data.error;
        } catch {
          error = "Network error: the change couldn't be saved.";
        }
        console.error("[admin/courses]", action, error);
        const still = (x: Course) => (Object.keys(after) as (keyof CourseFlags)[]).every((k) => x[k] === after[k]);
        setState((s) => ({
          ...s,
          courses: s.courses.map((x) => (x.id === course.id && still(x) ? { ...x, ...before } : x)),
        }));
        setSaveError(`${error} “${course.title}” is back as it was.`);
      })();
    };

    return {
      ...state,
      courses,
      hydrated,
      fresh,
      saveError,
      dismissSaveError: () => setSaveError(null),
      currentUser,
      supabaseMode: realMode,

      // ── auth (Clerk in real mode; in-state demo accounts in mock mode) ──
      async signIn(email, password) {
        if (realMode) {
          const r = await authRef.current.signInWithPassword(email, password ?? "");
          if (!r.ok) return { ok: false, error: r.error };
          // Clerk's session is now active; the hydration effect loads this user's
          // data. Show the loader until then so guards don't see a null user.
          setHydrated(false);
          return { ok: true };
        }
        const u = state.users.find((x) => x.email.toLowerCase() === email.trim().toLowerCase());
        if (!u) return { ok: false, error: "No account found for that email." };
        if (u.banned) return { ok: false, error: "This account has been suspended." };
        setState((s) => ({ ...s, currentUserId: u.id }));
        return { ok: true, user: u };
      },
      async signUp(data) {
        if (realMode) {
          // Stash the profile extras; the hydration effect persists them once Clerk
          // has a session and the profile row is provisioned.
          pendingSignup.current = data;
          const r = await authRef.current.signUp(data.email, data.password ?? "", data.name);
          if (!r.ok) {
            pendingSignup.current = null;
            return { ok: false, error: r.error };
          }
          // Email verification needed: keep pendingSignup stashed; the UI collects the
          // code and calls verifyEmailCode(). No session yet, so don't show the loader.
          if (r.needsVerification) return { ok: true, needsVerification: true };
          setHydrated(false);
          return { ok: true };
        }
        const exists = state.users.some(
          (x) => x.email.toLowerCase() === data.email.trim().toLowerCase(),
        );
        if (exists) return { ok: false, error: "An account with that email already exists." };
        const newUser: User = {
          id: uid("u"),
          name: data.name,
          username: uniqueUsername(
            baseUsername(data.name, data.email),
            new Set(state.users.map((u) => u.username).filter(Boolean) as string[]),
          ),
          email: data.email.trim(),
          role: data.role ?? null,
          age: data.age,
          gender: data.gender,
          phone: data.phone,
          phoneVerified: data.phoneVerified ?? false,
          company: data.company,
          nationality: data.nationality,
          region: data.region,
          learningCredits: 0,
          subscriptionPlan: "none",
          ownedCourseIds: [],
          createdAt: new Date().toISOString(),
          lastActiveAt: new Date().toISOString(),
        };
        setState((s) => ({ ...s, users: [...s.users, newUser], currentUserId: newUser.id }));
        return { ok: true, user: newUser };
      },
      async verifyEmailCode(code) {
        if (!realMode) return { ok: true };
        const r = await authRef.current.verifyEmailCode(code);
        if (!r.ok) return { ok: false, error: r.error };
        // Session is active now; show the loader until the hydration effect provisions
        // the profile, applies the stashed sign-up extras, and loads the user.
        setHydrated(false);
        return { ok: true };
      },
      async resendEmailCode() {
        if (!realMode) return { ok: true };
        return authRef.current.resendEmailCode();
      },
      async adminSignIn(email, password) {
        if (realMode) {
          // No separate admin password in Clerk mode — admin is the profiles.is_admin
          // flag. Sign in via Clerk; AdminShell admits the user iff their loaded
          // profile is an admin, else bounces back to /admin/login.
          const r = await authRef.current.signInWithPassword(email, password);
          if (!r.ok) return { ok: false, error: r.error };
          setHydrated(false);
          return { ok: true };
        }
        // Mock mode has no seeded accounts and no password store, so there is
        // nothing to authenticate against. Admin access requires real auth.
        return { ok: false, error: "Admin sign-in requires Clerk and Supabase to be configured." };
      },
      async oauthSignIn(provider) {
        if (!realMode) return { ok: false, error: "Sign-in is not configured." };
        // Clerk redirects the browser to the provider; control returns via /sso-callback.
        return authRef.current.signInOAuth(provider);
      },
      async requestPasswordReset(email) {
        if (realMode) return authRef.current.requestPasswordReset(email);
        // Mock mode: just confirm the account exists — no email is actually sent.
        const u = state.users.find((x) => x.email.toLowerCase() === email.trim().toLowerCase());
        if (!u) return { ok: false, error: "No account found for that email." };
        return { ok: true };
      },
      async resetPassword(code, newPassword) {
        if (realMode) {
          const r = await authRef.current.resetPassword(code, newPassword);
          if (!r.ok) return { ok: false, error: r.error };
          // Clerk activated the new session; show the loader until the profile loads.
          setHydrated(false);
          return { ok: true };
        }
        // Mock mode stores no passwords (any password signs in), so there's nothing
        // to update — accept and let the UI route back to sign-in.
        return { ok: true };
      },
      async signOut() {
        if (realMode) {
          // Clerk clears the session and redirects to "/" (afterSignOutUrl). Don't
          // pre-null currentUserId in real mode — that makes AdminShell's "not an admin"
          // effect fire and bounce to /admin/login, racing the sign-out redirect.
          await authRef.current.signOut();
          return;
        }
        setState((s) => ({ ...s, currentUserId: null }));
      },
      setRole(role) {
        if (!currentUser) return;
        patchUser(currentUser.id, (u) => ({ ...u, role }));
        if (sb) fire(db.updateProfile(sb, currentUser.id, { role }));
      },

      // ── access / enroll ──
      isEnrolled,
      hasAccess,
      hasGrant,
      courseExpiresAt,
      enrollFree(courseId) {
        if (!currentUser || isEnrolled(courseId)) return;
        setState((s) => ({
          ...s,
          enrollments: [
            ...s.enrollments,
            { userId: currentUser.id, courseId, enrolledAt: new Date().toISOString() },
          ],
          courses: s.courses.map((c) =>
            c.id === courseId ? { ...c, enrolledCount: c.enrolledCount + 1 } : c,
          ),
        }));
        // The database lets a learner enrol themselves only in a FREE topic ("enrollments
        // free self-enrol"). A paid topic opened through a pass is refused by that rule,
        // so the refusal is logged, not shown.
        if (sb) fire(db.enroll(sb, currentUser.id, courseId), (getCourse(courseId)?.price ?? 0) > 0);
      },
      renewEnrollment(courseId) {
        // Restart the access timer for a subscription/category/free entitlement.
        // À-la-carte buyers aren't eligible here — they re-purchase (which resets it).
        if (!currentUser || !subEntitled(courseId)) return;
        const at = new Date().toISOString();
        setState((s) => {
          const exists = s.enrollments.some((e) => e.userId === currentUser.id && e.courseId === courseId);
          return {
            ...s,
            enrollments: exists
              ? s.enrollments.map((e) =>
                  e.userId === currentUser.id && e.courseId === courseId ? { ...e, enrolledAt: at, completedAt: null } : e,
                )
              : [...s.enrollments, { userId: currentUser.id, courseId, enrolledAt: at }],
          };
        });
        if (sb) fire(db.reEnroll(sb, currentUser.id, courseId));
      },
      purchaseCourse(courseId, skipPersist) {
        if (!currentUser) return;
        const wasEnrolled = isEnrolled(courseId);
        const at = new Date().toISOString();
        patchUser(currentUser.id, (u) => ({
          ...u,
          ownedCourseIds: u.ownedCourseIds.includes(courseId)
            ? u.ownedCourseIds
            : [...u.ownedCourseIds, courseId],
          // (Re)purchase restarts this topic's 1-year access window.
          coursePurchasedAt: { ...(u.coursePurchasedAt ?? {}), [courseId]: at },
        }));
        setState((s) => ({
          ...s,
          courses: s.courses.map((c) =>
            c.id === courseId
              ? { ...c, purchaseCount: c.purchaseCount + 1, enrolledCount: c.enrolledCount + (wasEnrolled ? 0 : 1) }
              : c,
          ),
          // (Re)purchase restarts the access timer (matters for time-boxed à-la-carte courses).
          enrollments: wasEnrolled
            ? s.enrollments.map((e) =>
                e.userId === currentUser.id && e.courseId === courseId ? { ...e, enrolledAt: at, completedAt: null } : e,
              )
            : [...s.enrollments, { userId: currentUser.id, courseId, enrolledAt: at }],
        }));
        // Purchases are written by the server after a verified payment; the browser's
        // own copy is refused by rule, so it stays quiet.
        if (sb && !skipPersist) {
          fire(db.purchase(sb, currentUser.id, courseId), true);
          fire(db.reEnroll(sb, currentUser.id, courseId), true);
        }
      },
      subscribeAllAccess(skipPersist) {
        if (!currentUser) return;
        const validUntil = new Date();
        validUntil.setFullYear(validUntil.getFullYear() + 1);
        patchUser(currentUser.id, (u) => ({
          ...u,
          subscriptionPlan: "all_access",
          subscriptionValidUntil: validUntil.toISOString(),
        }));
        if (sb && !skipPersist)
          fire(
            db.updateProfile(sb, currentUser.id, {
              subscription_plan: "all_access",
              subscription_valid_until: validUntil.toISOString(),
            }),
            true,
          );
      },
      purchaseBundle(categories, skipPersist) {
        if (!currentUser || !categories.length) return;
        const merged = Array.from(new Set([...(currentUser.ownedCategories ?? []), ...categories]));
        const ALL: Role[] = ["student", "professional", "entrepreneur"];
        const allThree = ALL.every((r) => merged.includes(r));
        const now = new Date().toISOString();
        const validUntil = new Date();
        validUntil.setFullYear(validUntil.getFullYear() + 1);
        // Each purchased catalog (re)starts its own 1-year window from now.
        const passStamps = Object.fromEntries(categories.map((c) => [c, now]));
        patchUser(currentUser.id, (u) => ({
          ...u,
          ownedCategories: merged,
          categoryPassAt: { ...(u.categoryPassAt ?? {}), ...passStamps },
          ...(allThree
            ? { subscriptionPlan: "all_access" as const, subscriptionValidUntil: validUntil.toISOString() }
            : {}),
        }));
        if (sb && !skipPersist) {
          for (const c of categories) fire(db.grantCategoryPass(sb, currentUser.id, c), true);
          if (allThree)
            fire(
              db.updateProfile(sb, currentUser.id, {
                subscription_plan: "all_access",
                subscription_valid_until: validUntil.toISOString(),
              }),
              true,
            );
        }
      },

      // ── progress ──
      isVideoCompleted,
      isVideoUnlocked,
      courseProgress,
      watchPosition,
      lastActivityAt,
      lastWatchedVideo,
      recordWatch(videoId, positionSeconds) {
        if (!currentUser) return;
        const found = getVideoById(videoId);
        if (!found) return;
        const userId = currentUser.id;
        const courseId = found.course.id;
        const at = new Date().toISOString();
        const seconds = Math.max(0, Math.floor(positionSeconds));
        setState((s) => {
          const i = s.progress.findIndex((p) => p.userId === userId && p.videoId === videoId);
          const progress =
            i >= 0
              ? s.progress.map((p, j) => (j === i ? { ...p, positionSeconds: seconds, lastWatchedAt: at } : p))
              : [...s.progress, { userId, videoId, courseId, completed: false, watchSeconds: 0, completedAt: null, positionSeconds: seconds, lastWatchedAt: at }];
          return { ...s, progress };
        });
        if (sb) void db.saveWatchPosition(sb, { userId, videoId, courseId, positionSeconds: seconds, at });
      },
      async fetchLeaderboard(role) {
        if (sb) {
          const rows = await db.fetchLeaderboard(sb, role, 5);
          if (rows) return rows;
        }
        return localLeaderboard(state.users, role, state.currentUserId, 5);
      },
      markVideoComplete(videoId) {
        if (!currentUser) return;
        const user = currentUser;
        const found = getVideoById(videoId);
        const dur = found?.video.durationSeconds ?? 0;
        const courseId = found?.course.id ?? "";
        const now = new Date().toISOString();
        // Mark this video complete on top of an arbitrary progress list. A finished
        // video's resume point goes back to the start, so opening it again replays it.
        const withVideoDone = (base: VideoProgress[]): VideoProgress[] => {
          const existing = base.find((p) => p.userId === user.id && p.videoId === videoId);
          return existing
            ? base.map((p) =>
                p === existing
                  ? { ...p, completed: true, watchSeconds: dur, completedAt: now, positionSeconds: 0, lastWatchedAt: now }
                  : p,
              )
            : [
                ...base,
                { userId: user.id, videoId, courseId, completed: true, watchSeconds: dur, completedAt: now, positionSeconds: 0, lastWatchedAt: now },
              ];
        };
        setState((s) => {
          const progress = withVideoDone(s.progress);
          // Completing the last video can finalize the topic → (re)compute its credit.
          const { users } = applyTopicCredit(s.users, s.courses, courseId, user.id, s.submissions, progress);
          return { ...s, progress, users };
        });
        if (sb) {
          const done = db.completeVideo(sb, { userId: user.id, videoId, courseId, watchSeconds: dur });
          fire(done);
          // Separate and best-effort: before the resume columns exist this is refused,
          // and that must never cost the completion itself.
          void db.saveWatchPosition(sb, { userId: user.id, videoId, courseId, positionSeconds: 0, at: now });
          // The last video can finish the topic. The server banks its credit from what
          // is stored, so ask once the completion has landed (only if it could matter).
          const { patch } = applyTopicCredit(state.users, state.courses, courseId, user.id, state.submissions, withVideoDone(state.progress));
          if (patch)
            void Promise.resolve(done).then((r) => {
              if (!(r as { error?: unknown } | null)?.error) void refreshCredits(courseId).then((c) => applyCredits(user.id, c));
            });
        }
      },

      // ── assignments ──
      assignmentUnlocked,
      assignmentResult,
      async submitAssignment(assignmentId, answers, attempts) {
        const found = courseIdx.assignment.get(assignmentId);
        const assignment: Assignment | undefined = found?.assignment;
        const courseId = found?.course.id ?? "";
        const userId = state.currentUserId ?? "";

        // Graded on the server: this copy of the questions has no answers to grade with
        // (only real mode hides them; the local demo always has its own answers).
        if (assignment?.questions.some((q) => q.hidden)) {
          const r = await submitCheckpoint(assignmentId);
          if (!r.ok) return { ok: false, error: r.error };
          const submission = r.value.submission;
          setState((s) => ({ ...s, submissions: [...s.submissions.filter((x) => x.id !== submission.id), submission] }));
          applyCredits(userId, r.value.credits);
          return { ok: true, submission };
        }

        const prior = assignmentResult(assignmentId);
        const feedback = (assignment?.questions ?? []).map((q) => {
          const given = (answers[q.id] ?? "").trim().toLowerCase();
          const correct = given === q.correctAnswer.trim().toLowerCase();
          const tries = attempts?.[q.id];
          return {
            questionId: q.id,
            correct,
            explanation: correct
              ? `Correct. ${q.explanation}`
              : `Not quite. ${q.explanation} (Correct answer: "${q.correctAnswer}")`,
            // Per-question retry metrics (from the interactive checkpoint) feed the topic rating.
            ...(tries != null ? { attempts: tries, solved: correct } : {}),
          };
        });
        const correctCount = feedback.filter((f) => f.correct).length;
        const score = feedback.length ? Math.round((correctCount / feedback.length) * 100) : 0;
        const passed = score >= PASS_MARK;
        const submission: Submission = {
          id: uid("sub"),
          userId,
          assignmentId,
          courseId,
          answers,
          score,
          passed,
          feedback,
          attemptNumber: prior.attempts + 1,
          submittedAt: new Date().toISOString(),
        };
        setState((s) => {
          const newSubs = [...s.submissions, submission];
          // Answering a checkpoint can finalize the topic → (re)compute its credit (best kept).
          const { users } = applyTopicCredit(s.users, s.courses, courseId, userId, newSubs, s.progress);
          return { ...s, submissions: newSubs, users };
        });
        if (sb) {
          // A database without the 2026-11-05 update still takes the learner's own
          // submission; the server then banks the credit from it.
          const inserted = db.insertSubmission(sb, submission);
          fire(inserted);
          void Promise.resolve(inserted).then((r) => {
            if (!(r as { error?: unknown } | null)?.error) void refreshCredits(courseId).then((c) => applyCredits(userId, c));
          });
        }
        return { ok: true, submission };
      },

      // ── notes ──
      notesFor(videoId, userId) {
        return state.notes
          .filter((n) => n.userId === who(userId) && n.videoId === videoId)
          .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
      },
      notesForCourse(courseId, userId) {
        const course = getCourse(courseId);
        if (!course) return [];
        const videoIds = new Set(course.videos.map((v) => v.id));
        return state.notes
          .filter((n) => n.userId === who(userId) && videoIds.has(n.videoId))
          .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)); // oldest first across the topic
      },
      myRatingFor(courseId, userId) {
        const uidNow = userId ?? currentUser?.id;
        if (!uidNow) return undefined;
        return ratingByPair.get(pair(uidNow, courseId));
      },
      isCourseComplete(courseId, userId) {
        const uidNow = userId ?? currentUser?.id;
        if (!uidNow) return false;
        const course = getCourse(courseId);
        if (!course || !course.videos.length) return false;
        const allVideos = course.videos.every((v) => completedVideos.has(pair(uidNow, v.id)));
        if (!allVideos) return false;
        // A topic is not finished while a checkpoint is still unpassed.
        return course.assignments.every((a) => submissionsFor(a.id, uidNow).some((sub) => sub.passed));
      },
      submitCourseRating(courseId, stars, review) {
        if (!currentUser) return;
        const clamped = Math.max(1, Math.min(5, Math.round(stars)));
        const existing = state.courseRatings.find(
          (r) => r.courseId === courseId && r.userId === currentUser.id,
        );
        const rating: CourseRating = {
          id: existing?.id ?? uid("rating"),
          userId: currentUser.id,
          courseId,
          stars: clamped,
          review: review?.trim() ? review.trim() : null,
          createdAt: existing?.createdAt ?? new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        setState((s) => ({
          ...s,
          courseRatings: [...s.courseRatings.filter((r) => r.id !== rating.id), rating],
          // Mirror the aggregate locally so the UI updates at once. Supabase recomputes
          // the authoritative value via trigger and the next loadAll overwrites this.
          courses: s.courses.map((c) => {
            if (c.id !== courseId) return c;
            const others = s.courseRatings.filter((r) => r.courseId === courseId && r.id !== rating.id);
            const all = [...others, rating];
            const avg = all.reduce((sum, r) => sum + r.stars, 0) / all.length;
            return { ...c, rating: Math.round(avg * 100) / 100, ratingCount: all.length };
          }),
        }));
        if (sb) fire(db.upsertCourseRating(sb, rating));
      },

      // ── reviews ──
      async loadTopicReviews(courseId) {
        if (sb) return (await db.fetchTopicReviews(sb, courseId)) ?? [];
        // Local demo: the same rules as topic_reviews() in the 2026-12-11 migration.
        const visible = (c: Course | undefined, featured: boolean) => {
          if (courseId === null) return featured && (!c || c.published);
          if (!c || c.id !== courseId) return false;
          const mode = c.reviewsMode ?? "all";
          return mode === "all" || (mode === "featured" && featured);
        };
        const learner: TopicReview[] = state.courseRatings
          .filter((r) => !r.hidden && r.review?.trim() && visible(getCourse(r.courseId), !!r.featured))
          .map((r) => {
            const u = userById.get(r.userId);
            const parts = (u?.name ?? "").trim().split(/\s+/).filter(Boolean);
            const name = parts.length ? parts[0] + (parts.length > 1 ? ` ${parts[parts.length - 1][0].toUpperCase()}.` : "") : "A learner";
            return {
              id: r.id, source: "learner" as const, courseId: r.courseId, name, title: u?.role ? roleLabel(u.role) : "",
              stars: r.stars, review: r.review!.trim(), featured: !!r.featured, createdAt: r.createdAt,
            };
          });
        const manual: TopicReview[] = state.manualReviews
          .filter((m) => !m.hidden && m.review.trim() && (courseId === null ? m.featured && (!m.courseId || getCourse(m.courseId)?.published) : visible(m.courseId ? getCourse(m.courseId) : undefined, m.featured)))
          .map((m) => ({
            id: m.id, source: "manual" as const, courseId: m.courseId, name: m.authorName, title: m.authorTitle,
            stars: m.stars, review: m.review.trim(), featured: m.featured, createdAt: m.createdAt,
          }));
        return [...learner, ...manual].sort(
          (a, b) => Number(b.featured) - Number(a.featured) || (a.createdAt < b.createdAt ? 1 : -1),
        );
      },
      async loadAdminReviews(courseId) {
        const withName = (r: CourseRating) => {
          const u = userById.get(r.userId);
          return { ...r, name: u?.name || "Unknown learner", title: u?.role ? roleLabel(u.role) : "" };
        };
        if (!sb) {
          return {
            ratings: state.courseRatings.filter((r) => r.courseId === courseId).map(withName),
            manual: state.manualReviews.filter((m) => m.courseId === courseId),
          };
        }
        const res = await db.fetchAdminReviews(sb, courseId);
        return { ratings: res.ratings.map(withName), manual: res.manual };
      },
      async setRatingFlags(id, flags) {
        if (!hasPermission(currentUser, "content")) return { ok: false, error: "You don't have permission to manage reviews." };
        setState((s) => ({ ...s, courseRatings: s.courseRatings.map((r) => (r.id === id ? { ...r, ...flags } : r)) }));
        if (sb) {
          const { error } = await db.setRatingFlags(sb, id, flags);
          if (error) return { ok: false, error: error.message };
        }
        return { ok: true };
      },
      async saveManualReview(r) {
        if (!hasPermission(currentUser, "content")) return { ok: false, error: "You don't have permission to manage reviews." };
        if (sb) {
          const { error } = await db.saveManualReview(sb, r);
          if (error) return { ok: false, error: error.message };
        }
        setState((s) => ({
          ...s,
          manualReviews: s.manualReviews.some((m) => m.id === r.id)
            ? s.manualReviews.map((m) => (m.id === r.id ? r : m))
            : [r, ...s.manualReviews],
        }));
        return { ok: true };
      },
      async deleteManualReview(id) {
        if (!hasPermission(currentUser, "content")) return { ok: false, error: "You don't have permission to manage reviews." };
        if (sb) {
          const { error } = await db.deleteManualReview(sb, id);
          if (error) return { ok: false, error: error.message };
        }
        setState((s) => ({ ...s, manualReviews: s.manualReviews.filter((m) => m.id !== id) }));
        return { ok: true };
      },

      // ── unread announcements ──
      unreadAnnouncements: (() => {
        if (!currentUser || currentUser.isAdmin) return 0;
        const seen = annSeen && annSeen.userId === currentUser.id ? annSeen.at : null;
        return state.announcements.filter(
          (a) =>
            a.published &&
            (a.targetRole === "all" || a.targetRole === currentUser.role) &&
            (!seen || a.createdAt > seen),
        ).length;
      })(),
      announcementsSeenAt: currentUser && annSeen?.userId === currentUser.id ? annSeen.at : null,
      markAnnouncementsSeen() {
        if (!currentUser) return;
        const at = new Date().toISOString();
        setAnnSeen({ userId: currentUser.id, at });
        try {
          localStorage.setItem(annSeenKey(currentUser.id), at);
        } catch {
          /* private mode */
        }
        // Best effort: without the 2026-12-11 table the browser copy above still works.
        if (sb) fire(db.markAnnouncementsSeen(sb, currentUser.id, at), true);
      },
      async ensureTeamPhotos() {
        // Idempotent: once any member carries a resolved photo (string or null)
        // rather than undefined, the fetch has already happened.
        if (!sb) return;
        if (state.teamMembers.length === 0) return;
        if (state.teamMembers.every((m) => m.photoUrl !== undefined)) return;
        // One download at a time. This function is rebuilt on every store change, so
        // the effects that call it run again while the first read (megabytes on this
        // project) is still on its way, and each run started another one.
        if (teamPhotosLoad.current) return teamPhotosLoad.current;
        const load = (async () => {
          try {
            const photos = await db.fetchTeamPhotos(sb);
            setState((s2) => ({
              ...s2,
              teamMembers: s2.teamMembers.map((m) => ({ ...m, photoUrl: photos[m.id] ?? null })),
            }));
          } catch (e) {
            console.error("[supabase]", e);
          } finally {
            teamPhotosLoad.current = null;
          }
        })();
        teamPhotosLoad.current = load;
        return load;
      },
      async videoNotesUrl(videoId) {
        // Already present (mock mode, or an admin who just uploaded in-session).
        const known = getVideoById(videoId)?.video.notesPdfUrl;
        if (known !== undefined) return known;
        if (!sb) return null;
        try {
          return await db.fetchVideoNotesUrl(sb, videoId);
        } catch (e) {
          console.error("[supabase]", e);
          return null;
        }
      },
      addNote(videoId, text) {
        if (!currentUser || !text.trim()) return;
        const note: Note = {
          id: uid("note"),
          userId: currentUser.id,
          videoId,
          text: text.trim(),
          createdAt: new Date().toISOString(),
        };
        setState((s) => ({ ...s, notes: [note, ...s.notes] }));
        if (sb) fire(db.insertNote(sb, note));
      },
      deleteNote(noteId) {
        setState((s) => ({ ...s, notes: s.notes.filter((n) => n.id !== noteId) }));
        if (sb) fire(db.deleteNote(sb, noteId));
      },

      // ── community ──
      postMessage(text) {
        if (!currentUser || !text.trim()) return;
        const post: CommunityPost = {
          id: uid("p"),
          userId: currentUser.id,
          userName: currentUser.name,
          userRole: currentUser.isAdmin ? "admin" : (currentUser.role ?? "student"),
          text: text.trim(),
          createdAt: new Date().toISOString(),
          likedBy: [],
        };
        setState((s) => ({ ...s, community: [post, ...s.community] }));
        if (sb) fire(db.insertPost(sb, post));
      },
      editMessage(id, text) {
        setState((s) => ({
          ...s,
          community: s.community.map((p) =>
            p.id === id ? { ...p, text: text.trim(), editedAt: new Date().toISOString() } : p,
          ),
        }));
        if (sb) fire(db.updatePost(sb, id, text.trim()));
      },
      deleteMessage(id) {
        setState((s) => ({ ...s, community: s.community.filter((p) => p.id !== id) }));
        if (sb) fire(db.deletePost(sb, id));
      },
      toggleLike(id) {
        if (!currentUser) return;
        const post = state.community.find((p) => p.id === id);
        const liked = post ? post.likedBy.includes(currentUser.id) : false;
        setState((s) => ({
          ...s,
          community: s.community.map((p) =>
            p.id === id
              ? {
                  ...p,
                  likedBy: liked
                    ? p.likedBy.filter((x) => x !== currentUser.id)
                    : [...p.likedBy, currentUser.id],
                }
              : p,
          ),
        }));
        if (sb) fire(db.setLike(sb, id, currentUser.id, !liked));
      },

      // ── discussion board: threaded comments ──
      commentsFor(postId) {
        return state.comments
          .filter((c) => c.postId === postId)
          .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
      },
      addComment(postId, text, parentId, mentionIds) {
        if (!currentUser || !text.trim()) return;
        const id = uid("cm");
        const createdAt = new Date().toISOString();
        const mentions = (mentionIds ?? []).filter((m) => m && m !== currentUser.id);
        const comment: PostComment = {
          id,
          postId,
          parentId: parentId ?? null,
          userId: currentUser.id,
          userName: currentUser.name,
          userRole: currentUser.isAdmin ? "admin" : (currentUser.role ?? "student"),
          text: text.trim(),
          mentions,
          createdAt,
          likedBy: [],
        };
        // Notification recipients — an @mention wins over a plain reply for the same person.
        const recipients = new Map<string, NotificationType>();
        for (const m of mentions) recipients.set(m, "mention");
        if (parentId) {
          const parent = state.comments.find((c) => c.id === parentId);
          if (parent && parent.userId !== currentUser.id && !recipients.has(parent.userId))
            recipients.set(parent.userId, "reply");
        } else {
          const post = state.community.find((p) => p.id === postId);
          if (post && post.userId !== currentUser.id && !recipients.has(post.userId))
            recipients.set(post.userId, "reply");
        }
        const preview = text.trim().slice(0, 120);
        const notifs: AppNotification[] = [...recipients.entries()].map(([rid, type]) => ({
          id: uid("nt"),
          userId: rid,
          type,
          actorId: currentUser.id,
          actorName: currentUser.name,
          postId,
          commentId: id,
          preview,
          read: false,
          createdAt,
        }));
        setState((s) => ({
          ...s,
          comments: [...s.comments, comment],
          notifications: [...notifs, ...s.notifications],
        }));
        if (sb) {
          fire(db.insertComment(sb, comment));
          for (const n of notifs) fire(db.insertNotification(sb, n));
        }
      },
      editComment(id, text) {
        if (!text.trim()) return;
        setState((s) => ({
          ...s,
          comments: s.comments.map((c) =>
            c.id === id ? { ...c, text: text.trim(), editedAt: new Date().toISOString() } : c,
          ),
        }));
        if (sb) fire(db.updateComment(sb, id, text.trim()));
      },
      deleteComment(id) {
        // remove the comment and any direct replies to it
        setState((s) => ({ ...s, comments: s.comments.filter((c) => c.id !== id && c.parentId !== id) }));
        if (sb) fire(db.deleteComment(sb, id));
      },
      toggleCommentLike(id) {
        if (!currentUser) return;
        const c = state.comments.find((x) => x.id === id);
        const liked = c ? c.likedBy.includes(currentUser.id) : false;
        setState((s) => ({
          ...s,
          comments: s.comments.map((x) =>
            x.id === id
              ? {
                  ...x,
                  likedBy: liked
                    ? x.likedBy.filter((u) => u !== currentUser.id)
                    : [...x.likedBy, currentUser.id],
                }
              : x,
          ),
        }));
        if (sb) fire(db.setCommentLike(sb, id, currentUser.id, !liked));
      },

      // ── per-video discussion (YouTube-style comments under a topic video) ──
      async loadVideoComments(videoId) {
        if (!sb) return; // the local demo already holds every comment
        const started = Date.now();
        const list = await db.fetchVideoComments(sb, videoId);
        if (!list) return; // the read failed: keep what is on screen
        const fetched = new Set(list.map((c) => c.id));
        setState((s) => ({
          ...s,
          videoComments: [
            // Other videos' threads stay as they are. Of this one's, keep only a
            // comment posted while the read was in flight: it may not be in it yet.
            ...s.videoComments.filter(
              (c) => c.videoId !== videoId || (!fetched.has(c.id) && Date.parse(c.createdAt) >= started - 5_000),
            ),
            ...list,
          ],
        }));
      },
      async countVideoComments(userId) {
        if (!sb) return state.videoComments.filter((c) => c.userId === userId).length;
        return db.countVideoComments(sb, userId);
      },
      videoCommentsFor(videoId) {
        // A copy, so a caller can never reorder the shared index.
        return (commentsByVideo.get(videoId) ?? []).slice();
      },
      addVideoComment(videoId, courseId, text, parentId, mentionIds) {
        if (!currentUser || !text.trim()) return;
        const id = uid("vc");
        const createdAt = new Date().toISOString();
        const mentions = (mentionIds ?? []).filter((m) => m && m !== currentUser.id);
        const comment: VideoComment = {
          id,
          videoId,
          courseId,
          parentId: parentId ?? null,
          userId: currentUser.id,
          userName: currentUser.name,
          userRole: currentUser.isAdmin ? "admin" : (currentUser.role ?? "student"),
          text: text.trim(),
          mentions,
          createdAt,
          likedBy: [],
        };
        // Notification recipients — an @mention wins over a plain reply for the same person.
        const recipients = new Map<string, NotificationType>();
        for (const m of mentions) recipients.set(m, "mention");
        if (parentId) {
          const parent = state.videoComments.find((c) => c.id === parentId);
          if (parent && parent.userId !== currentUser.id && !recipients.has(parent.userId))
            recipients.set(parent.userId, "reply");
        }
        const preview = text.trim().slice(0, 120);
        const notifs: AppNotification[] = [...recipients.entries()].map(([rid, type]) => ({
          id: uid("nt"),
          userId: rid,
          type,
          actorId: currentUser.id,
          actorName: currentUser.name,
          videoId,
          courseId,
          commentId: id,
          preview,
          read: false,
          createdAt,
        }));
        setState((s) => ({
          ...s,
          videoComments: [...s.videoComments, comment],
          notifications: [...notifs, ...s.notifications],
        }));
        if (sb) {
          fire(db.insertVideoComment(sb, comment));
          for (const n of notifs) fire(db.insertNotification(sb, n));
        }
      },
      editVideoComment(id, text, mentionIds) {
        const existing = state.videoComments.find((c) => c.id === id);
        if (!text.trim() || !existing) return;
        // Someone tagged for the first time in an edit gets the same notification as a
        // fresh tag. Only when the author edits: an admin fixing a comment tags no one.
        const added =
          currentUser && existing.userId === currentUser.id
            ? (mentionIds ?? []).filter((m) => m && m !== currentUser.id && !existing.mentions.includes(m))
            : [];
        const mentions = [...existing.mentions, ...added];
        const createdAt = new Date().toISOString();
        const notifs: AppNotification[] = added.map((rid) => ({
          id: uid("nt"),
          userId: rid,
          type: "mention",
          actorId: currentUser!.id,
          actorName: currentUser!.name,
          videoId: existing.videoId,
          courseId: existing.courseId,
          commentId: id,
          preview: text.trim().slice(0, 120),
          read: false,
          createdAt,
        }));
        setState((s) => ({
          ...s,
          videoComments: s.videoComments.map((c) =>
            c.id === id ? { ...c, text: text.trim(), mentions, editedAt: createdAt } : c,
          ),
          notifications: [...notifs, ...s.notifications],
        }));
        if (sb) {
          fire(db.updateVideoComment(sb, id, text.trim(), mentions));
          for (const n of notifs) fire(db.insertNotification(sb, n));
        }
      },
      deleteVideoComment(id) {
        // remove the comment and any direct replies to it
        setState((s) => ({ ...s, videoComments: s.videoComments.filter((c) => c.id !== id && c.parentId !== id) }));
        if (sb) fire(db.deleteVideoComment(sb, id));
      },
      toggleVideoCommentLike(id) {
        if (!currentUser) return;
        const c = state.videoComments.find((x) => x.id === id);
        const liked = c ? c.likedBy.includes(currentUser.id) : false;
        setState((s) => ({
          ...s,
          videoComments: s.videoComments.map((x) =>
            x.id === id
              ? {
                  ...x,
                  likedBy: liked
                    ? x.likedBy.filter((u) => u !== currentUser.id)
                    : [...x.likedBy, currentUser.id],
                }
              : x,
          ),
        }));
        if (sb) fire(db.setVideoCommentLike(sb, id, currentUser.id, !liked));
      },

      // ── notifications ──
      markNotificationRead(id) {
        setState((s) => ({
          ...s,
          notifications: s.notifications.map((n) => (n.id === id ? { ...n, read: true } : n)),
        }));
        if (sb) fire(db.markNotificationRead(sb, id));
      },
      markAllNotificationsRead() {
        if (!currentUser) return;
        setState((s) => ({
          ...s,
          notifications: s.notifications.map((n) =>
            n.userId === currentUser.id ? { ...n, read: true } : n,
          ),
        }));
        if (sb) fire(db.markAllNotificationsRead(sb, currentUser.id));
      },

      // ── profile (self-service account editing) ──
      updateProfileInfo(patch) {
        if (!currentUser) return;
        patchUser(currentUser.id, (u) => ({ ...u, ...patch }));
        if (sb) {
          const p: Record<string, unknown> = {};
          if (patch.name !== undefined) p.name = patch.name;
          if (patch.username !== undefined) p.username = patch.username ?? null;
          if (patch.headline !== undefined) p.headline = patch.headline ?? null;
          if (patch.bio !== undefined) p.bio = patch.bio ?? null;
          if (patch.age !== undefined) p.age = patch.age ?? null;
          if (patch.gender !== undefined) p.gender = patch.gender ?? null;
          if (patch.company !== undefined) p.company = patch.company ?? null;
          if (patch.region !== undefined) p.region = patch.region ?? null;
          if (patch.phone !== undefined) p.phone = patch.phone ?? null;
          if (patch.nationality !== undefined) p.nationality = patch.nationality ?? null;
          if (patch.avatarUrl !== undefined) p.avatar_url = patch.avatarUrl ?? null;
          if (Object.keys(p).length) fire(db.updateProfile(sb, currentUser.id, p));
        }
      },

      // ── sessions ──
      toggleAttendance(sessionId) {
        if (!currentUser) return;
        const sess = state.sessions.find((x) => x.id === sessionId);
        const attending = sess ? sess.attendeeIds.includes(currentUser.id) : false;
        setState((s) => ({
          ...s,
          sessions: s.sessions.map((x) =>
            x.id === sessionId
              ? {
                  ...x,
                  attendeeIds: attending
                    ? x.attendeeIds.filter((u) => u !== currentUser.id)
                    : [...x.attendeeIds, currentUser.id],
                }
              : x,
          ),
        }));
        if (sb) fire(db.setAttendance(sb, sessionId, currentUser.id, !attending));
      },

      // ── admin: courses ──
      async saveCourse(course) {
        if (!hasPermission(currentUser, "content")) return { ok: false, error: "You don't have permission to edit topics." };
        // Sub-admins (admins limited by a permission set) can't publish directly —
        // their topic is sent to the owner for approval. An owner publishing a topic
        // that was waiting for approval has approved it, so it leaves the queue.
        const sub = !!currentUser?.isAdmin && !isOwner(currentUser);
        const finalCourse: Course = sub
          ? { ...course, published: false, pendingApproval: true, submittedBy: currentUser!.id }
          : { ...course, pendingApproval: course.published ? false : (course.pendingApproval ?? false) };
        // Not optimistic: a topic is many rows, and the editor must not close on a
        // save that did not happen (the draft would be lost with it).
        if (sb) {
          try {
            await db.saveCourse(sb, finalCourse);
          } catch (e) {
            console.error("[supabase] saveCourse", e);
            return { ok: false, error: e instanceof Error ? e.message : "The database did not accept it." };
          }
        }
        setState((s) => ({
          ...s,
          courses: s.courses.some((c) => c.id === finalCourse.id)
            ? s.courses.map((c) => (c.id === finalCourse.id ? finalCourse : c))
            : [finalCourse, ...s.courses],
        }));
        return { ok: true };
      },
      deleteCourse(courseId) {
        if (!isOwner(currentUser)) return; // owner-only: sub-admins can't delete topics
        setState((s) => ({ ...s, courses: s.courses.filter((c) => c.id !== courseId) }));
        if (sb) fire(db.deleteCourse(sb, courseId));
      },
      togglePublish(courseId) {
        if (!isOwner(currentUser)) return; // publishing is owner-only (sub-admins go via approval)
        const c = getCourse(courseId);
        if (!c) return;
        const after = { published: !c.published };
        setState((s) => ({ ...s, courses: s.courses.map((x) => (x.id === courseId ? { ...x, ...after } : x)) }));
        if (sb) adminCourseAction(c, c.published ? "unpublish" : "publish", after);
      },
      toggleTrending(courseId) {
        if (!isOwner(currentUser)) return;
        const c = getCourse(courseId);
        if (!c) return;
        const after = { trending: !c.trending };
        setState((s) => ({ ...s, courses: s.courses.map((x) => (x.id === courseId ? { ...x, ...after } : x)) }));
        if (sb) adminCourseAction(c, c.trending ? "unfeature" : "feature", after);
      },
      approveCourse(courseId) {
        const c = getCourse(courseId);
        if (!isOwner(currentUser) || !c) return;
        const after = { published: true, pendingApproval: false };
        setState((s) => ({ ...s, courses: s.courses.map((x) => (x.id === courseId ? { ...x, ...after } : x)) }));
        if (sb) adminCourseAction(c, "approve", after);
      },
      rejectCourse(courseId) {
        const c = getCourse(courseId);
        if (!isOwner(currentUser) || !c) return;
        const after = { published: false, pendingApproval: false };
        setState((s) => ({ ...s, courses: s.courses.map((x) => (x.id === courseId ? { ...x, ...after } : x)) }));
        if (sb) adminCourseAction(c, "reject", after);
      },
      saveQuestion(courseId, assignmentId, question) {
        if (!hasPermission(currentUser, "content")) return;
        setState((s) => ({
          ...s,
          courses: s.courses.map((c) =>
            c.id !== courseId
              ? c
              : {
                  ...c,
                  assignments: c.assignments.map((a) =>
                    a.id !== assignmentId
                      ? a
                      : {
                          ...a,
                          questions: a.questions.some((q) => q.id === question.id)
                            ? a.questions.map((q) => (q.id === question.id ? question : q))
                            : [...a.questions, question],
                        },
                  ),
                },
          ),
        }));
        if (sb) fire(db.saveQuestion(sb, assignmentId, question));
      },
      deleteQuestion(courseId, assignmentId, questionId) {
        if (!hasPermission(currentUser, "content")) return;
        setState((s) => ({
          ...s,
          courses: s.courses.map((c) =>
            c.id !== courseId
              ? c
              : {
                  ...c,
                  assignments: c.assignments.map((a) =>
                    a.id !== assignmentId
                      ? a
                      : { ...a, questions: a.questions.filter((q) => q.id !== questionId) },
                  ),
                },
          ),
        }));
        if (sb) fire(db.deleteQuestion(sb, questionId));
      },

      // ── admin: tips / tracks / sessions / users ──
      saveTip(tip) {
        if (!hasPermission(currentUser, "content")) return;
        setState((s) => ({
          ...s,
          tips: s.tips.some((t) => t.id === tip.id)
            ? s.tips.map((t) => (t.id === tip.id ? tip : t))
            : [...s.tips, tip],
        }));
        if (sb) fire(db.saveTip(sb, tip));
      },
      deleteTip(tipId) {
        if (!hasPermission(currentUser, "content")) return;
        setState((s) => ({ ...s, tips: s.tips.filter((t) => t.id !== tipId) }));
        if (sb) fire(db.deleteTip(sb, tipId));
      },
      addTrack(label) {
        const id = label.trim().toLowerCase().replace(/\s+/g, "_");
        const track = { id, label: label.trim() };
        setState((s) => (s.tracks.some((t) => t.id === id) ? s : { ...s, tracks: [...s.tracks, track] }));
        if (sb) fire(db.addTrack(sb, track));
        return id;
      },
      saveSession(sess) {
        if (!hasPermission(currentUser, "sessions")) return;
        setState((s) => ({
          ...s,
          sessions: s.sessions.some((x) => x.id === sess.id)
            ? s.sessions.map((x) => (x.id === sess.id ? sess : x))
            : [sess, ...s.sessions],
        }));
        if (sb) fire(db.saveSession(sb, sess));
      },
      deleteSession(id) {
        if (!hasPermission(currentUser, "sessions")) return;
        setState((s) => ({ ...s, sessions: s.sessions.filter((x) => x.id !== id) }));
        if (sb) fire(db.deleteSession(sb, id));
      },
      // Local-only sync after the broadcast route recorded delivery server-side.
      markSessionNotified(id, notifiedAt, notifiedUserIds) {
        setState((s) => ({
          ...s,
          sessions: s.sessions.map((x) => (x.id === id ? { ...x, notifiedAt, notifiedUserIds } : x)),
        }));
      },
      async setBanned(userId, banned) {
        if (!isOwner(currentUser)) return { ok: false, error: "Only the owner can do that." };
        const prev = state.users.find((u) => u.id === userId);
        patchUser(userId, (u) => ({ ...u, banned }));
        if (!realMode) return { ok: true };
        const r = await adminUserAction({ action: "ban", userId, banned });
        if (!r.ok && prev) patchUser(userId, () => prev); // roll back on server failure
        return r;
      },
      async deleteUser(userId) {
        if (!isOwner(currentUser)) return { ok: false, error: "Only the owner can do that." };
        const prev = state.users.find((u) => u.id === userId);
        setState((s) => ({ ...s, users: s.users.filter((u) => u.id !== userId) }));
        if (!realMode) return { ok: true };
        const r = await adminUserAction({ action: "delete", userId });
        if (!r.ok && prev) setState((s) => (s.users.some((u) => u.id === userId) ? s : { ...s, users: [...s.users, prev] }));
        return r;
      },
      async setSubAdmin(userId, permissions) {
        if (!isOwner(currentUser)) return { ok: false, error: "Only the owner can do that." };
        const prev = state.users.find((u) => u.id === userId);
        patchUser(userId, (u) => ({ ...u, isAdmin: true, permissions }));
        if (!realMode) return { ok: true };
        const r = await adminUserAction({ action: "grant", userId, permissions });
        if (!r.ok && prev) patchUser(userId, () => prev);
        return r;
      },
      async revokeAdmin(userId) {
        if (!isOwner(currentUser)) return { ok: false, error: "Only the owner can do that." };
        const prev = state.users.find((u) => u.id === userId);
        patchUser(userId, (u) => ({ ...u, isAdmin: false, permissions: null }));
        if (!realMode) return { ok: true };
        const r = await adminUserAction({ action: "revoke", userId });
        if (!r.ok && prev) patchUser(userId, () => prev);
        return r;
      },

      // ── admin: coupons ──
      saveCoupon(coupon) {
        if (!isOwner(currentUser)) return;
        const c: Coupon = { ...coupon, code: normalizeCode(coupon.code) };
        setState((s) => ({
          ...s,
          coupons: s.coupons.some((x) => x.code === c.code)
            ? s.coupons.map((x) => (x.code === c.code ? c : x))
            : [c, ...s.coupons],
        }));
        if (sb) fire(db.saveCoupon(sb, c));
      },
      deleteCoupon(code) {
        if (!isOwner(currentUser)) return;
        const c = normalizeCode(code);
        setState((s) => ({ ...s, coupons: s.coupons.filter((x) => x.code !== c) }));
        if (sb) fire(db.deleteCoupon(sb, c));
      },
      getCoupon(code) {
        const c = normalizeCode(code);
        return state.coupons.find((x) => x.code === c);
      },

      // ── payments: owner refund + admin retry (server enforces auth too) ──
      async refundPayment(paymentId) {
        if (!isOwner(currentUser)) return { ok: false, error: "Owner access required." };
        try {
          const res = await fetch("/api/payments/razorpay/refund", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ paymentId }),
          });
          const r = await res.json();
          if (!r.ok) return { ok: false, error: r.error ?? "Refund failed." };
          setState((s) => ({
            ...s,
            payments: s.payments.map((p) =>
              p.id === paymentId ? { ...p, status: "refunded", refundedAt: new Date().toISOString() } : p,
            ),
          }));
          return { ok: true };
        } catch {
          return { ok: false, error: "Refund request failed." };
        }
      },
      async retryGrant(paymentId) {
        if (!currentUser?.isAdmin) return { ok: false, error: "Admin access required." };
        try {
          const res = await fetch("/api/payments/razorpay/retry-grant", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ paymentId }),
          });
          const r = await res.json();
          if (!r.ok) return { ok: false, error: r.error ?? "Retry failed." };
          setState((s) => ({
            ...s,
            payments: s.payments.map((p) => (p.id === paymentId ? { ...p, grantStatus: "granted" } : p)),
          }));
          return { ok: true };
        } catch {
          return { ok: false, error: "Retry request failed." };
        }
      },
      async refreshPayments() {
        if (!currentUser?.isAdmin || !sb) return;
        try {
          const payments = await db.fetchPayments(sb);
          setState((s) => ({ ...s, payments }));
        } catch (e) {
          console.error("[supabase] refreshPayments", e);
        }
      },
      savePricing(tiers) {
        if (!isOwner(currentUser)) return;
        setState((s) => ({ ...s, pricing: tiers }));
        if (sb) {
          fire(db.savePricing(sb, tiers));
          fire(db.saveUpgradeInfoFlag(sb, tiers.showUpgradeInfo !== false), true); // optional column, best effort
        }
      },
      async saveFreeMode(on) {
        if (!isOwner(currentUser)) return { ok: false, error: "Only the owner can change this." };
        if (sb) {
          const { data, error } = await db.saveFreeMode(sb, on);
          if (error || !data?.length) {
            console.error("[supabase] saveFreeMode", error);
            return {
              ok: false,
              error: /free_mode/.test(error?.message ?? "")
                ? "Run supabase/migrations/2026-12-25-beta-free-mode.sql in the Supabase SQL editor first, then try again."
                : "Couldn't save. Please try again.",
            };
          }
        }
        setState((s) => ({ ...s, pricing: { ...s.pricing, freeMode: on } }));
        return { ok: true };
      },

      // ── admin: homepage CMS / team / books ──
      async saveSiteContent(content) {
        if (!hasPermission(currentUser, "homepage"))
          return { ok: false, error: "You don't have permission to edit the homepage." };
        setState((s) => ({ ...s, siteContent: content }));
        if (sb) {
          const { error } = await db.saveSiteContent(sb, content);
          if (error) {
            console.error("[supabase] saveSiteContent", error);
            return { ok: false, error: error.message };
          }
        }
        return { ok: true };
      },
      saveTeamMember(member) {
        if (!hasPermission(currentUser, "team")) return;
        setState((s) => ({
          ...s,
          teamMembers: s.teamMembers.some((m) => m.id === member.id)
            ? s.teamMembers.map((m) => (m.id === member.id ? member : m))
            : [...s.teamMembers, member],
        }));
        if (sb) fire(db.saveTeamMember(sb, member));
      },
      deleteTeamMember(id) {
        if (!hasPermission(currentUser, "team")) return;
        setState((s) => ({ ...s, teamMembers: s.teamMembers.filter((m) => m.id !== id) }));
        if (sb) fire(db.deleteTeamMember(sb, id));
      },
      saveBook(book) {
        if (!hasPermission(currentUser, "homepage")) return;
        setState((s) => ({
          ...s,
          books: s.books.some((b) => b.id === book.id)
            ? s.books.map((b) => (b.id === book.id ? book : b))
            : [...s.books, book],
        }));
        if (sb) fire(db.saveBook(sb, book));
      },
      deleteBook(id) {
        if (!hasPermission(currentUser, "homepage")) return;
        setState((s) => ({ ...s, books: s.books.filter((b) => b.id !== id) }));
        if (sb) fire(db.deleteBook(sb, id));
      },

      // ── admin: articles ──
      saveArticle(article) {
        if (!hasPermission(currentUser, "articles")) return;
        setState((s) => ({
          ...s,
          articles: s.articles.some((a) => a.id === article.id)
            ? s.articles.map((a) => (a.id === article.id ? article : a))
            : [article, ...s.articles],
        }));
        if (sb) {
          fire(db.saveArticle(sb, article));
          fire(db.setArticleArchived(sb, article.id, article.archived ?? false), true); // optional column, best effort
        }
      },
      deleteArticle(id) {
        if (!hasPermission(currentUser, "articles")) return;
        setState((s) => ({ ...s, articles: s.articles.filter((a) => a.id !== id) }));
        if (sb) fire(db.deleteArticle(sb, id));
      },

      // ── admin: announcements ──
      async saveAnnouncement(a) {
        if (!hasPermission(currentUser, "announcements")) return { ok: false };
        setState((s) => ({
          ...s,
          announcements: s.announcements.some((x) => x.id === a.id)
            ? s.announcements.map((x) => (x.id === a.id ? a : x))
            : [a, ...s.announcements],
        }));
        if (!sb) return { ok: true };
        try {
          const { error } = await db.saveAnnouncement(sb, a);
          if (error) throw error;
          return { ok: true };
        } catch (e) {
          console.error("[supabase] saveAnnouncement", e);
          setSaveError(SAVE_ERROR);
          return { ok: false };
        }
      },
      deleteAnnouncement(id) {
        if (!hasPermission(currentUser, "announcements")) return;
        setState((s) => ({ ...s, announcements: s.announcements.filter((a) => a.id !== id) }));
        if (sb) fire(db.deleteAnnouncement(sb, id));
      },
      // Local-only sync after the broadcast route recorded delivery server-side.
      markAnnouncementNotified(id, notifiedAt, notifiedUserIds) {
        setState((s) => ({
          ...s,
          announcements: s.announcements.map((a) => (a.id === id ? { ...a, notifiedAt, notifiedUserIds } : a)),
        }));
      },

      // ── admin: FAQ + privacy (gated under the "homepage" site-content permission) ──
      saveIdea(idea) {
        if (!hasPermission(currentUser, "content")) return;
        setState((s) => ({
          ...s,
          ideas: s.ideas.some((x) => x.id === idea.id) ? s.ideas.map((x) => (x.id === idea.id ? idea : x)) : [...s.ideas, idea],
        }));
        if (sb) fire(db.saveIdea(sb, idea));
      },
      deleteIdea(id) {
        if (!hasPermission(currentUser, "content")) return;
        setState((s) => ({ ...s, ideas: s.ideas.filter((x) => x.id !== id) }));
        if (sb) fire(db.deleteIdea(sb, id));
      },
      saveFaq(f) {
        if (!hasPermission(currentUser, "homepage")) return;
        setState((s) => ({
          ...s,
          faqs: (s.faqs.some((x) => x.id === f.id)
            ? s.faqs.map((x) => (x.id === f.id ? f : x))
            : [...s.faqs, f]
          ).sort((a, b) => (a.order !== b.order ? a.order - b.order : a.createdAt < b.createdAt ? -1 : 1)),
        }));
        if (sb) fire(db.saveFaq(sb, f));
      },
      deleteFaq(id) {
        if (!hasPermission(currentUser, "homepage")) return;
        setState((s) => ({ ...s, faqs: s.faqs.filter((f) => f.id !== id) }));
        if (sb) fire(db.deleteFaq(sb, id));
      },
      savePrivacyPolicy(text) {
        if (!hasPermission(currentUser, "homepage")) return;
        setState((s) => ({ ...s, privacyPolicy: text }));
        if (sb) fire(db.savePrivacyPolicy(sb, text));
      },

      // ── lookups ──
      getCourse,
      getCourseBySlug,
      getVideoById,
      resetDemo() {
        if (realMode) return;
        try {
          localStorage.removeItem(STORAGE_KEY);
        } catch {
          /* ignore */
        }
        setState(seedState());
      },
    };
  }, [
    state,
    hydrated,
    fresh,
    saveError,
    courses,
    courseIdx,
    userById,
    completedVideos,
    enrolledPairs,
    submissionsByPair,
    ratingByPair,
    commentsByVideo,
    progressByCourse,
    progressRow,
    annSeen,
  ]);

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const ctx = React.useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used within <AppProvider>");
  return ctx;
}
