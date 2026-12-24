import type { SupabaseClient } from "@supabase/supabase-js";
import {
  Announcement,
  AppNotification,
  Article,
  Book,
  CommunityPost,
  Coupon,
  Course,
  CourseRating,
  DailyIdea,
  DailyTip,
  Enrollment,
  Faq,
  LeaderboardEntry,
  LeadershipTrack,
  LiveSession,
  ManualReview,
  Note,
  Payment,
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

type Row = Record<string, any>;
const rows = async (q: any): Promise<Row[]> => ((await q).data ?? []) as Row[];

/**
 * The database function asked for is not there: this database has not run the
 * migration that adds it yet (2026-11-05, which locks paid content). The caller then
 * reads the tables the old way, which that migration is also what takes away.
 */
function missingFunction(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return (
    error.code === "PGRST202" ||
    error.code === "42883" ||
    /could not find the function|function .* does not exist/i.test(error.message ?? "")
  );
}

// ─────────────────────────── mappers ───────────────────────────
const mapTrack = (r: Row): LeadershipTrack => ({ id: r.id, label: r.label });
const mapTip = (r: Row): DailyTip => ({ id: r.id, text: r.text, author: r.author, targetRole: r.target_role, active: r.active });
const mapResource = (r: Row): RecommendedResource => ({ id: r.id, title: r.title, type: r.type, author: r.author, blurb: r.blurb, targetRole: r.target_role, accent: r.accent });
// A learner's copy has no answer or explanation (only admins get them, see catalog());
// `hidden` marks it, and the checkpoint is then graded on the server.
const mapQuestion = (r: Row): Question => ({
  id: r.id, type: r.type, prompt: r.prompt, options: r.options ?? [],
  correctAnswer: r.correct_answer ?? "", explanation: r.explanation ?? "",
  ...("correct_answer" in r ? {} : { hidden: true }),
});
// transcript / notes_file_url: undefined = "not part of this read" (both are fetched
// on demand), which tells saveCourse to leave the stored value alone.
const mapVideo = (r: Row): Video => ({ id: r.id, courseId: r.course_id, title: r.title, order: r.order_index, durationSeconds: r.duration_seconds, muxPlaybackId: r.mux_playback_id ?? "", audioUrl: r.audio_url ?? null, audioName: r.audio_name ?? null, transcript: r.transcript === undefined ? undefined : (r.transcript ?? ""), summary: r.summary ?? "", notesPdfName: r.notes_pdf_url || undefined, notesPdfUrl: r.notes_file_url === undefined ? undefined : (r.notes_file_url ?? null), resources: r.resources ?? [] });
const mapCourseRating = (r: Row): CourseRating => ({ id: r.id, userId: r.user_id, courseId: r.course_id, stars: r.stars, review: r.review ?? null, createdAt: r.created_at, updatedAt: r.updated_at ?? null, hidden: r.hidden ?? false, featured: r.featured ?? false });
const mapEnrollment = (r: Row): Enrollment => ({ userId: r.user_id, courseId: r.course_id, enrolledAt: r.enrolled_at, completedAt: r.completed_at });
const mapProgress = (r: Row): VideoProgress => ({ userId: r.user_id, videoId: r.video_id, courseId: r.course_id, completed: r.completed, watchSeconds: r.watch_seconds, completedAt: r.completed_at, positionSeconds: r.position_seconds ?? null, lastWatchedAt: r.last_watched_at ?? null });
const mapNote = (r: Row): Note => ({ id: r.id, userId: r.user_id, videoId: r.video_id, text: r.text, createdAt: r.created_at });
const mapSubmission = (r: Row): Submission => ({ id: r.id, userId: r.user_id, assignmentId: r.assignment_id, courseId: r.course_id, answers: r.answers ?? {}, score: Number(r.score), passed: r.passed, feedback: r.feedback ?? [], attemptNumber: r.attempt_number, submittedAt: r.submitted_at });
// à-la-carte purchase rows (course_purchases) + catalog-pass rows (category_passes)
// carry their own timestamps; we keep both the ownership list AND the date map so
// the 1-year-from-purchase expiry can be computed per entitlement (see lib/access).
type PurchaseRow = { course_id: string; purchased_at?: string | null };
type PassRow = { category: string; granted_at?: string | null };

const mapProfile = (r: Row, purchases: PurchaseRow[] = [], passes: PassRow[] = []): User => ({
  id: r.id, name: r.name ?? "", username: r.username ?? undefined, email: r.email ?? "", role: r.role ?? null, avatarUrl: r.avatar_url,
  age: r.age ?? undefined, gender: r.gender ?? undefined, phone: r.phone ?? undefined, phoneVerified: r.phone_verified ?? false,
  company: r.company ?? undefined, nationality: r.nationality ?? undefined, region: r.region ?? undefined,
  headline: r.headline ?? undefined, bio: r.bio ?? undefined,
  learningCredits: r.learning_credits ?? 0, topicCredits: r.topic_credits ?? {}, subscriptionPlan: r.subscription_plan ?? "none",
  subscriptionValidUntil: r.subscription_valid_until ?? null,
  ownedCourseIds: purchases.map((p) => p.course_id),
  coursePurchasedAt: Object.fromEntries(purchases.filter((p) => p.purchased_at).map((p) => [p.course_id, p.purchased_at as string])),
  ownedCategories: passes.map((p) => p.category as Role),
  categoryPassAt: Object.fromEntries(passes.filter((p) => p.granted_at).map((p) => [p.category as Role, p.granted_at as string])),
  banned: r.banned ?? false,
  isAdmin: r.is_admin ?? false, permissions: r.permissions ?? null, createdAt: r.created_at, lastActiveAt: r.last_active_at,
});
const mapTeamMember = (r: Row): TeamMember => ({
  id: r.id, name: r.name ?? "", title: r.title ?? "", group: r.member_group ?? "mentor", photoUrl: r.photo_url === undefined ? undefined : (r.photo_url ?? null),
  bio: r.bio ?? "", vision: r.vision ?? null, links: r.links ?? {}, featured: r.featured ?? false,
  order: r.order_index ?? 0, active: r.active ?? true, createdAt: r.created_at,
});
const mapArticle = (r: Row): Article => ({
  id: r.id, title: r.title ?? "", excerpt: r.excerpt ?? "", content: r.content ?? "",
  coverUrl: r.cover_url ?? null, images: r.images ?? [], authorId: r.author_id ?? "", authorName: r.author_name ?? "",
  published: r.published ?? false, archived: r.archived ?? false, createdAt: r.created_at, updatedAt: r.updated_at ?? r.created_at,
});
const mapAnnouncement = (r: Row): Announcement => ({
  id: r.id, title: r.title ?? "", body: r.body ?? "", targetRole: r.target_role ?? "all",
  pinned: r.pinned ?? false, published: r.published ?? true, authorId: r.author_id ?? "",
  authorName: r.author_name ?? "", createdAt: r.created_at, updatedAt: r.updated_at ?? r.created_at,
  notifiedAt: r.notified_at ?? null, notifiedUserIds: r.notified_user_ids ?? [],
});
const mapFaq = (r: Row): Faq => ({
  id: r.id, question: r.question ?? "", answer: r.answer ?? "", order: r.order_index ?? 0,
  published: r.published ?? true, createdAt: r.created_at, updatedAt: r.updated_at ?? r.created_at,
});
const mapIdea = (r: Row): DailyIdea => ({
  id: r.id, title: r.title ?? "", body: r.body ?? "", trackId: r.track_id ?? null, question: r.question ?? "",
  options: Array.isArray(r.options) ? r.options : [], targetRole: r.target_role ?? "all", showOn: r.show_on ?? null,
  order: r.order_index ?? 0, active: r.active ?? true, createdAt: r.created_at, updatedAt: r.updated_at ?? r.created_at,
});
const mapBook = (r: Row): Book => ({
  id: r.id, title: r.title ?? "", author: r.author ?? "", coverUrl: r.cover_url ?? null,
  blurb: r.blurb ?? "", link: r.link ?? null, order: r.order_index ?? 0, active: r.active ?? true,
});
const mapComment = (r: Row, likedBy: string[]): PostComment => ({
  id: r.id, postId: r.post_id, parentId: r.parent_id ?? null, userId: r.user_id, userName: r.user_name,
  userRole: r.user_role, text: r.text, mentions: r.mentions ?? [], createdAt: r.created_at,
  editedAt: r.edited_at ?? undefined, likedBy,
});
const mapNotification = (r: Row): AppNotification => ({
  id: r.id, userId: r.user_id, type: r.type, actorId: r.actor_id, actorName: r.actor_name ?? "",
  videoId: r.video_id ?? null, courseId: r.course_id ?? null,
  postId: r.post_id ?? null, commentId: r.comment_id ?? null, preview: r.preview ?? "", read: r.read ?? false, createdAt: r.created_at,
});
const mapVideoComment = (r: Row, likedBy: string[]): VideoComment => ({
  id: r.id, videoId: r.video_id, courseId: r.course_id, parentId: r.parent_id ?? null, userId: r.user_id,
  userName: r.user_name, userRole: r.user_role, text: r.text, mentions: r.mentions ?? [],
  createdAt: r.created_at, editedAt: r.edited_at ?? undefined, likedBy,
});
const mapSession = (r: Row, attendeeIds: string[]): LiveSession => ({ id: r.id, title: r.title, courseTitle: r.course_title ?? undefined, instructorName: r.instructor_name, startsAt: r.starts_at, durationMins: r.duration_mins, meetLink: r.meet_link, description: r.description ?? "", targetRole: r.target_role, attendeeIds, capacity: r.capacity, notifiedAt: r.notified_at ?? null, notifiedUserIds: r.notified_user_ids ?? [] });
const mapPost = (r: Row, likedBy: string[]): CommunityPost => ({ id: r.id, userId: r.user_id, userName: r.user_name, userRole: r.user_role, text: r.text, createdAt: r.created_at, editedAt: r.edited_at ?? undefined, likedBy });
const mapCoupon = (r: Row): Coupon => ({ code: r.code, discountPercent: r.discount_percent, category: r.category, active: r.active, maxRedemptions: r.max_redemptions ?? null, redemptions: r.redemptions ?? 0, expiresAt: r.expires_at ?? null, createdAt: r.created_at });
const mapPayment = (r: Row): Payment => ({
  id: r.id, userId: r.user_id ?? "", razorpayOrderId: r.razorpay_order_id ?? null, razorpayPaymentId: r.razorpay_payment_id ?? null,
  plan: r.plan ?? null, courseId: r.course_id ?? null, categories: (r.categories ?? []) as Role[], couponCode: r.coupon_code ?? null,
  amountInr: r.amount_inr ?? 0, currency: r.currency ?? "INR", status: r.status ?? "captured", grantStatus: r.grant_status ?? "pending",
  source: r.source ?? "verify", createdAt: r.created_at, refundedAt: r.refunded_at ?? null,
});

// ── course → row ──
const courseRow = (c: Course): Row => ({
  id: c.id, slug: c.slug, title: c.title, description: c.description, category: c.category,
  categories: c.categories ?? [c.category],
  instructor_name: c.instructorName, instructor_title: c.instructorTitle, instructor_bio: c.instructorBio,
  instructor_initials: c.instructorInitials, hashtags: c.hashtags, tracks: c.tracks, level: c.level,
  // rating / rating_count / enrolled_count / purchase_count are NOT written here: the
  // editor's copy can be minutes old, and saving a topic used to put those stale
  // numbers back over ratings that learners had submitted in the meantime.
  price: c.price, trending: c.trending, published: c.published, accent: c.accent,
  thumbnail_url: c.thumbnailUrl ?? null, workbook_name: c.workbookName ?? null, workbook_url: c.workbookUrl ?? null,
  access_duration_days: c.accessDurationDays ?? null,
  pending_approval: c.pendingApproval ?? false, submitted_by: c.submittedBy ?? null,
  created_at: c.createdAt,
});

/** The topic preview columns (2026-12-11 migration), written apart from the main row. */
const previewRow = (c: Course): Row => ({
  learn_points: (c.learnPoints ?? []).map((p) => p.trim()).filter(Boolean),
  show_to_visitors: c.showToVisitors ?? true,
  featured_on_home: c.featuredOnHome ?? false,
  reviews_mode: c.reviewsMode ?? "all",
});

export interface LoadedData {
  users: User[];
  courses: Course[];
  tracks: LeadershipTrack[];
  tips: DailyTip[];
  sessions: LiveSession[];
  resources: RecommendedResource[];
  community: CommunityPost[];
  comments: PostComment[];
  // No videoComments: they are fetched per video by the lesson page (fetchVideoComments).
  notifications: AppNotification[];
  teamMembers: TeamMember[];
  books: Book[];
  articles: Article[];
  announcements: Announcement[];
  faqs: Faq[];
  ideas: DailyIdea[];
  privacyPolicy: string | null;
  enrollments: Enrollment[];
  progress: VideoProgress[];
  submissions: Submission[];
  notes: Note[];
  courseRatings: CourseRating[];
  coupons: Coupon[];
  payments: Payment[];
  pricing: PricingTiers | null;
  siteContent: SiteContent | null;
}

// `transcript` is not in the bulk read: a full session transcript is tens of KB, and
// every visitor downloaded every session's transcript on every page load, although
// only the lesson page (one session at a time) and the topic editor read them. See
// fetchVideoTranscript / fetchCourseTranscripts.
const VIDEO_COLS = "id,course_id,title,order_index,duration_seconds,mux_playback_id,summary,notes_pdf_url,resources";

/**
 * What the learner screens show about OTHER people: names and handles on comments
 * and @mentions, and the public profile page. Leaves out email, phone, age, gender,
 * plan, permissions and activity timestamps, which every signed-in browser used to
 * download (and keep in localStorage) for every account. Admins get full rows.
 */
const PUBLIC_PROFILE_COLS =
  "id,name,username,avatar_url,role,headline,bio,company,region,nationality,learning_credits,topic_credits,is_admin,banned,created_at";

/**
 * The signed-in user's own full row. Since the 2026-11-05 migration the table shows
 * nobody's email, phone or plan to the browser, not even their own: my_profile()
 * returns the caller's row.
 */
async function ownProfile(sb: SupabaseClient, userId: string): Promise<Row[]> {
  const res = await sb.rpc("my_profile");
  if (!res.error) return (res.data ?? []) as Row[];
  if (!missingFunction(res.error)) {
    console.error("[supabase] my_profile", res.error.message);
    return [];
  }
  return rows(sb.from("profiles").select("*").eq("id", userId));
}

/** Everyone's full rows, for admin screens: admin_profiles() since the lockdown. */
async function allProfiles(sb: SupabaseClient): Promise<{ data: Row[] | null; error: { message: string } | null }> {
  const res = await sb.rpc("admin_profiles");
  if (!res.error || !missingFunction(res.error)) return { data: (res.data ?? null) as Row[] | null, error: res.error };
  const old = await sb.from("profiles").select("*");
  return { data: (old.data ?? null) as Row[] | null, error: old.error };
}

/** Everyone's public profile fields; full rows if a column is missing on an older database. */
async function publicProfiles(sb: SupabaseClient): Promise<Row[]> {
  const res = await sb.from("profiles").select(PUBLIC_PROFILE_COLS);
  if (!res.error) return (res.data ?? []) as Row[];
  console.error("[supabase] profiles: reading full rows", res.error.message);
  return rows(sb.from("profiles").select("*"));
}

const SKIP: Promise<Row[]> = Promise.resolve([]);

/**
 * What the admin screens read of OTHER learners' checkpoint attempts: counts, scores
 * and pass rates. The answers and per-question feedback (an explanation string per
 * question, the bulk of each row) are only ever shown to the learner who wrote them.
 */
const SUBMISSION_SUMMARY_COLS = "id,user_id,assignment_id,course_id,score,passed,attempt_number,submitted_at";

/**
 * The course tree. audio_url / audio_name arrive with the 2026-10-09 migration; on
 * a database that has not run it yet the first select errors, so read without them
 * rather than leave every page with no topics.
 */
async function courseRows(sb: SupabaseClient, id?: string): Promise<Row[]> {
  // Since the 2026-11-05 migration the tree comes from catalog(): session media, the
  // workbook and the questions only for topics the caller may open, and answers only
  // for admins. The tables no longer hand those columns to the browser at all.
  const cat = await sb.rpc("catalog", { p_course_id: id ?? null });
  if (!cat.error) return (Array.isArray(cat.data) ? cat.data : []) as Row[];
  if (!missingFunction(cat.error)) {
    console.error("[supabase] catalog", cat.error.message);
    return [];
  }
  const select = (cols: string) => {
    const q = sb.from("courses").select(`*, videos(${cols}), assignments(*, questions(*))`);
    return id ? q.eq("id", id) : q;
  };
  const full = await select(`${VIDEO_COLS},audio_url,audio_name`);
  if (!full.error) return (full.data ?? []) as Row[];
  console.error("[supabase] courses: reading without audio columns (run the audio-sessions migration)", full.error.message);
  return rows(select(VIDEO_COLS));
}

/** One `courses` row, with its embedded sessions and checkpoints, as a Course. */
function mapCourse(c: Row): Course {
  return {
    id: c.id, slug: c.slug, title: c.title, description: c.description ?? "", category: c.category,
    instructorName: c.instructor_name ?? "", instructorTitle: c.instructor_title ?? "", instructorBio: c.instructor_bio ?? "",
    instructorInitials: c.instructor_initials ?? "", hashtags: c.hashtags ?? [], tracks: c.tracks ?? [], level: c.level ?? "Beginner",
    rating: Number(c.rating ?? 0), ratingCount: c.rating_count ?? 0, enrolledCount: c.enrolled_count ?? 0,
    purchaseCount: c.purchase_count ?? 0, price: c.price ?? 0, trending: c.trending ?? false, published: c.published ?? false,
    accent: c.accent ?? 0,
    categories: c.categories ?? [c.category],
    thumbnailUrl: c.thumbnail_url ?? null, videoThumbnailUrl: c.video_thumbnail_url ?? null,
    workbookName: c.workbook_name ?? null, workbookUrl: c.workbook_url ?? null,
    accessDurationDays: c.access_duration_days ?? null,
    pendingApproval: c.pending_approval ?? false, submittedBy: c.submitted_by ?? null,
    learnPoints: Array.isArray(c.learn_points) ? c.learn_points : [],
    showToVisitors: c.show_to_visitors ?? true,
    featuredOnHome: c.featured_on_home ?? false,
    reviewsMode: c.reviews_mode ?? "all",
    createdAt: c.created_at,
    videos: ((c.videos ?? []) as Row[]).map(mapVideo).sort((a, b) => a.order - b.order),
    assignments: ((c.assignments ?? []) as Row[]).map((a) => ({
      id: a.id, courseId: a.course_id, afterVideoOrder: a.after_video_order, title: a.title,
      questions: ((a.questions ?? []) as Row[]).map(mapQuestion),
    })).sort((a, b) => a.afterVideoOrder - b.afterVideoOrder),
  };
}

/**
 * One topic's whole tree, re-read for a live update: a topic was published, or
 * added, while this page was open. null when it no longer exists.
 */
export async function fetchCourse(sb: SupabaseClient, id: string): Promise<Course | null> {
  const [row] = await courseRows(sb, id);
  return row ? mapCourse(row) : null;
}

/**
 * The fields a realtime change on `courses` is allowed to update directly: what
 * other people change while a page is open (publishing, approval, featuring,
 * price, ratings, learner counts). Only the columns present in the change are
 * read. Long text columns are left to fetchCourse, because a change record can
 * leave out a long value that did not change.
 */
export function liveCourseFields(row: Row): Partial<Course> {
  const out: Partial<Course> = {};
  if ("published" in row) out.published = !!row.published;
  if ("pending_approval" in row) out.pendingApproval = !!row.pending_approval;
  if ("trending" in row) out.trending = !!row.trending;
  if ("price" in row && row.price != null) out.price = Number(row.price);
  if ("rating" in row && row.rating != null) out.rating = Number(row.rating);
  if ("rating_count" in row && row.rating_count != null) out.ratingCount = Number(row.rating_count);
  if ("enrolled_count" in row && row.enrolled_count != null) out.enrolledCount = Number(row.enrolled_count);
  if ("purchase_count" in row && row.purchase_count != null) out.purchaseCount = Number(row.purchase_count);
  if ("show_to_visitors" in row) out.showToVisitors = row.show_to_visitors ?? true;
  if ("featured_on_home" in row) out.featuredOnHome = !!row.featured_on_home;
  if ("reviews_mode" in row && row.reviews_mode) out.reviewsMode = row.reviews_mode;
  if ("learn_points" in row && Array.isArray(row.learn_points)) out.learnPoints = row.learn_points;
  return out;
}

/**
 * Fetch + assemble the app state from Supabase (RLS scopes per-user rows).
 *
 * `userId` is the signed-in user, or null for a visitor. A visitor can only reach
 * the public pages (home, about, team, FAQ, privacy, pricing, sign-in), so they get
 * the public content those pages show and nothing else. They used to run all thirty
 * reads, including every profile, comment and like on the platform.
 */
export async function loadAll(sb: SupabaseClient, userId: string | null): Promise<LoadedData> {
  const signedIn = Boolean(userId);
  const forUser = (q: () => PromiseLike<unknown>) => (signedIn ? rows(q()) : SKIP);
  // The caller's own rows, asked for by owner. The row rules already limit a learner
  // to these, but each rule reads "mine, or I am an admin", which Postgres cannot
  // answer from the user_id index: it reads the whole table and filters it, on every
  // page load of every learner. Naming the owner lets it use the index. Admins get
  // everyone's rows in the second step below.
  const mine = (table: string) => forUser(() => sb.from(table).select("*").eq("user_id", userId!));

  const [
    profiles, me, purchases, tracks, courses,
    tips, resources, sessions, attendees, enrollments, progress, mySubmissions, notes, coupons,
    categoryPasses, pricingRows, notifications, teamMembers, books, siteRows, articleRows, paymentRows,
    announcementRows, faqRows, sitePageRows, courseRatingRows, ideaRows,
  ] = await Promise.all([
    signedIn ? publicProfiles(sb) : SKIP,
    // The signed-in user's own full row (the public read above leaves out e.g. email).
    signedIn ? ownProfile(sb, userId!) : SKIP,
    mine("course_purchases"),
    rows(sb.from("leadership_tracks").select("*")),
    // Whole course tree in ONE query via PostgREST embedding (was 4 separate fetches:
    // courses + videos + assignments + questions). videos(...) is enumerated rather
    // than videos(*) so notes_file_url and transcript stay out of the bulk read.
    // notes_file_url holds the uploaded class-notes file, which is a base64 data URL
    // on older rows — 572KB on this project, 99.7% of the whole courses payload,
    // downloaded by every user on every page load. The player fetches it for one
    // video on demand instead (fetchVideoNotesUrl), and the transcript likewise.
    courseRows(sb),
    forUser(() => sb.from("daily_tips").select("*")),
    forUser(() => sb.from("recommended_resources").select("*")),
    forUser(() => sb.from("live_sessions").select("*")),
    forUser(() => sb.from("session_attendees").select("*")),
    mine("enrollments"),
    mine("video_progress"),
    // Own attempts in full (answers + feedback drive the credit and the topic report).
    // Admins can read everyone's; theirs come below as summaries.
    forUser(() => sb.from("submissions").select("*").eq("user_id", userId!)),
    // Own private notes only. Admins could read every learner's notes and downloaded
    // all of them, though no admin screen shows them.
    forUser(() => sb.from("user_notes").select("*").eq("user_id", userId!)),
    // Global Discussion board was removed: community_posts, post_likes, post_comments
    // and comment_likes are no longer read.
    forUser(() => sb.from("coupons").select("*")),
    mine("category_passes"),
    rows(sb.from("pricing_tiers").select("*")),
    // Only the bell's own list, exactly what its polling fetches. Admins can read
    // every user's notifications, and used to download all of them on each load.
    forUser(() =>
      sb.from("notifications").select("*").eq("user_id", userId!).order("created_at", { ascending: false }).limit(100),
    ),
    // photo_url excluded: on this project four base64 portraits total 2.4MB, and
    // the bulk store load runs on EVERY authenticated page even though team photos
    // only appear on /team and the landing mentors strip. Fetched there on demand.
    rows(
      sb
        .from("team_members")
        .select("id,name,title,member_group,bio,vision,links,featured,order_index,active,created_at"),
    ),
    rows(sb.from("books").select("*")),
    rows(sb.from("site_content").select("*")),
    forUser(() => sb.from("articles").select("*")),
    mine("payments"),
    // video_comments + video_comment_likes: fetched per video (fetchVideoComments).
    forUser(() => sb.from("announcements").select("*")),
    rows(sb.from("faqs").select("*")),
    rows(sb.from("site_pages").select("*")),
    // Only this learner's own ratings: the store needs them to show "your rating".
    // The average shown on each topic is kept on the course row by a trigger.
    forUser(() => sb.from("course_ratings").select("*").eq("user_id", userId!)),
    // Idea of the day (learners read the active ones; admins all). Missing table
    // (migration not run yet) → [] → the dashboard card stays hidden.
    forUser(() => sb.from("daily_ideas").select("*")),
  ]);

  // Others get the public fields; the signed-in user gets their own full row. An
  // admin's screens list people's contact details, so admins read full rows.
  let profileRows = profiles;
  let submissions = mySubmissions;
  // Own rows so far (see `mine` above); an admin's are replaced with everyone's.
  const owned = { course_purchases: purchases, enrollments, video_progress: progress, category_passes: categoryPasses, payments: paymentRows };
  const own = me[0];
  if (own?.is_admin) {
    // Admin screens: everyone's full profile, everyone's attempts as summaries, and
    // everyone's purchases, passes, enrolments, progress and receipts.
    const tables = Object.keys(owned) as (keyof typeof owned)[];
    const [full, others, ...everyone] = await Promise.all([
      allProfiles(sb),
      sb.from("submissions").select(SUBMISSION_SUMMARY_COLS).neq("user_id", userId!),
      ...tables.map((t) => sb.from(t).select("*")),
    ]);
    if (!full.error) profileRows = (full.data ?? []) as Row[];
    else console.error("[supabase] profiles (admin, full rows)", full.error.message);
    if (!others.error) submissions = [...mySubmissions, ...((others.data ?? []) as Row[])];
    else console.error("[supabase] submissions (admin summaries)", others.error.message);
    tables.forEach((t, i) => {
      // A failed read leaves the admin's own rows in place rather than none.
      if (!everyone[i].error) owned[t] = (everyone[i].data ?? []) as Row[];
      else console.error(`[supabase] ${t} (admin, all rows)`, everyone[i].error!.message);
    });
  }
  if (own) {
    // In place, so the list keeps the order the database returned.
    profileRows = profileRows.some((p) => p.id === own.id)
      ? profileRows.map((p) => (p.id === own.id ? own : p))
      : [...profileRows, own];
  }

  const purchasesByUser = group(owned.course_purchases, (p) => p.user_id);
  const passesByUser = group(owned.category_passes, (p) => p.user_id);
  const attendeesBySession = group(attendees, (a) => a.session_id);

  const assembledCourses: Course[] = courses.map(mapCourse);

  return {
    users: profileRows.map((p) =>
      mapProfile(
        p,
        (purchasesByUser[p.id] ?? []) as PurchaseRow[],
        (passesByUser[p.id] ?? []) as PassRow[],
      ),
    ),
    courses: assembledCourses,
    tracks: tracks.map(mapTrack),
    tips: tips.map(mapTip),
    resources: resources.map(mapResource),
    sessions: sessions.map((s) => mapSession(s, (attendeesBySession[s.id] ?? []).map((x) => x.user_id))),
    community: [],
    comments: [],
    notifications: notifications.map(mapNotification).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)),
    teamMembers: teamMembers.map(mapTeamMember).sort((a, b) => a.order - b.order),
    books: books.map(mapBook).sort((a, b) => a.order - b.order),
    articles: articleRows.map(mapArticle).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)),
    announcements: announcementRows.map(mapAnnouncement).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)),
    faqs: faqRows.map(mapFaq).sort((a, b) => (a.order !== b.order ? a.order - b.order : a.createdAt < b.createdAt ? -1 : 1)),
    ideas: ideaRows.map(mapIdea),
    privacyPolicy: (sitePageRows[0]?.privacy_policy as string) ?? null,
    enrollments: owned.enrollments.map(mapEnrollment),
    progress: owned.video_progress.map(mapProgress),
    submissions: submissions.map(mapSubmission),
    notes: notes.map(mapNote),
    courseRatings: courseRatingRows.map(mapCourseRating),
    coupons: coupons.map(mapCoupon),
    payments: owned.payments.map(mapPayment).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)),
    pricing: pricingRows[0]
      ? {
          cat1: pricingRows[0].cat1,
          cat2: pricingRows[0].cat2,
          cat3: pricingRows[0].cat3,
          perTopicFrom: pricingRows[0].per_topic_from ?? 999,
          showUpgradeInfo: pricingRows[0].show_upgrade_info ?? true,
          freeMode: pricingRows[0].free_mode ?? false,
        }
      : null,
    siteContent: (siteRows[0]?.content as SiteContent) ?? null,
  };
}

