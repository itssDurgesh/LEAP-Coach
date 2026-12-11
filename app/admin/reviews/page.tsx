"use client";

import * as React from "react";
import Link from "next/link";
import { Eye, EyeOff, Loader2, Pencil, Plus, Star, Trash2 } from "lucide-react";
import { AdminShell } from "@/components/admin/AdminShell";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Field, Input, Select, Textarea } from "@/components/ui/Field";
import { useApp, type AdminReviews } from "@/lib/store/AppProvider";
import type { ManualReview } from "@/lib/types";
import { cn } from "@/lib/utils";

export default function AdminReviewsPage() {
  return (
    <AdminShell
      title="Reviews"
      subtitle="Choose which reviews visitors see in the topic preview and on the home page, and add reviews collected offline"
      requires="content"
    >
      <ReviewsAdmin />
    </AdminShell>
  );
}

const GENERAL = "__general";
const newId = () => `rev_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const MODE_LABEL = { all: "Shows all reviews", featured: "Shows featured reviews only", hidden: "Reviews hidden" } as const;
const fmt = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

function Stars({ n }: { n: number }) {
  return (
    <span className="inline-flex gap-0.5" aria-label={`${n} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <Star key={i} className={cn("h-3.5 w-3.5", i <= n ? "fill-gold-400 text-gold-500" : "text-hair")} />
      ))}
    </span>
  );
}

