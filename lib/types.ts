// ─────────────────────────────────────────────────────────────
// Leap Coach — domain model
// These types mirror the (future) Supabase schema 1:1 so the mock
// data layer can be swapped for real queries with minimal changes.
// ─────────────────────────────────────────────────────────────

export type Role = "student" | "professional" | "entrepreneur";
export type Gender = "male" | "female" | "non_binary" | "prefer_not";

// Sub-admin permissions. A user with isAdmin=true and NO `permissions` array is the
// full owner; a sub-admin has isAdmin=true and is limited to the listed permissions.
export type Permission =
  | "content"
  | "team"
  | "homepage"
  | "sessions"
  | "discussion" // legacy: the global Discussion board was removed; kept so old sub-admin records still type-check
  | "articles"
  | "announcements"
  | "payments";

export const PERMISSIONS: { id: Permission; label: string; hint: string }[] = [
  { id: "content", label: "Coaching topics", hint: "Create and edit topics, questions and workbooks (publishing needs owner approval)" },
  { id: "articles", label: "Articles", hint: "Write and publish articles shown to learners" },
  { id: "announcements", label: "Announcements", hint: "Post announcements broadcast to all learners" },
  { id: "team", label: "Team", hint: "Manage team members" },
  { id: "homepage", label: "Homepage", hint: "Edit the public homepage" },
  { id: "sessions", label: "Live sessions", hint: "Schedule and manage sessions" },
  { id: "payments", label: "Payments and subscriptions", hint: "View payments, revenue and subscriptions; retry failed grants (refunds and pricing stay owner-only)" },
];

type AdminLike = { isAdmin?: boolean; permissions?: Permission[] | null } | null | undefined;

/** The full owner: an admin with no restricted permission set. */
export function isOwner(u: AdminLike): boolean {
  return !!u?.isAdmin && u.permissions == null;
}

/** Whether an admin/sub-admin may perform an action. Owners can do everything. */
export function hasPermission(u: AdminLike, p: Permission): boolean {
  if (!u?.isAdmin) return false;
  if (u.permissions == null) return true; // owner
  return u.permissions.includes(p);
}

export const ROLES: { id: Role; label: string; tagline: string; icon: string }[] = [
  { id: "student", label: "Student", tagline: "Academic skill building, exam prep and career readiness", icon: "GraduationCap" },
  { id: "professional", label: "Professional", tagline: "Leadership, negotiation, strategy and executive skills", icon: "Briefcase" },
  { id: "entrepreneur", label: "Entrepreneur / CXO", tagline: "Business strategy, growth, fundraising and scaling", icon: "Rocket" },
];

// Admin-extensible leadership tracks (course filter categories)
export interface LeadershipTrack {
  id: string;
  label: string;
}

export const DEFAULT_TRACKS: LeadershipTrack[] = [
  { id: "leading_self", label: "Leading Self" },
  { id: "leading_people", label: "Leading People" },
  { id: "leading_upwards", label: "Leading Upwards" },
  { id: "leading_peers", label: "Leading Peers" },
  { id: "leading_cultures", label: "Leading Cultures" },
  { id: "leading_organizations", label: "Leading Organizations" },
];

// Learning-credit tiers (credits → tag)
export interface CreditTier {
  min: number;
  label: string;
  color: "neutral" | "navy" | "gold" | "success";
}

// Badge tiers by total learning credits (each completed topic is worth up to 100).
//   Aspirant 0–500 · Learner 501–1000 · Advanced 1001–1999 · Star ≥ 2000
export const CREDIT_TIERS: CreditTier[] = [
  { min: 0, label: "Aspirant", color: "neutral" },
  { min: 501, label: "Learner", color: "navy" },
  { min: 1001, label: "Advanced", color: "gold" },
  { min: 2000, label: "Star", color: "success" },
];

export function tierForCredits(credits: number): CreditTier {
  return [...CREDIT_TIERS].reverse().find((t) => credits >= t.min) ?? CREDIT_TIERS[0];
}

export type SubscriptionPlan = "none" | "all_access" | "per_course";

// Category-bundle pricing (INR), admin-editable. Price is by the COUNT of
// categories chosen: 1 → cat1, 2 → cat2, 3 → cat3 (= all-access).
export interface PricingTiers {
  cat1: number; // single-category pass
  cat2: number; // any two categories
  cat3: number; // all three categories (all-access)
  perTopicFrom: number; // "starting from" price shown on the per-topic plan
  showUpgradeInfo?: boolean; // admin: show learners the "why this price?" explainer on the upgrade card
  freeMode?: boolean; // admin: beta switch. Every topic is free and no price or plan is shown outside the admin panel
}

