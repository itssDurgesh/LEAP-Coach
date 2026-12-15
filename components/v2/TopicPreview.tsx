"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, ClipboardCheck, Clock, Loader2, Play, Star, X } from "lucide-react";
import { CourseThumb } from "@/components/CourseThumb";
import { CheckoutModal } from "@/components/CheckoutModal";
import { LevelChip, SegTabs, v2Button } from "@/components/v2/ui";
import { useApp } from "@/lib/store/AppProvider";
import { rememberReturnTo } from "@/lib/return-to";
import { courseCategories, roleLabel, type Course, type TopicReview } from "@/lib/types";
import { cn, formatClock, formatDuration, formatINR } from "@/lib/utils";

type Tab = "about" | "contents" | "reviews";

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Where a topic's own page lives, and the catalog link that reopens this preview. */
export const topicPageHref = (c: Pick<Course, "slug">) => `/courses/${c.slug}`;
export const topicPreviewHref = (c: Pick<Course, "slug">) => `/courses?topic=${encodeURIComponent(c.slug)}`;

/**
 * The topic preview: what a visitor reads before enrolling. Description and what
 * they will learn, the full list of sessions, and the reviews the admin allows,
 * with one enroll button that stays in view. Opens from any topic card.
 */
export function TopicPreview({ course, onClose }: { course: Course | null; onClose: () => void }) {
  if (!course) return null;
  // Keyed so switching topics starts on the first tab with fresh reviews.
  return <PreviewDialog key={course.id} course={course} onClose={onClose} />;
}