function ReviewsAdmin() {
  const { courses, loadAdminReviews, setRatingFlags, saveManualReview, deleteManualReview } = useApp();
  const topics = React.useMemo(() => [...courses].sort((a, b) => a.title.localeCompare(b.title)), [courses]);
  const [topicId, setTopicId] = React.useState<string>(() => topics[0]?.id ?? GENERAL);
  const [data, setData] = React.useState<AdminReviews | null>(null);
  const [editing, setEditing] = React.useState<ManualReview | null>(null);
  const [error, setError] = React.useState("");
  const courseId = topicId === GENERAL ? null : topicId;
  const topic = courseId ? courses.find((c) => c.id === courseId) : undefined;

  const reload = React.useCallback(() => {
    setData(null);
    loadAdminReviews(courseId).then(setData);
    // loadAdminReviews changes with every store update; reload only when the topic changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [courseId]);
  React.useEffect(reload, [reload]);

  async function flag(id: string, flags: { hidden?: boolean; featured?: boolean }) {
    setError("");
    const r = await setRatingFlags(id, flags);
    if (!r.ok) return setError(r.error ?? "Could not save.");
    setData((d) => d && { ...d, ratings: d.ratings.map((x) => (x.id === id ? { ...x, ...flags } : x)) });
  }
  async function saveManual(m: ManualReview) {
    setError("");
    const r = await saveManualReview(m);
    if (!r.ok) return setError(r.error ?? "Could not save.");
    setEditing(null);
    setData((d) => d && {
      ...d,
      manual: d.manual?.some((x) => x.id === m.id) ? d.manual.map((x) => (x.id === m.id ? m : x)) : [m, ...(d.manual ?? [])],
    });
  }
  async function removeManual(m: ManualReview) {
    if (!confirm(`Delete the review by ${m.authorName || "this person"}? This cannot be undone.`)) return;
    setError("");
    const r = await deleteManualReview(m.id);
    if (!r.ok) return setError(r.error ?? "Could not delete.");
    setData((d) => d && { ...d, manual: (d.manual ?? []).filter((x) => x.id !== m.id) });
  }

  const blank = (): ManualReview => ({
    id: newId(), courseId, authorName: "", authorTitle: "", stars: 5, review: "", featured: false, hidden: false,
    createdAt: new Date().toISOString(),
  });

  return (
    <div className="space-y-6">
      <Card className="flex flex-wrap items-end gap-4 p-5">
        <Field label="Topic" className="min-w-[260px] flex-1">
          <Select value={topicId} onChange={(e) => { setTopicId(e.target.value); setEditing(null); }}>
            {topics.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}{c.published ? "" : " (draft)"}
              </option>
            ))}
            <option value={GENERAL}>General reviews (home page only)</option>
          </Select>
        </Field>
        {topic && (
          <p className="pb-3 text-sm text-muted">
            {MODE_LABEL[topic.reviewsMode ?? "all"]} in the preview ·{" "}
            <Link href={`/admin/courses/${topic.id}/edit`} className="font-semibold text-heading underline-offset-4 hover:underline">
              Change in the topic editor
            </Link>
          </p>
        )}
      </Card>

      <p className="text-sm text-muted">
        Featured reviews are listed first in the preview, and also appear on the home page. Hidden reviews are never shown.
        Ratings without words count towards the star average but are not listed.
      </p>

      {error && <p className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}

      {!data ? (
        <p className="flex items-center gap-2 text-sm text-muted">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading reviews
        </p>
      ) : (
        <>
          {courseId && (
            <section className="space-y-3">
              <h2 className="font-heading text-lg font-semibold text-heading">From learners ({data.ratings.length})</h2>
              {data.ratings.length === 0 ? (
                <Card className="p-5 text-sm text-muted">No learner has rated this topic yet.</Card>
              ) : (
                data.ratings.map((r) => {
                  const words = !!r.review?.trim();
                  return (
                    <Card key={r.id} className={cn("flex flex-wrap items-start gap-4 p-5", r.hidden && "opacity-60")}>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Stars n={r.stars} />
                          <span className="text-sm font-semibold text-heading">{r.name}</span>
                          {r.title && <span className="text-xs text-muted">{r.title}</span>}
                          <span className="text-xs text-muted">· {fmt(r.createdAt)}</span>
                          {r.featured && <Badge variant="gold">Featured</Badge>}
                          {r.hidden && <Badge variant="neutral">Hidden</Badge>}
                        </div>
                        <p className={cn("mt-2 whitespace-pre-line text-sm leading-6", words ? "text-heading" : "text-muted")}>
                          {words ? r.review : "Stars only, nothing written"}
                        </p>
                      </div>
                      {words && (
                        <div className="flex gap-2">
                          <Button size="sm" variant="outline" onClick={() => flag(r.id, { featured: !r.featured })}>
                            <Star className={cn("h-4 w-4", r.featured && "fill-gold-400 text-gold-500")} />
                            {r.featured ? "Unfeature" : "Feature"}
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => flag(r.id, { hidden: !r.hidden })}>
                            {r.hidden ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
                            {r.hidden ? "Show" : "Hide"}
                          </Button>
                        </div>
                      )}
                    </Card>
                  );
                })
              )}
            </section>
          )}

          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-heading text-lg font-semibold text-heading">
                Added by hand{data.manual ? ` (${data.manual.length})` : ""}
              </h2>
              {data.manual && !editing && (
                <Button size="sm" onClick={() => setEditing(blank())}>
                  <Plus className="h-4 w-4" /> Add a review
                </Button>
              )}
            </div>

            {data.manual === null ? (
              <Card className="p-5 text-sm text-muted">
                Adding reviews needs the 2026-12-11 database update
                (supabase/migrations/2026-12-11-topic-preview-reviews.sql). Run it in the Supabase SQL editor, then reload this page.
              </Card>
            ) : (
              <>
                {editing && <ManualForm value={editing} onCancel={() => setEditing(null)} onSave={saveManual} />}
                {data.manual.length === 0 && !editing && (
                  <Card className="p-5 text-sm text-muted">No reviews added by hand for this {courseId ? "topic" : "page"} yet.</Card>
                )}
                {data.manual.map((m) => (
                  <Card key={m.id} className={cn("flex flex-wrap items-start gap-4 p-5", m.hidden && "opacity-60")}>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Stars n={m.stars} />
                        <span className="text-sm font-semibold text-heading">{m.authorName || "No name"}</span>
                        {m.authorTitle && <span className="text-xs text-muted">{m.authorTitle}</span>}
                        {m.featured && <Badge variant="gold">Featured</Badge>}
                        {m.hidden && <Badge variant="neutral">Hidden</Badge>}
                      </div>
                      <p className="mt-2 whitespace-pre-line text-sm leading-6 text-heading">{m.review}</p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" onClick={() => saveManual({ ...m, featured: !m.featured })}>
                        <Star className={cn("h-4 w-4", m.featured && "fill-gold-400 text-gold-500")} />
                        {m.featured ? "Unfeature" : "Feature"}
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => saveManual({ ...m, hidden: !m.hidden })}>
                        {m.hidden ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
                        {m.hidden ? "Show" : "Hide"}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setEditing(m)} aria-label="Edit review">
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => removeManual(m)} aria-label="Delete review">
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </Card>
                ))}
              </>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function ManualForm({ value, onSave, onCancel }: { value: ManualReview; onSave: (m: ManualReview) => void; onCancel: () => void }) {
  const [m, setM] = React.useState(value);
  const [busy, setBusy] = React.useState(false);
  const set = (patch: Partial<ManualReview>) => setM((x) => ({ ...x, ...patch }));
  const ready = m.authorName.trim() && m.review.trim();
  return (
    <Card className="space-y-4 p-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" required>
          <Input value={m.authorName} onChange={(e) => set({ authorName: e.target.value })} placeholder="Ananya R." />
        </Field>
        <Field label="Role or place" hint="Optional, shown under the name">
          <Input value={m.authorTitle} onChange={(e) => set({ authorTitle: e.target.value })} placeholder="Product manager, Bengaluru" />
        </Field>
      </div>
      <Field label="Stars">
        <Select value={String(m.stars)} onChange={(e) => set({ stars: Number(e.target.value) })}>
          {[5, 4, 3, 2, 1].map((n) => (
            <option key={n} value={n}>
              {n} {n === 1 ? "star" : "stars"}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Review" required>
        <Textarea rows={4} value={m.review} onChange={(e) => set({ review: e.target.value })} />
      </Field>
      <label className="flex items-center gap-3 text-sm text-heading">
        <input type="checkbox" className="h-4 w-4 accent-gold-500" checked={m.featured} onChange={(e) => set({ featured: e.target.checked })} />
        Feature it (listed first, and shown on the home page)
      </label>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          disabled={!ready || busy}
          loading={busy}
          onClick={async () => {
            setBusy(true);
            await onSave({ ...m, authorName: m.authorName.trim(), authorTitle: m.authorTitle.trim(), review: m.review.trim() });
            setBusy(false);
          }}
        >
          Save review
        </Button>
      </div>
    </Card>
  );
}