function group<T extends Row>(arr: T[], key: (r: T) => string): Record<string, T[]> {
  return arr.reduce<Record<string, T[]>>((acc, r) => {
    const k = key(r);
    (acc[k] ??= []).push(r);
    return acc;
  }, {});
}

// ─────────────────────────── auth helpers ───────────────────────────
/** The signed-in user (`id`), with their purchases and passes. */
export async function fetchUser(sb: SupabaseClient, id: string): Promise<User | null> {
  const data = (await ownProfile(sb, id)).find((r) => r.id === id);
  if (!data) return null;
  const [owned, passes] = await Promise.all([
    rows(sb.from("course_purchases").select("course_id, purchased_at").eq("user_id", id)),
    rows(sb.from("category_passes").select("category, granted_at").eq("user_id", id)),
  ]);
  return mapProfile(data, owned as PurchaseRow[], passes as PassRow[]);
}

// ─────────────────────────── writes ───────────────────────────
// Provision a profile row keyed by the Clerk user id on first sign-in (the old
// auth.users → handle_new_user trigger is gone). No-op if the row already exists.
export const ensureProfile = (sb: SupabaseClient, id: string, email: string, name: string) =>
  sb.from("profiles").upsert({ id, email, name }, { onConflict: "id", ignoreDuplicates: true });