export const DEFAULT_PRICING: PricingTiers = { cat1: 6000, cat2: 10000, cat3: 17000, perTopicFrom: 999, showUpgradeInfo: true };

/** Price for a bundle given how many categories are selected. */
export function bundlePrice(tiers: PricingTiers, count: number): number {
  return count >= 3 ? tiers.cat3 : count === 2 ? tiers.cat2 : tiers.cat1;
}

/**
 * Upgrade price = pay the difference. Adding `addCount` categories to the `ownedCount`
 * already held costs the resulting tier minus what the current tier already cost.
 * A fresh buyer (ownedCount 0) just pays the full bundle for what they pick.
 * e.g. own 1 (cat1=6k) → go Max (cat3=17k) → pay 11k. Never below 0.
 */
export function upgradePrice(tiers: PricingTiers, ownedCount: number, addCount: number): number {
  const target = Math.min(3, ownedCount + addCount);
  const current = ownedCount > 0 ? bundlePrice(tiers, ownedCount) : 0;
  return Math.max(0, bundlePrice(tiers, target) - current);
}

export interface User {
  id: string;
  name: string;
  username?: string; // unique handle (@username) used in the discussion board
  email: string;
  role: Role | null; // null until profile selection
  avatarUrl?: string | null;
  age?: number;
  gender?: Gender;
  phone?: string;
  phoneVerified?: boolean;
  company?: string; // company / college
  nationality?: string;
  region?: string; // for demographics analytics
  headline?: string; // short tagline shown on the profile
  bio?: string; // longer "about me" for the public profile
  learningCredits: number; // total = sum of topicCredits (kept in sync when a topic is finalized)
  topicCredits?: Record<string, number>; // courseId -> best credit earned for that topic (0–100)
  subscriptionPlan: SubscriptionPlan;
  subscriptionValidUntil?: string | null; // all-access expiry = its purchase date + 1 year
  ownedCourseIds: string[]; // topics ever purchased à-la-carte (ownership record; access is time-boxed)
  coursePurchasedAt?: Record<string, string>; // courseId -> ISO date of the latest à-la-carte purchase (drives its 1-year expiry)
  ownedCategories?: Role[]; // category passes ever bought — unlock every topic in the category
  categoryPassAt?: Partial<Record<Role, string>>; // category -> ISO date the pass was (re)bought (drives its 1-year expiry)
  banned?: boolean;
  isAdmin?: boolean;
  permissions?: Permission[] | null; // present => sub-admin limited to these; absent => full owner
  createdAt: string;
  lastActiveAt: string;
}

// ── Plan tier shown to the user (by how many catalogs/categories they own) ──
// Free = none · Pro = 1 catalog · Pro+ = 2 · Max = all 3 (all-access).
export type PlanTier = "free" | "pro" | "proPlus" | "max";
export interface PlanInfo {
  tier: PlanTier;
  label: string; // "Free" | "Pro" | "Pro+" | "Max"
  categories: number; // 0–3 catalogs unlocked
}

export function planFor(u: Pick<User, "subscriptionPlan" | "ownedCategories"> | null | undefined): PlanInfo {
  const count = u?.subscriptionPlan === "all_access" ? 3 : new Set(u?.ownedCategories ?? []).size;
  if (count >= 3) return { tier: "max", label: "Max", categories: 3 };
  if (count === 2) return { tier: "proPlus", label: "Pro+", categories: 2 };
  if (count === 1) return { tier: "pro", label: "Pro", categories: 1 };
  return { tier: "free", label: "Free", categories: 0 };
}

// ── Profile completion (required before any purchase/upgrade) ──
// name & email are captured at signup; these are the extra fields a learner must add.
type ProfileFields = Pick<User, "age" | "gender" | "phone" | "company" | "nationality">;
export function missingProfileFields(u: ProfileFields | null | undefined): string[] {
  const missing: string[] = [];
  if (!u?.age) missing.push("Age");
  if (!u?.gender) missing.push("Gender");
  if (!u?.phone?.trim()) missing.push("Phone number");
  if (!u?.company?.trim()) missing.push("Company / college");
  if (!u?.nationality?.trim()) missing.push("Country / nationality");
  return missing;
}
export function isProfileComplete(u: ProfileFields | null | undefined): boolean {
  return missingProfileFields(u).length === 0;
}