function PreviewDialog({ course: c, onClose }: { course: Course; onClose: () => void }) {
  const router = useRouter();
  const { currentUser, tracks, isEnrolled, hasAccess, courseExpiresAt, enrollFree, loadTopicReviews } = useApp();
  const [tab, setTab] = React.useState<Tab>("about");
  const [reviews, setReviews] = React.useState<TopicReview[] | null>(null);
  const [checkout, setCheckout] = React.useState(false);
  const panel = React.useRef<HTMLDivElement>(null);
  const titleId = React.useId();

  const reviewsShown = (c.reviewsMode ?? "all") !== "hidden";
  React.useEffect(() => {
    if (!reviewsShown) return;
    let active = true;
    loadTopicReviews(c.id).then((list) => active && setReviews(list));
    return () => {
      active = false;
    };
    // loadTopicReviews changes with every store update; one read per opening is enough.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.id, reviewsShown]);

  // Dialog behaviour: Escape closes, Tab stays inside, the page behind does not
  // scroll, and focus goes back to the card that opened it.
  React.useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (checkout) return; // the checkout window on top handles its own keys
      if (e.key === "Escape") onClose();
      if (e.key !== "Tab" || !panel.current) return;
      const items = panel.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      opener?.focus?.();
    };
  }, [onClose, checkout]);

  const seconds = c.videos.reduce((s, v) => s + v.durationSeconds, 0);
  const sessions = c.videos.slice().sort((a, b) => a.order - b.order);
  const learn = (c.learnPoints ?? []).filter((p) => p.trim());
  const audience = courseCategories(c);

  // ── The one action ──
  const enrolled = !!currentUser && isEnrolled(c.id);
  const expiresAt = currentUser ? courseExpiresAt(c.id) : null;
  const expired = !!expiresAt && Date.parse(expiresAt) < Date.now();
  const access = !!currentUser && hasAccess(c.id);
  const openTopic = () => router.push(topicPageHref(c));

  function enroll() {
    if (!currentUser) {
      // Back to this preview once signed in, so the visitor can finish enrolling.
      rememberReturnTo(topicPreviewHref(c));
      router.push("/login");
      return;
    }
    if (!expired && (c.price === 0 || access)) {
      enrollFree(c.id);
      openTopic();
      return;
    }
    setCheckout(true);
  }

  let action: React.ReactNode;
  if (currentUser?.isAdmin) {
    action = <span className="text-sm font-medium text-muted">Admins see the preview only</span>;
  } else if (enrolled && !expired) {
    action = (
      <Link href={topicPageHref(c)} className={v2Button("primary")}>
        <Play className="h-4 w-4 fill-current" /> Continue learning
      </Link>
    );
  } else {
    const label = expired ? `Renew · ${formatINR(c.price)}` : access || c.price === 0 ? "Enroll for free" : "Enroll now";
    action = (
      <button type="button" onClick={enroll} className={v2Button("primary")}>
        {label}
      </button>
    );
  }

  const tabs: { id: Tab; label: string }[] = [
    { id: "about", label: "About" },
    { id: "contents", label: `Contents (${sessions.length})` },
    ...(reviewsShown ? [{ id: "reviews" as const, label: "Reviews" }] : []),
  ];

  return (
    // data-lenis-prevent: the home page's smooth scroll (Lenis) otherwise takes every
    // wheel event and scrolls the page behind, so the session list never moves.
    <div data-lenis-prevent className="app-v2 fixed inset-0 z-50 !m-0 flex items-end justify-center sm:items-center sm:p-6">
      <div aria-hidden className="absolute inset-0 animate-fade-in bg-navy-950/55" onClick={onClose} />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="relative z-10 flex max-h-[92dvh] w-full animate-fade-up flex-col overflow-hidden rounded-t-[24px] bg-card text-heading shadow-v2-lift focus:outline-none sm:max-h-[88dvh] sm:max-w-[880px] sm:rounded-[24px]"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close preview"
          className="absolute right-4 top-4 z-10 grid h-9 w-9 place-items-center rounded-full bg-card/90 text-heading shadow-v2-soft transition-colors duration-200 hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-500"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
          {/* ── Header ── */}
          <div className="flex flex-col gap-6 p-6 sm:flex-row sm:items-start sm:p-8">
            <CourseThumb
              accent={c.accent}
              category={c.category}
              title={c.title}
              src={c.thumbnailUrl}
              rounded="rounded-2xl"
              className="aspect-[16/10] w-full shrink-0 sm:w-[280px]"
            />
            <div className="min-w-0 flex-1 space-y-3 sm:pr-8">
              <div className="flex flex-wrap items-center gap-2">
                <LevelChip trackId={c.tracks[0]} tracks={tracks} />
                <span className="text-xs font-medium text-muted">{c.level}</span>
              </div>
              <h2 id={titleId} className="text-balance font-heading text-[26px] font-semibold leading-8 tracking-[-0.015em]">
                {c.title}
              </h2>
              {c.instructorName && (
                <p className="text-sm text-v2-body">
                  By <span className="font-semibold text-heading">{c.instructorName}</span>
                  {c.instructorTitle && `, ${c.instructorTitle}`}
                </p>
              )}
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] font-medium tabular-nums text-muted">
                <span className="inline-flex items-center gap-1">
                  <Star className="h-3.5 w-3.5 fill-gold-400 text-gold-600" />
                  {c.ratingCount > 0 ? (
                    <>
                      <span className="font-semibold text-heading">{c.rating.toFixed(1)}</span> ({c.ratingCount})
                    </>
                  ) : (
                    "New"
                  )}
                </span>
                {seconds > 0 && <span>· {formatDuration(seconds)}</span>}
                <span>· {count(sessions.length, "session")}</span>
                {c.enrolledCount > 0 && <span>· {c.enrolledCount.toLocaleString("en-IN")} enrolled</span>}
              </p>
              <div className="pt-1">
                <p className="text-xs font-medium text-muted">Made for</p>
                <ul className="mt-1.5 flex flex-wrap gap-2">
                  {audience.map((r) => (
                    <li key={r} className="rounded-full bg-v2-gold-soft px-3 py-1 text-xs font-semibold text-v2-gold-text">
                      {roleLabel(r)}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>

          {/* ── Tabs ── */}
          <div className="border-t border-hair px-6 pb-8 pt-5 sm:px-8">
            <SegTabs tabs={tabs} value={tab} onChange={setTab} />

            <div className="mt-6">
              {tab === "about" && (
                <div className="space-y-7">
                  {c.description.trim() && (
                    <p className="max-w-[68ch] whitespace-pre-line text-[15px] leading-7 text-v2-body">{c.description.trim()}</p>
                  )}
                  {learn.length > 0 && (
                    <section>
                      <h3 className="font-heading text-lg font-semibold">What you&rsquo;ll learn</h3>
                      <ul className="mt-3 grid gap-x-8 gap-y-3 sm:grid-cols-2">
                        {learn.map((p, i) => (
                          <li key={i} className="flex gap-3 text-[15px] leading-6 text-v2-body">
                            <Check className="mt-1 h-4 w-4 shrink-0 text-v2-gold-text" strokeWidth={2.5} />
                            {p}
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}
                  {c.instructorBio.trim() && (
                    <section>
                      <h3 className="font-heading text-lg font-semibold">Your instructor</h3>
                      <p className="mt-2 max-w-[68ch] whitespace-pre-line text-[15px] leading-7 text-v2-body">{c.instructorBio.trim()}</p>
                    </section>
                  )}
                </div>
              )}

              {tab === "contents" && (
                <div>
                  <p className="text-sm text-muted tabular-nums">
                    {count(sessions.length, "session")}
                    {c.assignments.length > 0 && `, ${count(c.assignments.length, "checkpoint")}`}
                    {seconds > 0 && ` · ${formatDuration(seconds)} in total`}
                  </p>
                  <ol className="mt-3 divide-y divide-hair overflow-hidden rounded-2xl border border-hair">
                    {sessions.map((v, i) => {
                      const checkpoint = c.assignments.find((a) => a.afterVideoOrder === v.order);
                      return (
                        <React.Fragment key={v.id}>
                          <li className="flex items-center gap-4 px-4 py-3">
                            <span className="w-6 shrink-0 text-right font-mono text-xs tabular-nums text-muted">{i + 1}</span>
                            <span className="min-w-0 flex-1 text-[15px] leading-6">{v.title}</span>
                            {v.durationSeconds > 0 && (
                              <span className="inline-flex shrink-0 items-center gap-1 font-mono text-xs tabular-nums text-muted">
                                <Clock className="h-3.5 w-3.5" /> {formatClock(v.durationSeconds)}
                              </span>
                            )}
                          </li>
                          {checkpoint && (
                            <li className="flex items-center gap-4 bg-surface px-4 py-2.5">
                              <span className="flex w-6 shrink-0 justify-end text-muted">
                                <ClipboardCheck className="h-4 w-4" />
                              </span>
                              <span className="min-w-0 flex-1 text-sm text-v2-body">
                                Checkpoint{checkpoint.title ? `: ${checkpoint.title}` : ""}
                              </span>
                            </li>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </ol>
                </div>
              )}

              {tab === "reviews" && <ReviewsList course={c} reviews={reviews} />}
            </div>
          </div>
        </div>

        {/* ── Enroll bar, always in view ── */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-hair bg-card px-6 py-4 sm:px-8">
          <div>
            <p className="font-heading text-xl font-semibold tabular-nums">{c.price > 0 ? formatINR(c.price) : "Free"}</p>
            <p className="text-xs text-muted">{c.price > 0 ? "One-time, one year of access" : "No payment needed"}</p>
          </div>
          <div className="flex items-center gap-3">
            {currentUser && !currentUser.isAdmin && !enrolled && (
              <Link href={topicPageHref(c)} className="text-sm font-semibold text-v2-body underline-offset-4 hover:text-heading hover:underline">
                Full topic page
              </Link>
            )}
            {action}
          </div>
        </div>
      </div>

      {checkout && (
        <CheckoutModal
          course={c}
          open
          onClose={() => setCheckout(false)}
          onComplete={() => {
            setCheckout(false);
            openTopic();
          }}
        />
      )}
    </div>
  );
}

function Stars({ n, className }: { n: number; className?: string }) {
  return (
    <span className={cn("inline-flex gap-0.5", className)} aria-label={`${n} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <Star key={i} className={cn("h-3.5 w-3.5", i <= n ? "fill-gold-400 text-gold-600" : "text-v2-line-strong")} />
      ))}
    </span>
  );
}

function ReviewsList({ course: c, reviews }: { course: Course; reviews: TopicReview[] | null }) {
  if (reviews === null) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading reviews
      </p>
    );
  }
  return (
    <div className="space-y-5">
      {c.ratingCount > 0 && (
        <div className="flex items-center gap-4">
          <span className="font-heading text-4xl font-semibold tabular-nums">{c.rating.toFixed(1)}</span>
          <div>
            <Stars n={Math.round(c.rating)} />
            <p className="mt-1 text-xs text-muted">
              {count(c.ratingCount, "rating")} from learners
            </p>
          </div>
        </div>
      )}
      {reviews.length === 0 ? (
        <p className="text-[15px] text-v2-body">No written reviews yet.</p>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2">
          {reviews.map((r) => (
            <li key={r.id} className="rounded-2xl border border-hair p-5">
              <Stars n={r.stars} />
              <p className="mt-3 whitespace-pre-line text-[15px] leading-6 text-heading">{r.review}</p>
              <p className="mt-4 text-sm font-semibold">{r.name}</p>
              {r.title && <p className="text-xs text-muted">{r.title}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