export const updateProfile = (sb: SupabaseClient, id: string, patch: Row) =>
  sb.from("profiles").update(patch).eq("id", id);

// ignoreDuplicates: enrolling twice (a double click, a row the server already wrote)
// must be a no-op. Without it the conflict became an UPDATE, which no rule allows
// on this table, so the second call was refused with an error.
export const enroll = (sb: SupabaseClient, userId: string, courseId: string) =>
  sb.from("enrollments").upsert({ user_id: userId, course_id: courseId }, { onConflict: "user_id,course_id", ignoreDuplicates: true });

// Stamp purchased_at on every (re)purchase so re-buying an expired topic restarts
// its 1-year access window (the DB default only applies on first insert).
export const purchase = (sb: SupabaseClient, userId: string, courseId: string) =>
  sb.from("course_purchases").upsert(
    { user_id: userId, course_id: courseId, purchased_at: new Date().toISOString() },
    { onConflict: "user_id,course_id" },
  );

export const completeVideo = (sb: SupabaseClient, p: { userId: string; videoId: string; courseId: string; watchSeconds: number }) =>
  sb.from("video_progress").upsert(
    { user_id: p.userId, video_id: p.videoId, course_id: p.courseId, completed: true, watch_seconds: p.watchSeconds, completed_at: new Date().toISOString() },
    { onConflict: "user_id,video_id" },
  );