// Discount coupon. `category` scopes eligibility: a Role limits it to that
// category's topics (+ that single-category pass); "all" applies to everything,
// including the top all-access plan.
export interface Coupon {
  code: string; // unique, stored uppercase
  discountPercent: number; // 1–100
  category: Role | "all";
  active: boolean;
  maxRedemptions: number | null; // null = unlimited
  redemptions: number;
  expiresAt: string | null; // ISO date, or null = no expiry
  createdAt: string;
}

// A recorded Razorpay payment / receipt. Written server-side only (verify route +
// webhook). grantStatus flags captured-but-not-granted payments for admin follow-up.
export type PaymentStatus = "captured" | "refunded" | "failed";
export type GrantStatus = "granted" | "grant_failed" | "pending";

export interface Payment {
  id: string; // our receipt id, rcpt_…
  userId: string;
  razorpayOrderId: string | null;
  razorpayPaymentId: string | null;
  plan: string | null; // 'course' | 'bundle' | 'all'
  courseId: string | null;
  categories: Role[];
  couponCode: string | null;
  amountInr: number;
  currency: string;
  status: PaymentStatus;
  grantStatus: GrantStatus;
  source: "verify" | "webhook";
  createdAt: string;
  refundedAt: string | null;
}

export interface Resource {
  id: string;
  title: string;
  type: "book" | "article" | "link" | "pdf" | "doc"; // pdf / doc = a file the admin uploaded
  author?: string;
  url: string;
}

export interface Video {
  id: string;
  courseId: string;
  title: string;
  order: number; // 1-based
  durationSeconds: number;
  muxPlaybackId: string; // mock for now
  audioUrl?: string | null; // set when the session is an audio recording instead of a video
  audioName?: string | null; // the uploaded audio file's name
  // undefined = not loaded yet: the bulk load leaves transcripts out, and the lesson
  // page / topic editor fetch them on demand (lib/transcripts.ts). "" = no transcript.
  transcript?: string;
  summary: string; // short summary used for AI context + roadmap
  notesPdfName?: string; // notes file name
  notesPdfUrl?: string | null; // uploaded notes (data URL or storage URL)
  resources: Resource[];
}

export type QuestionType = "mcq" | "fill_blank";

export interface Question {
  id: string;
  type: QuestionType;
  prompt: string; // for fill_blank, contains "____"
  options: string[]; // choices / word bank
  correctAnswer: string;
  explanation: string;
  /**
   * This copy carries no answer or explanation (both are "" here). Learners' copies
   * are like this since the database stopped handing answers to the browser; the
   * checkpoint is then graded on the server (app/api/leap/checkpoint).
   */
  hidden?: boolean;
}

export interface Assignment {
  id: string;
  courseId: string;
  afterVideoOrder: number; // unlocks after this video order (2, 4, 6 …)
  title: string;
  questions: Question[];
}

export interface Course {
  id: string;
  slug: string;
  title: string;
  description: string;
  category: Role; // primary category (kept for badges & analytics)
  categories?: Role[]; // all categories this topic belongs to (multi-select)
  instructorName: string;
  instructorTitle: string;
  instructorBio: string;
  instructorInitials: string;
  hashtags: string[]; // exactly 4, admin-authored
  tracks: string[]; // LeadershipTrack ids
  level: "Beginner" | "Intermediate" | "Advanced";
  rating: number; // 0–5
  ratingCount: number;
  enrolledCount: number;
  purchaseCount: number; // for admin trending tracker
  price: number; // per-course lifetime price (INR); 0 = free
  trending: boolean;
  published: boolean;
  accent: number; // 0–5, picks a brand gradient for the thumbnail
  thumbnailUrl?: string | null; // uploaded cover image (overrides the gradient)
  videoThumbnailUrl?: string | null; // one poster for every video of the topic (topic editor → Sessions)
  workbookName?: string | null; // final workbook file name (PDF/DOCX)
  workbookUrl?: string | null; // final workbook (data URL or storage URL)
  accessDurationDays?: number | null; // access expires this many days after a learner enrolls; null/0 = lifetime
  pendingApproval?: boolean; // a sub-admin submitted this; awaiting owner approval
  submittedBy?: string | null; // user id of the sub-admin who submitted it
  // ── Topic preview (the pop-up a visitor sees before enrolling) ──
  learnPoints?: string[]; // "What you'll learn", one point per line
  showToVisitors?: boolean; // listed in the public catalog for signed-out visitors (default true)
  featuredOnHome?: boolean; // shown in the home page carousel; none chosen = automatic pick
  reviewsMode?: ReviewsMode; // which reviews the preview shows (default "all")
  videos: Video[];
  assignments: Assignment[];
  createdAt: string;
}

/** Which reviews a topic's preview shows: every visible one, only featured ones, or none. */
export type ReviewsMode = "all" | "featured" | "hidden";

/** Display name of a learner path, e.g. "Entrepreneur / CXO". */
export function roleLabel(r: Role | null | undefined): string {
  if (!r) return "";
  return ROLES.find((x) => x.id === r)?.label ?? r;
}

/** Plural name of a learner path, e.g. "Entrepreneurs and CXOs". */
export function rolePlural(r: Role): string {
  return { student: "Students", professional: "Professionals", entrepreneur: "Entrepreneurs and CXOs" }[r];
}

/** All categories a topic belongs to (falls back to its primary category). */
export function courseCategories(c: Pick<Course, "category" | "categories">): Role[] {
  return c.categories && c.categories.length ? c.categories : [c.category];
}

/**
 * A topic is the learner's own when they enrolled in it, bought it à-la-carte,
 * hold a category pass that covers it, or are on the all-access plan.
 */
export function ownsTopic(
  u: Pick<User, "subscriptionPlan" | "ownedCourseIds" | "ownedCategories">,
  c: Pick<Course, "id" | "category" | "categories" | "published">,
  enrolled: boolean,
): boolean {
  return (
    enrolled ||
    u.ownedCourseIds.includes(c.id) ||
    (u.subscriptionPlan === "all_access" && c.published) ||
    courseCategories(c).some((cat) => (u.ownedCategories ?? []).includes(cat))
  );
}

export interface DailyTip {
  id: string;
  text: string;
  author: string;
  targetRole: Role | "all";
  active: boolean;
}

/** One answer to an Idea of the day's question, with the response a learner sees on picking it. */
export interface IdeaOption {
  text: string;
  good: boolean;
  feedback: string;
}

/**
 * The dashboard's Idea of the day. Admins write several; one shows each day (see
 * lib/ideas.ts): an idea pinned to today's date if there is one, otherwise the next
 * idea of the rotation.
 */