// Whether video_progress has the resume columns (2026-11-04 migration). Learned from
// the first write; after a refusal the app stops sending them for this page load and
// resume falls back to the position this browser remembers.
let resumeColumns: boolean | null = null;

/**
 * Where the learner left a video, and when. Sent without `completed`, so a finished
 * video stays finished (an upsert only writes the columns it is given). Quiet: a
 * resume point is a convenience, and the browser keeps its own copy anyway.
 */
export async function saveWatchPosition(
  sb: SupabaseClient,
  p: { userId: string; videoId: string; courseId: string; positionSeconds: number; at: string },
): Promise<void> {
  if (resumeColumns === false) return;
  const { error } = await sb.from("video_progress").upsert(
    { user_id: p.userId, video_id: p.videoId, course_id: p.courseId, position_seconds: Math.max(0, Math.floor(p.positionSeconds)), last_watched_at: p.at },
    { onConflict: "user_id,video_id" },
  );
  if (!error) {
    resumeColumns = true;
    return;
  }
  // 42703 = undefined_column; PGRST204 = PostgREST does not know the column yet.
  if (error.code === "42703" || error.code === "PGRST204" || /position_seconds|last_watched_at/.test(error.message)) {
    resumeColumns = false;
    console.error("[supabase] resume across devices needs the 2026-11-04 database update", error.message);
  } else {
    console.error("[supabase] saveWatchPosition", error.message);
  }
}