export interface DailyIdea {
  id: string;
  title: string;
  body: string;
  trackId: string | null; // leadership level, shown as a chip
  question: string;
  options: IdeaOption[];
  targetRole: Role | "all";
  showOn: string | null; // "YYYY-MM-DD" (India time) — pinned to that day; null = in the rotation
  order: number; // position in the rotation
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

/** One row of the dashboard leaderboard (a learner's public fields and rank in their track). */
export interface LeaderboardEntry {
  userId: string;
  name: string;
  username?: string;
  avatarUrl?: string | null;
  credits: number;
  rank: number; // competition ranking: equal credits share a rank
  total: number; // learners in the track
}

export interface LiveSession {
  id: string;
  title: string;
  courseTitle?: string;
  instructorName: string;
  startsAt: string; // ISO
  durationMins: number;
  meetLink: string;
  description: string;
  targetRole: Role | "all";
  attendeeIds: string[]; // users who voted to attend
  capacity: number;
  notifiedAt?: string | null; // when this session was first emailed to its audience (null = never)
  notifiedUserIds?: string[]; // profile ids already emailed — retry only targets the rest
}

export interface RecommendedResource {
  id: string;
  title: string;
  type: "book" | "article";
  author: string;
  blurb: string;
  targetRole: Role | "all";
  accent: number;
}

// ── Mutable / per-user state (would live in Supabase rows) ──

export interface Enrollment {
  userId: string;
  courseId: string;
  enrolledAt: string;
  completedAt?: string | null;
}

export interface VideoProgress {
  userId: string;
  videoId: string;
  courseId: string;
  completed: boolean;
  watchSeconds: number;
  completedAt?: string | null;
  /** Where the learner last left the video, in seconds (resume point; 0 after finishing it). */
  positionSeconds?: number | null;
  /** When they last watched it: drives "continue where you stopped" across topics. */
  lastWatchedAt?: string | null;
}

export interface QuestionFeedback {
  questionId: string;
  correct: boolean;
  explanation: string;
  /** The correct answer and the plain explanation, for the result screen of a server-graded attempt. */
  answer?: string;
  note?: string;
  // ── interactive checkpoint (hint-and-retry) metrics ──
  attempts?: number; // tries the learner used on this question (1 = solved first try)
  solved?: boolean; // got it right within the retry limit (vs. answer revealed after 4 tries)
}

export interface Submission {
  id: string;
  userId: string;
  assignmentId: string;
  courseId: string;
  answers: Record<string, string>; // questionId -> answer
  score: number; // 0–100
  passed: boolean;
  feedback: QuestionFeedback[];
  attemptNumber: number;
  submittedAt: string;
}

export interface Note {
  id: string;
  userId: string;
  videoId: string;
  text: string;
  createdAt: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  createdAt: string;
}

export interface CommunityPost {
  id: string;
  userId: string;
  userName: string;
  userRole: Role | "admin";
  text: string;
  createdAt: string;
  editedAt?: string | null;
  likedBy: string[];
}

// ── Discussion board: threaded comments / replies on a post ──
export interface PostComment {
  id: string;
  postId: string;
  parentId: string | null; // null = top-level comment; otherwise a reply to that comment
  userId: string;
  userName: string;
  userRole: Role | "admin";
  text: string;
  mentions: string[]; // user ids @mentioned in the text
  createdAt: string;
  editedAt?: string | null;
  likedBy: string[];
}

// ── Per-video discussion: YouTube-style comments under a topic video ──
// Threaded one reply level (like the old board), with @mentions + notifications.
export interface VideoComment {
  id: string;
  videoId: string;
  courseId: string; // so the bell / links can resolve the player URL
  parentId: string | null; // null = top-level comment; otherwise a reply
  userId: string;
  userName: string;
  userRole: Role | "admin";
  text: string;
  mentions: string[]; // user ids @mentioned in the text
  createdAt: string;
  editedAt?: string | null;
  likedBy: string[];
}

// ── In-app notifications (reply / @mention on a video discussion) ──
export type NotificationType = "reply" | "mention";
export interface AppNotification {
  id: string;
  userId: string; // recipient
  type: NotificationType;
  actorId: string;
  actorName: string;
  // Discussion context. videoId/courseId point at the per-video discussion (current);
  // postId is legacy (the removed global board) and kept optional for old rows.
  videoId?: string | null;
  courseId?: string | null;
  postId?: string | null;
  commentId?: string | null;
  preview: string; // short snippet of the comment text
  read: boolean;
  createdAt: string;
}

// ── Articles (written by the admin, shown to learners on /articles) ──
// An inline picture an admin drops into the article body. Referenced from `content`
// by a short [[image:id]] token so the body text stays readable (the heavy data-URL or
// external URL lives here, not inline in the editor textarea).
export interface ArticleImage {
  id: string;
  url: string; // uploaded data URL or an external image URL
  alt?: string; // optional caption / alt text
}

export interface Article {
  id: string;
  title: string;
  excerpt: string; // short teaser shown on cards (derived from content if empty)
  content: string; // plain text; blank lines = paragraphs; [[image:id]] = inline image
  coverUrl?: string | null;
  images?: ArticleImage[]; // inline images referenced from content via [[image:id]]
  authorId: string;
  authorName: string;
  published: boolean;
  archived?: boolean; // hidden from learners & the catalog, kept for the admin's records
  createdAt: string;
  updatedAt: string;
}

export type ArticleBlock =
  | { kind: "text"; text: string }
  | { kind: "image"; image: ArticleImage };

/**
 * Split an article body into ordered render blocks: text paragraphs (separated by
 * blank lines) and inline images (resolved from `images` via the [[image:id]] token).
 * Tokens whose image was removed are skipped.
 */
export function parseArticleBody(a: Article): ArticleBlock[] {
  const byId = new Map((a.images ?? []).map((im) => [im.id, im]));
  const blocks: ArticleBlock[] = [];
  for (const para of a.content.split(/\n{2,}/)) {
    const re = /\[\[image:([^\]]+)\]\]/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(para))) {
      const before = para.slice(last, m.index).trim();
      if (before) blocks.push({ kind: "text", text: before });
      const img = byId.get(m[1]);
      if (img) blocks.push({ kind: "image", image: img });
      last = m.index + m[0].length;
    }
    const rest = para.slice(last).trim();
    if (rest) blocks.push({ kind: "text", text: rest });
  }
  return blocks;
}