export const insertSubmission = (sb: SupabaseClient, s: Submission) =>
  sb.from("submissions").insert({
    id: s.id, user_id: s.userId, assignment_id: s.assignmentId, course_id: s.courseId,
    answers: s.answers, score: s.score, passed: s.passed, feedback: s.feedback,
    attempt_number: s.attemptNumber, submitted_at: s.submittedAt,
  });

/**
 * Upsert on (user_id, course_id): re-rating a topic replaces the learner's row
 * rather than stacking duplicates. The DB trigger recomputes courses.rating.
 */
/** The class-notes file URL for ONE video — kept out of loadAll (see the courses select). */
export async function fetchVideoNotesUrl(sb: SupabaseClient, videoId: string): Promise<string | null> {
  // lesson_notes_file() answers only for a topic the caller may open.
  const res = await sb.rpc("lesson_notes_file", { p_video_id: videoId });
  if (!res.error) return (res.data as string | null) ?? null;
  if (!missingFunction(res.error)) {
    console.error("[supabase] lesson_notes_file", res.error.message);
    return null;
  }
  const { data } = await sb.from("videos").select("notes_file_url").eq("id", videoId).maybeSingle();
  return (data?.notes_file_url as string | null) ?? null;
}

/** ONE session's transcript (kept out of loadAll). Throws when it could not be read. */
export async function fetchVideoTranscript(sb: SupabaseClient, videoId: string): Promise<string> {
  // lesson_transcript() answers only for a topic the caller may open.
  const res = await sb.rpc("lesson_transcript", { p_video_id: videoId });
  if (!res.error) return (res.data as string | null) ?? "";
  if (!missingFunction(res.error)) throw new Error(res.error.message);
  const { data, error } = await sb.from("videos").select("transcript").eq("id", videoId).maybeSingle();
  if (error) throw new Error(error.message);
  return (data?.transcript as string | null) ?? "";
}

/** Every session transcript of one topic, by video id — for the topic editor. Throws on failure. */
export async function fetchCourseTranscripts(sb: SupabaseClient, courseId: string): Promise<Map<string, string>> {
  const res = await sb.rpc("course_transcripts", { p_course_id: courseId });
  const { data, error } =
    res.error && missingFunction(res.error) ? await sb.from("videos").select("id,transcript").eq("course_id", courseId) : res;
  if (error) throw new Error(error.message);
  return new Map(((data ?? []) as Row[]).map((r) => [r.id as string, (r.transcript as string | null) ?? ""]));
}

/**
 * The discussion under ONE video, with its likes, oldest first. Kept out of loadAll:
 * every learner used to download every comment and like on the platform on every
 * page load, a list that only grows. null when the read failed.
 */
export async function fetchVideoComments(sb: SupabaseClient, videoId: string): Promise<VideoComment[] | null> {
  const { data, error } = await sb.from("video_comments").select("*").eq("video_id", videoId);
  if (error) return null;
  const list = (data ?? []) as Row[];
  // Likes by comment id, in chunks so a busy thread can't outgrow the URL.
  const ids = list.map((c) => c.id as string);
  const likes: Row[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const res = await sb.from("video_comment_likes").select("comment_id,user_id").in("comment_id", ids.slice(i, i + 100));
    if (res.error) return null;
    likes.push(...((res.data ?? []) as Row[]));
  }
  const byComment = group(likes, (l) => l.comment_id);
  return list
    .map((c) => mapVideoComment(c, (byComment[c.id] ?? []).map((x) => x.user_id)))
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
}

/** How many discussion comments one person has written (the profile page's stat). null on failure. */
export async function countVideoComments(sb: SupabaseClient, userId: string): Promise<number | null> {
  const { count, error } = await sb.from("video_comments").select("id", { count: "exact", head: true }).eq("user_id", userId);
  return error ? null : (count ?? 0);
}