/** Card teaser: the explicit excerpt, or the first ~160 chars of the content (image tokens stripped). */
export function articleExcerpt(a: Article): string {
  if (a.excerpt.trim()) return a.excerpt.trim();
  const flat = a.content.replace(/\[\[image:[^\]]+\]\]/g, " ").replace(/\s+/g, " ").trim();
  return flat.length > 160 ? `${flat.slice(0, 157)}…` : flat;
}

// ── Announcements (admin broadcast → learners read on /announcements) ──
export interface Announcement {
  id: string;
  title: string;
  body: string;
  targetRole: Role | "all"; // who sees it
  pinned: boolean; // pinned ones sort to the top
  published: boolean; // drafts are admin-only
  authorId: string;
  authorName: string;
  createdAt: string;
  updatedAt: string;
  notifiedAt?: string | null; // when this announcement was first emailed to its audience (null = never)
  notifiedUserIds?: string[]; // profile ids already emailed — retry only targets the rest
}

// ── FAQ (admin-managed Q&A shown on the public /faq page) ──
/** One learner's rating of one topic. Aggregated into courses.rating by a DB trigger. */
export interface CourseRating {
  id: string;
  userId: string;
  courseId: string;
  stars: number; // 1–5
  review?: string | null;
  createdAt: string;
  updatedAt?: string | null;
  hidden?: boolean; // admin hid it from the topic preview
  featured?: boolean; // admin featured it (shown first, and on the home page)
}

/** A review the admin typed in by hand, e.g. feedback collected offline. */
export interface ManualReview {
  id: string;
  courseId: string | null; // null = a general review, shown on the home page only
  authorName: string;
  authorTitle: string; // e.g. "Product manager, Bengaluru"
  stars: number; // 1–5
  review: string;
  featured: boolean;
  hidden: boolean;
  createdAt: string;
}

/** One review as the public sees it (a learner's rating or an admin-added one). */
export interface TopicReview {
  id: string;
  source: "learner" | "manual";
  courseId: string | null;
  name: string;
  title: string;
  stars: number;
  review: string;
  featured: boolean;
  createdAt: string;
}

export interface Faq {
  id: string;
  question: string;
  answer: string;
  order: number; // display order (lower first)
  published: boolean; // drafts are admin-only
  createdAt: string;
  updatedAt: string;
}

// ── Privacy policy (single admin-editable page shown at /privacy) ──
export const DEFAULT_PRIVACY_POLICY = `Your privacy matters to us at LEAP Coach.

What we collect
We collect the information you provide when you create an account (such as your name, email, and profile details) and data about your learning activity (topics enrolled, progress, and assessment results) so we can personalise your coaching experience.

How we use it
We use your information to run the platform, track your learning progress, process payments, send you announcements and updates you have opted into, and improve our content and services.

Sharing
We do not sell your personal data. We share information only with the service providers that help us operate the platform (for example, payment and hosting providers) and where required by law.

Your choices
You can view and edit your profile at any time, and contact us to request access to or deletion of your data.

Contact
For any privacy questions, email us at info.leapcoach@gmail.com.`;

// ── Team / mentors (Team page + homepage mentors strip) ──
export type TeamGroup = "founder" | "mentor" | "associate" | "intern" | "advisor";
export const TEAM_GROUPS: { id: TeamGroup; label: string }[] = [
  { id: "founder", label: "Founder" },
  { id: "mentor", label: "Mentor" },
  { id: "associate", label: "Research Associate" },
  { id: "intern", label: "Intern" },
  { id: "advisor", label: "Advisor" },
];
export interface TeamLinks {
  linkedin?: string;
  youtube?: string;
  instagram?: string;
  site?: string;
  email?: string;
}
export interface TeamMember {
  id: string;
  name: string;
  title: string; // role line, e.g. "Founder · Professor, IIM Ahmedabad"
  group: TeamGroup;
  photoUrl?: string | null;
  bio: string; // ~150-word write-up
  vision?: string | null; // optional (shown for the founder)
  links?: TeamLinks;
  featured: boolean; // show in the homepage "mentors" strip
  order: number; // display order
  active: boolean;
  createdAt: string;
}