export const upsertCourseRating = (sb: SupabaseClient, r: CourseRating) =>
  sb.from("course_ratings").upsert(
    {
      id: r.id,
      user_id: r.userId,
      course_id: r.courseId,
      stars: r.stars,
      review: r.review ?? null,
      created_at: r.createdAt,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id,course_id" },
  );

export const insertNote = (sb: SupabaseClient, n: Note) =>
  sb.from("user_notes").insert({ id: n.id, user_id: n.userId, video_id: n.videoId, text: n.text, created_at: n.createdAt });
export const deleteNote = (sb: SupabaseClient, id: string) => sb.from("user_notes").delete().eq("id", id);

export const insertPost = (sb: SupabaseClient, p: CommunityPost) =>
  sb.from("community_posts").insert({ id: p.id, user_id: p.userId, user_name: p.userName, user_role: p.userRole, text: p.text, created_at: p.createdAt });
export const updatePost = (sb: SupabaseClient, id: string, text: string) =>
  sb.from("community_posts").update({ text, edited_at: new Date().toISOString() }).eq("id", id);
export const deletePost = (sb: SupabaseClient, id: string) => sb.from("community_posts").delete().eq("id", id);

export const setLike = (sb: SupabaseClient, postId: string, userId: string, liked: boolean) =>
  liked
    ? sb.from("post_likes").upsert({ post_id: postId, user_id: userId }, { onConflict: "post_id,user_id" })
    : sb.from("post_likes").delete().eq("post_id", postId).eq("user_id", userId);

export const setAttendance = (sb: SupabaseClient, sessionId: string, userId: string, attending: boolean) =>
  attending
    ? sb.from("session_attendees").upsert({ session_id: sessionId, user_id: userId }, { onConflict: "session_id,user_id" })
    : sb.from("session_attendees").delete().eq("session_id", sessionId).eq("user_id", userId);

// ── admin ──
/** Awaits one step of a multi-row save and throws if the database refused it. */
async function must(step: string, q: PromiseLike<{ error: { message: string } | null }>) {
  const { error } = await q;
  if (error) throw new Error(`${step}: ${error.message}`);
}

/**
 * Saves a topic with its sessions, checkpoints and questions. Throws on the first
 * step the database refuses, so the editor can say so and keep the draft open;
 * every step is an upsert or a targeted delete, so saving again is safe.
 */
export async function saveCourse(sb: SupabaseClient, c: Course) {
  // The columns the 2026-11-05 lockdown hides (the workbook link; a session's media and
  // transcript) are written with a plain UPDATE after the upsert. An upsert that sets
  // a column reads it (ON CONFLICT … EXCLUDED), which the lockdown refuses even to
  // admins, so it carries only the public columns.
  // Questions are replaced as a batch below: a copy without its answers would erase them.
  if (c.assignments.some((a) => a.questions.some((q) => q.hidden)))
    throw new Error("checkpoint answers are not loaded on this page; reload it and try again");
  const { workbook_url, ...topicRow } = courseRow(c);
  // video_thumbnail_url arrives with the 2026-11-04 migration. Before it has run the
  // upsert is refused; save the rest of the topic then, unless the admin set a
  // thumbnail, which must not vanish silently.
  const topic = await sb.from("courses").upsert({ ...topicRow, video_thumbnail_url: c.videoThumbnailUrl ?? null });
  if (topic.error) {
    if (c.videoThumbnailUrl)
      throw new Error(`topic: ${topic.error.message} (the video thumbnail needs the 2026-11-04 database update)`);
    console.error("[supabase] courses: saving without video_thumbnail_url", topic.error.message);
    await must("topic", sb.from("courses").upsert(topicRow));
  }
  await must("workbook", sb.from("courses").update({ workbook_url }).eq("id", c.id));
  // The preview fields arrive with the 2026-12-11 migration. Before it has run they
  // are refused; the rest of the topic is saved, and only settings the admin changed
  // from their defaults are reported, so they are never dropped silently.
  const preview = await sb.from("courses").update(previewRow(c)).eq("id", c.id);
  if (preview.error) {
    const changed =
      (c.learnPoints ?? []).length > 0 || c.showToVisitors === false || c.featuredOnHome || (c.reviewsMode ?? "all") !== "all";
    if (changed) throw new Error(`preview: ${preview.error.message} (the topic preview needs the 2026-12-11 database update)`);
    console.error("[supabase] courses: saving without the preview columns", preview.error.message);
  }
  // Sessions are upserted by id, never deleted and re-inserted: deleting a video row
  // cascades to every learner's progress, private notes and discussion on it, and
  // loses its stored notes file. One row per call, because a bulk upsert fills the
  // keys a row leaves out with NULL.
  for (const v of c.videos) {
    const row = {
      id: v.id, course_id: c.id, title: v.title, order_index: v.order, duration_seconds: v.durationSeconds,
      summary: v.summary, notes_pdf_url: v.notesPdfName || null,
    };
    const media = {
      mux_playback_id: v.muxPlaybackId,
      // undefined = "not loaded, leave the stored value alone"; null = "clear it".
      // The bulk read populates neither notesPdfUrl nor transcript.
      ...(v.transcript === undefined ? {} : { transcript: v.transcript }),
      ...(v.notesPdfUrl === undefined ? {} : { notes_file_url: v.notesPdfUrl }),
      resources: v.resources,
    };
    await must(`session ${v.order}`, sb.from("videos").upsert(row));
    const { error } = await sb.from("videos").update({ ...media, audio_url: v.audioUrl ?? null, audio_name: v.audioName ?? null }).eq("id", v.id);
    if (error) {
      // An audio session must not be saved without its audio.
      if (v.audioUrl) throw new Error(`session ${v.order}: ${error.message}`);
      // Nothing to lose here: a database without the audio columns still takes the rest.
      console.error("[supabase] videos: saving without audio columns", error.message);
      await must(`session ${v.order}`, sb.from("videos").update(media).eq("id", v.id));
    }
  }
  // Only sessions the admin removed go.
  const removed = sb.from("videos").delete().eq("course_id", c.id);
  await must("removed sessions", c.videos.length ? removed.not("id", "in", `(${c.videos.map((v) => `"${v.id}"`).join(",")})`) : removed);
  // Same for checkpoints: deleting an assignment row cascades to learners' submissions.
  const gone = sb.from("assignments").delete().eq("course_id", c.id);
  await must("removed checkpoints", c.assignments.length ? gone.not("id", "in", `(${c.assignments.map((a) => `"${a.id}"`).join(",")})`) : gone);
  for (const a of c.assignments) {
    await must("checkpoint", sb.from("assignments").upsert({ id: a.id, course_id: c.id, after_video_order: a.afterVideoOrder, title: a.title }));
    // Questions are replaced as one batch (their ids are stable), which also keeps them in the editor's order.
    await must("questions", sb.from("questions").delete().eq("assignment_id", a.id));
    if (a.questions.length)
      await must("questions", sb.from("questions").insert(a.questions.map((q) => ({
        id: q.id, assignment_id: a.id, type: q.type, prompt: q.prompt, options: q.options, correct_answer: q.correctAnswer, explanation: q.explanation,
      }))));
  }
}
export const deleteCourse = (sb: SupabaseClient, id: string) => sb.from("courses").delete().eq("id", id);

export const saveTip = (sb: SupabaseClient, t: DailyTip) =>
  sb.from("daily_tips").upsert({ id: t.id, text: t.text, author: t.author, target_role: t.targetRole, active: t.active });
export const deleteTip = (sb: SupabaseClient, id: string) => sb.from("daily_tips").delete().eq("id", id);

export const addTrack = (sb: SupabaseClient, t: LeadershipTrack) =>
  sb.from("leadership_tracks").upsert({ id: t.id, label: t.label });

export const saveSession = (sb: SupabaseClient, s: LiveSession) =>
  sb.from("live_sessions").upsert({
    id: s.id, title: s.title, course_title: s.courseTitle, instructor_name: s.instructorName, starts_at: s.startsAt,
    duration_mins: s.durationMins, meet_link: s.meetLink, description: s.description, target_role: s.targetRole, capacity: s.capacity,
  });
export const deleteSession = (sb: SupabaseClient, id: string) => sb.from("live_sessions").delete().eq("id", id);

export const setBanned = (sb: SupabaseClient, userId: string, banned: boolean) =>
  sb.from("profiles").update({ banned }).eq("id", userId);

/** One question: the public columns by upsert, the answer by UPDATE (see saveCourse). */
export async function saveQuestion(sb: SupabaseClient, assignmentId: string, q: Question) {
  const res = await sb.from("questions").upsert({ id: q.id, assignment_id: assignmentId, type: q.type, prompt: q.prompt, options: q.options });
  if (res.error || q.hidden) return res; // hidden: this copy has no answer to write
  return sb.from("questions").update({ correct_answer: q.correctAnswer, explanation: q.explanation }).eq("id", q.id);
}
export const deleteQuestion = (sb: SupabaseClient, id: string) => sb.from("questions").delete().eq("id", id);

export const saveCoupon = (sb: SupabaseClient, c: Coupon) =>
  sb.from("coupons").upsert({
    code: c.code, discount_percent: c.discountPercent, category: c.category, active: c.active,
    // `redemptions` is counted by the payment server. Writing the admin page's copy
    // back (as switching a coupon on or off did) erased uses made since it loaded.
    max_redemptions: c.maxRedemptions, expires_at: c.expiresAt, created_at: c.createdAt,
  });
export const deleteCoupon = (sb: SupabaseClient, code: string) => sb.from("coupons").delete().eq("code", code);

// Stamp granted_at on every (re)purchase so re-buying an expired catalog restarts
// its 1-year access window (the DB default only applies on first insert).
export const grantCategoryPass = (sb: SupabaseClient, userId: string, category: Role) =>
  sb.from("category_passes").upsert(
    { user_id: userId, category, granted_at: new Date().toISOString() },
    { onConflict: "user_id,category" },
  );

export const savePricing = (sb: SupabaseClient, t: PricingTiers) =>
  sb.from("pricing_tiers").upsert({ id: 1, cat1: t.cat1, cat2: t.cat2, cat3: t.cat3, per_topic_from: t.perTopicFrom });

// Written SEPARATELY (best-effort) so this optional cosmetic flag can never block the
// core price save when the show_upgrade_info column hasn't been migrated yet.
export const saveUpgradeInfoFlag = (sb: SupabaseClient, show: boolean) =>
  sb.from("pricing_tiers").update({ show_upgrade_info: show }).eq("id", 1);

/** The beta switch (Plans & Coupons). `select` so a write the rules drop silently comes back as no row. */
export const saveFreeMode = (sb: SupabaseClient, on: boolean) =>
  sb.from("pricing_tiers").update({ free_mode: on }).eq("id", 1).select("id");

// ── site content (homepage CMS singleton) ──
export const saveSiteContent = (sb: SupabaseClient, content: SiteContent) =>
  sb.from("site_content").upsert({ id: 1, content, updated_at: new Date().toISOString() });

// ── team / mentors ──
export const saveTeamMember = (sb: SupabaseClient, m: TeamMember) =>
  sb.from("team_members").upsert({
    id: m.id, name: m.name, title: m.title, member_group: m.group, bio: m.bio,
    // undefined = "not loaded, leave the stored photo alone"; null = "clear it".
    ...(m.photoUrl === undefined ? {} : { photo_url: m.photoUrl }),
    vision: m.vision ?? null, links: m.links ?? {}, featured: m.featured, order_index: m.order, active: m.active,
    created_at: m.createdAt,
  });
/** id -> photo_url for the team, fetched only by the pages that display portraits. */
export async function fetchTeamPhotos(sb: SupabaseClient): Promise<Record<string, string | null>> {
  const { data } = await sb.from("team_members").select("id,photo_url");
  return Object.fromEntries((data ?? []).map((r: Row) => [r.id as string, (r.photo_url as string | null) ?? null]));
}

export const deleteTeamMember = (sb: SupabaseClient, id: string) => sb.from("team_members").delete().eq("id", id);

// ── books ──
export const saveBook = (sb: SupabaseClient, b: Book) =>
  sb.from("books").upsert({
    id: b.id, title: b.title, author: b.author, cover_url: b.coverUrl ?? null, blurb: b.blurb,
    link: b.link ?? null, order_index: b.order, active: b.active,
  });
export const deleteBook = (sb: SupabaseClient, id: string) => sb.from("books").delete().eq("id", id);

// ── articles ──
export const saveArticle = (sb: SupabaseClient, a: Article) =>
  sb.from("articles").upsert({
    id: a.id, title: a.title, excerpt: a.excerpt, content: a.content, cover_url: a.coverUrl ?? null,
    images: a.images ?? [], author_id: a.authorId || null, author_name: a.authorName, published: a.published,
    created_at: a.createdAt, updated_at: a.updatedAt,
  });

// Written SEPARATELY (best-effort) so a not-yet-migrated `archived` column can't block article saves.
export const setArticleArchived = (sb: SupabaseClient, id: string, archived: boolean) =>
  sb.from("articles").update({ archived }).eq("id", id);
export const deleteArticle = (sb: SupabaseClient, id: string) => sb.from("articles").delete().eq("id", id);

// ── announcements ──
export const saveAnnouncement = (sb: SupabaseClient, a: Announcement) =>
  sb.from("announcements").upsert({
    id: a.id, title: a.title, body: a.body, target_role: a.targetRole, pinned: a.pinned,
    published: a.published, author_id: a.authorId || null, author_name: a.authorName,
    created_at: a.createdAt, updated_at: a.updatedAt,
  });
export const deleteAnnouncement = (sb: SupabaseClient, id: string) => sb.from("announcements").delete().eq("id", id);

// ── faqs ──
export const saveFaq = (sb: SupabaseClient, f: Faq) =>
  sb.from("faqs").upsert({
    id: f.id, question: f.question, answer: f.answer, order_index: f.order,
    published: f.published, created_at: f.createdAt, updated_at: f.updatedAt,
  });
export const deleteFaq = (sb: SupabaseClient, id: string) => sb.from("faqs").delete().eq("id", id);

// ── idea of the day ──
export const saveIdea = (sb: SupabaseClient, i: DailyIdea) =>
  sb.from("daily_ideas").upsert({
    id: i.id, title: i.title, body: i.body, track_id: i.trackId, question: i.question, options: i.options,
    target_role: i.targetRole, show_on: i.showOn, order_index: i.order, active: i.active,
    created_at: i.createdAt, updated_at: i.updatedAt,
  });
export const deleteIdea = (sb: SupabaseClient, id: string) => sb.from("daily_ideas").delete().eq("id", id);

/** False when the ideas table does not exist yet (the 2026-11-04 migration has not run). */
export async function ideasTableReady(sb: SupabaseClient): Promise<boolean> {
  const { error } = await sb.from("daily_ideas").select("id", { head: true, count: "exact" }).limit(1);
  return !error || !(error.code === "42P01" || error.code === "PGRST205" || /daily_ideas/.test(error.message));
}

// ── leaderboard ──
/**
 * The top learners of one track plus the caller's own row, ranked in the database
 * (public.leaderboard). null when the function is not there yet; the store then
 * ranks the profiles it already holds.
 */
export async function fetchLeaderboard(sb: SupabaseClient, role: Role, limit = 5): Promise<LeaderboardEntry[] | null> {
  const { data, error } = await sb.rpc("leaderboard", { p_role: role, p_limit: limit });
  if (error) {
    console.error("[supabase] leaderboard", error.message);
    return null;
  }
  return ((data ?? []) as Row[]).map((r) => ({
    userId: r.user_id, name: r.name ?? "", username: r.username ?? undefined, avatarUrl: r.avatar_url ?? null,
    credits: Number(r.credits ?? 0), rank: Number(r.rank ?? 0), total: Number(r.total ?? 0),
  }));
}

// ── privacy policy (site_pages singleton, id = 1) ──
export const savePrivacyPolicy = (sb: SupabaseClient, text: string) =>
  sb.from("site_pages").upsert({ id: 1, privacy_policy: text, updated_at: new Date().toISOString() });

// ── enrollment renew: reset the access timer (course auto-expiry) ──
export const reEnroll = (sb: SupabaseClient, userId: string, courseId: string) =>
  sb.from("enrollments").upsert(
    { user_id: userId, course_id: courseId, enrolled_at: new Date().toISOString() },
    { onConflict: "user_id,course_id" },
  );

/** All payments (admins read every row via RLS). Used by the live payments dashboard. */
export async function fetchPayments(sb: SupabaseClient): Promise<Payment[]> {
  const { data } = await sb.from("payments").select("*").order("created_at", { ascending: false });
  return ((data ?? []) as Row[]).map(mapPayment);
}

// ── discussion comments ──
export const insertComment = (sb: SupabaseClient, c: PostComment) =>
  sb.from("post_comments").insert({
    id: c.id, post_id: c.postId, parent_id: c.parentId, user_id: c.userId, user_name: c.userName,
    user_role: c.userRole, text: c.text, mentions: c.mentions, created_at: c.createdAt,
  });
export const updateComment = (sb: SupabaseClient, id: string, text: string) =>
  sb.from("post_comments").update({ text, edited_at: new Date().toISOString() }).eq("id", id);
export const deleteComment = (sb: SupabaseClient, id: string) => sb.from("post_comments").delete().eq("id", id);
export const setCommentLike = (sb: SupabaseClient, commentId: string, userId: string, liked: boolean) =>
  liked
    ? sb.from("comment_likes").upsert({ comment_id: commentId, user_id: userId }, { onConflict: "comment_id,user_id" })
    : sb.from("comment_likes").delete().eq("comment_id", commentId).eq("user_id", userId);

// ── per-video discussion comments ──
export const insertVideoComment = (sb: SupabaseClient, c: VideoComment) =>
  sb.from("video_comments").insert({
    id: c.id, video_id: c.videoId, course_id: c.courseId, parent_id: c.parentId, user_id: c.userId,
    user_name: c.userName, user_role: c.userRole, text: c.text, mentions: c.mentions, created_at: c.createdAt,
  });
export const updateVideoComment = (sb: SupabaseClient, id: string, text: string, mentions: string[]) =>
  sb.from("video_comments").update({ text, mentions, edited_at: new Date().toISOString() }).eq("id", id);
export const deleteVideoComment = (sb: SupabaseClient, id: string) => sb.from("video_comments").delete().eq("id", id);
export const setVideoCommentLike = (sb: SupabaseClient, commentId: string, userId: string, liked: boolean) =>
  liked
    ? sb.from("video_comment_likes").upsert({ comment_id: commentId, user_id: userId }, { onConflict: "comment_id,user_id" })
    : sb.from("video_comment_likes").delete().eq("comment_id", commentId).eq("user_id", userId);

// ── notifications ──
export const insertNotification = (sb: SupabaseClient, n: AppNotification) =>
  sb.from("notifications").insert({
    id: n.id, user_id: n.userId, type: n.type, actor_id: n.actorId, actor_name: n.actorName,
    video_id: n.videoId ?? null, course_id: n.courseId ?? null,
    post_id: n.postId ?? null, comment_id: n.commentId ?? null, preview: n.preview, read: n.read, created_at: n.createdAt,
  });
export const markNotificationRead = (sb: SupabaseClient, id: string) =>
  sb.from("notifications").update({ read: true }).eq("id", id);
export const markAllNotificationsRead = (sb: SupabaseClient, userId: string) =>
  sb.from("notifications").update({ read: true }).eq("user_id", userId);

/**
 * Just the signed-in user's notifications — used by the bell's light polling.
 * null when the request failed, so a dropped connection doesn't empty the bell.
 */
export async function fetchNotifications(sb: SupabaseClient, userId: string): Promise<AppNotification[] | null> {
  const { data, error } = await sb
    .from("notifications")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) return null;
  return ((data ?? []) as Row[]).map(mapNotification);
}