// ── Book showcase (homepage + About page), admin-managed ──
export interface Book {
  id: string;
  title: string;
  author: string;
  coverUrl?: string | null;
  blurb: string;
  link?: string | null;
  order: number;
  active: boolean;
}

// ── Editable homepage / site content (admin-managed singleton) ──
export interface SiteStat {
  value: string;
  label: string;
}
export interface SiteBlurb {
  title: string;
  text: string;
}
export interface SiteStep {
  tag: string;
  title: string;
  text: string;
}

/**
 * Every word on the home page, edited in Admin → Homepage. Stored as one JSON
 * document (site_content.content), so a new field needs no database change:
 * the store fills any field an older document lacks from DEFAULT_SITE_CONTENT.
 */
export interface SiteContent {
  // Hero
  heroEyebrow: string; // the L·E·A·P typewriter line
  heroTitle: string;
  heroHighlights: string[]; // phrases inside heroTitle rendered in gold
  heroSubtitle: string;
  heroQuote: string;
  heroPrimaryCta: string;
  heroSecondaryCta: string;
  heroBadges: SiteBlurb[]; // the two small cards beside the hero video
  heroStats: SiteStat[]; // the numbers under the hero
  professorName: string;
  professorTitle: string;
  stats: SiteStat[]; // the landing stat bar
  // How it works (scroll story)
  storySteps: SiteStep[];
  // What you get
  featuresTag: string;
  featuresTitle: string;
  featuresText: string;
  features: SiteBlurb[]; // four cards
  // Featured topics
  featuredTag: string;
  featuredTitle: string;
  featuredCta: string;
  // Meet your mentor
  professorTag: string;
  professorHeading: string;
  professorRole: string;
  professorBio: string;
  professorHighlights: string[];
  professorQuotes: string[]; // the pull quotes, shown one at a time
  professorLinks: { linkedin: string; youtube: string; instagram: string };
  professorStats: SiteStat[]; // the achievement grid in the "Meet your mentor" section
  // Other sections
  mentorsTag: string;
  mentorsHeading: string;
  mentorsSubheading: string;
  testimonialsTag: string;
  testimonialsTitle: string;
  booksTag: string;
  booksHeading: string;
  booksSubheading: string;
  pricingTag: string;
  pricingTitle: string;
  pricingText: string;
  faqTag: string;
  faqTitle: string;
  pricingFaqs: Faq[]; // the questions on /pricing, edited in Admin → FAQ
  ctaTitle: string;
  ctaHighlight: string; // phrase inside ctaTitle rendered in gold
  ctaText: string;
  ctaPrimary: string;
  ctaSecondary: string;
}

export const DEFAULT_SITE_CONTENT: SiteContent = {
  heroEyebrow: "Leadership Excellence and Authentic Performance",
  heroTitle: "Scaling Human Wisdom through High-Performance Stars",
  heroHighlights: ["Human Wisdom", "High-Performance Stars"],
  heroSubtitle:
    "Evidence-based coaching for students, professionals and entrepreneurs or CXOs: structured topics, a personal AI tutor on every video, and assessments that teach as well as test.",
  heroQuote: "Lead from your values, not from fear of judgement.",
  heroPrimaryCta: "Start your journey",
  heroSecondaryCta: "Explore topics",
  heroBadges: [
    { title: "LEAP AI tutor", text: "On every video" },
    { title: "AI-graded assessments", text: "Instant feedback" },
  ],
  heroStats: [
    { value: "300K+", label: "Professionals trained" },
    { value: "250K+", label: "Coursera learners" },
    { value: "4", label: "Books authored" },
    { value: "67", label: "Research papers" },
  ],
  professorName: "Prof. Vishal Gupta",
  professorTitle: "Professor, IIM Ahmedabad",
  stats: [
    { value: "6+", label: "Expert mentors" },
    { value: "40+", label: "Coaching topics" },
    { value: "3", label: "Learning paths" },
    { value: "AI", label: "Enhanced learning" },
  ],
  storySteps: [
    {
      tag: "Learn with AI",
      title: "Learn with AI",
      text: "Watch the professor's video lessons with a personal AI tutor and class notes beside every video.",
    },
    {
      tag: "Choose your path",
      title: "Built for who you are right now",
      text: "Your dashboard, catalog and recommendations follow your path from the moment you join.",
    },
    {
      tag: "Prove it and level up",
      title: "Prove it and level up",
      text: "Pass AI-graded checkpoints, earn credits and unlock the next stage.",
    },
  ],
  featuresTag: "What you get",
  featuresTitle: "More than a video library",
  featuresText: "A system that teaches, tutors and tests, so what you learn holds up under pressure.",
  features: [
    {
      title: "Video lessons",
      text: "Evidence-based lessons recorded by the professor himself, in studio-quality video that streams anytime.",
    },
    {
      title: "LEAP AI tutor",
      text: "An AI tutor on every video that answers only from that lesson. Ask it to summarize, quiz you or go deeper.",
    },
    {
      title: "AI-graded assessments",
      text: "A checkpoint every two lessons, with instant feedback on where to improve.",
    },
    {
      title: "Structured tracks",
      text: "Roadmaps for each path, covering leading self, people, peers, cultures and organizations.",
    },
  ],
  featuredTag: "Coaching topics",
  featuredTitle: "Explore LEAP catalog",
  featuredCta: "View all topics",
  professorTag: "Meet your mentor",
  professorHeading: "Learn directly from Prof. Vishal Gupta",
  professorRole: "Professor of Organisational Behaviour, IIM Ahmedabad",
  professorBio:
    "Prof. Vishal Gupta is a Professor of Organisational Behaviour at IIM Ahmedabad and a recognised authority on leadership, motivation and authentic performance. He holds a PhD from IIM Lucknow, is a past President of the Indian Academy of Management, and has written four books (including \u201cFirst Among Equals: T-R-E-A-T Leadership for L-E-A-P\u201d) and 67 research papers cited over 3,500 times. His High-Performance Leadership specialisation on Coursera has reached more than 250,000 learners, and he has trained over 300,000 professionals across 35+ organisations.",
  professorHighlights: [
    "Past President, Indian Academy of Management",
    "PhD, IIM Lucknow · B.E. (Hons), BITS Pilani",
    "Author of \u201cFirst Among Equals\u201d and \u201cDemystifying Leadership\u201d",
    "25+ media features across 14+ outlets · 2 board positions",
  ],
  professorQuotes: ["The work of a leader is to lead from values, not from fear of judgement."],
  professorLinks: {
    linkedin: "https://www.profvishalgupta.com",
    youtube: "https://www.profvishalgupta.com",
    instagram: "https://www.profvishalgupta.com",
  },
  professorStats: [
    { value: "67", label: "Research publications" },
    { value: "3,500+", label: "Citations" },
    { value: "4", label: "Books authored" },
    { value: "250K+", label: "Coursera learners" },
    { value: "300K+", label: "Professionals trained" },
    { value: "35+", label: "Organisations engaged" },
  ],
  mentorsTag: "Our team",
  mentorsHeading: "Meet the people behind LEAP",
  mentorsSubheading: "Mentors, researchers and coaches who help you become a High-Performance Star.",
  testimonialsTag: "In their words",
  testimonialsTitle: "What learners take away",
  booksTag: "Books",
  booksHeading: "Books by our mentors",
  booksSubheading: "Go deeper with the books that shaped the LEAP philosophy.",
  pricingTag: "Pricing",
  pricingTitle: "Pay for what you want to learn",
  pricingText: "One topic, one category or everything. Every price is one-time, for a full year of access.",
  faqTag: "Questions",
  faqTitle: "Before you start",
  pricingFaqs: [
    ["more-later", "Can I buy more categories later?", "Yes. Buy one category now and add others any time. Owning all three is the All-Access Pass."],
    ["includes", "What does a category pass include?", "Every coaching topic in that category, current and future, plus the LEAP AI tutor and AI-graded checkpoints."],
    ["tutor", "Do I get the LEAP Coach AI tutor on every plan?", "Yes. The AI tutor and AI-graded checkpoints are included with every enrolled topic."],
    ["payment", "What payment methods are supported?", "UPI, cards, and netbanking via Razorpay."],
  ].map(([id, question, answer], order) => ({ id, question, answer, order, published: true, createdAt: "2026-01-01", updatedAt: "2026-01-01" })),
  ctaTitle: "Ready to become a High-Performance Star?",
  ctaHighlight: "High-Performance Star",
  ctaText: "Join LEAP Coach today and start your first lesson in minutes.",
  ctaPrimary: "Start your journey",
  ctaSecondary: "I already have an account",
};