// ─────────────────────────── reviews (2026-12-11) ───────────────────────────
const mapManualReview = (r: Row): ManualReview => ({
  id: r.id, courseId: r.course_id ?? null, authorName: r.author_name ?? "", authorTitle: r.author_title ?? "",
  stars: r.stars ?? 5, review: r.review ?? "", featured: r.featured ?? false, hidden: r.hidden ?? false, createdAt: r.created_at,
});
const mapTopicReview = (r: Row): TopicReview => ({
  id: r.id, source: r.source === "manual" ? "manual" : "learner", courseId: r.course_id ?? null, name: r.name ?? "",
  title: r.title ?? "", stars: Number(r.stars ?? 0), review: r.review ?? "", featured: !!r.featured, createdAt: r.created_at,
});

/**
 * Reviews anyone may read: one topic's (null = the featured ones of every topic,
 * for the home page). topic_reviews() applies the admin's choices (hidden reviews,
 * the topic's "all / featured / none" setting) and shows learners by first name
 * and last initial. null when the 2026-12-11 migration has not run.
 */
export async function fetchTopicReviews(sb: SupabaseClient, courseId: string | null): Promise<TopicReview[] | null> {
  const res = await sb.rpc("topic_reviews", { p_course_id: courseId });
  if (res.error) {
    if (!missingFunction(res.error)) console.error("[supabase] topic_reviews", res.error.message);
    return null;
  }
  return ((res.data ?? []) as Row[]).map(mapTopicReview);
}

/** Admin: every learner rating of one topic (with flags) and every hand-added review. */
export async function fetchAdminReviews(
  sb: SupabaseClient,
  courseId: string | null,
): Promise<{ ratings: CourseRating[]; manual: ManualReview[] | null }> {
  // courseId null = the general reviews (no topic), which only the home page shows.
  const manualQ = sb.from("manual_reviews").select("*").order("created_at", { ascending: false });
  const [ratings, manual] = await Promise.all([
    courseId
      ? sb.from("course_ratings").select("*").eq("course_id", courseId).order("created_at", { ascending: false })
      : Promise.resolve({ data: [] as Row[], error: null }),
    courseId ? manualQ.eq("course_id", courseId) : manualQ.is("course_id", null),
  ]);
  if (ratings.error) console.error("[supabase] course_ratings (admin)", ratings.error.message);
  if (manual.error) console.error("[supabase] manual_reviews", manual.error.message);
  return {
    ratings: ((ratings.data ?? []) as Row[]).map(mapCourseRating),
    manual: manual.error ? null : ((manual.data ?? []) as Row[]).map(mapManualReview),
  };
}

export const setRatingFlags = (sb: SupabaseClient, id: string, flags: { hidden?: boolean; featured?: boolean }) =>
  sb.from("course_ratings").update(flags).eq("id", id);

export const saveManualReview = (sb: SupabaseClient, r: ManualReview) =>
  sb.from("manual_reviews").upsert({
    id: r.id, course_id: r.courseId, author_name: r.authorName, author_title: r.authorTitle, stars: r.stars,
    review: r.review, featured: r.featured, hidden: r.hidden, created_at: r.createdAt,
  });
export const deleteManualReview = (sb: SupabaseClient, id: string) => sb.from("manual_reviews").delete().eq("id", id);

// ─────────────────────────── announcements read state (2026-12-11) ───────────────────────────
/** When this learner last opened the Announcements page; null = never, or the table is missing. */
export async function fetchAnnouncementsSeenAt(sb: SupabaseClient, userId: string): Promise<string | null> {
  const res = await sb.from("announcement_seen").select("seen_at").eq("user_id", userId).maybeSingle();
  if (res.error) {
    console.error("[supabase] announcement_seen", res.error.message);
    return null;
  }
  return (res.data?.seen_at as string | undefined) ?? null;
}
export const markAnnouncementsSeen = (sb: SupabaseClient, userId: string, seenAt: string) =>
  sb.from("announcement_seen").upsert({ user_id: userId, seen_at: seenAt });
