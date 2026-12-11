"use client";

import * as React from "react";
import { Plus, Pencil, Trash2, Check, X, Upload, BookOpen, EyeOff, Save } from "lucide-react";
import { AdminShell } from "@/components/admin/AdminShell";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { Input, Textarea, Field } from "@/components/ui/Field";
import { useApp } from "@/lib/store/AppProvider";
import { Book, SiteContent, SiteStat } from "@/lib/types";
import { uploadMedia } from "@/lib/supabase/storage";

export default function AdminHomepagePage() {
  return (
    <AdminShell title="Homepage" subtitle="Every word on the home page, section by section, and the book showcase" requires="homepage">
      <HomepageAdmin />
    </AdminShell>
  );
}

function HomepageAdmin() {
  const { siteContent, saveSiteContent } = useApp();
  return (
    <div className="max-w-3xl space-y-8">
      <SiteContentForm content={siteContent} onSave={saveSiteContent} />
      <BooksSection />
    </div>
  );
}

/* ───────────────────────── hero / stats / headings ───────────────────────── */

function SiteContentForm({
  content,
  onSave,
}: {
  content: SiteContent;
  onSave: (c: SiteContent) => Promise<{ ok: boolean; error?: string }>;
}) {
  const [form, setForm] = React.useState<SiteContent>(content);
  const [dirty, setDirty] = React.useState(false);
  const [saved, setSaved] = React.useState(false);
  const [error, setError] = React.useState("");
  // Resync from the store ONLY when there are no unsaved edits, so a background data
  // refresh (or the initial Supabase load) can never overwrite what the admin is typing.
  React.useEffect(() => {
    if (!dirty) setForm(content);
  }, [content, dirty]);

  // Every edit marks the form dirty (and therefore protected from resync).
  const update = (fn: (f: SiteContent) => SiteContent) => {
    setDirty(true);
    setForm(fn);
  };
  const set = (patch: Partial<SiteContent>) => update((f) => ({ ...f, ...patch }));
  // One item of a list field (hero cards, story scenes, feature cards).
  const setAt = <K extends "heroBadges" | "storySteps" | "features">(key: K, i: number, patch: Partial<SiteContent[K][number]>) =>
    update((f) => {
      const list = [...f[key]] as SiteContent[K][number][];
      list[i] = { ...list[i], ...patch } as SiteContent[K][number];
      return { ...f, [key]: list };
    });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    // Blank lines left in the one-per-line lists are dropped on save.
    const clean = (l: string[]) => l.map((x) => x.trim()).filter(Boolean);
    const res = await onSave({ ...form, professorHighlights: clean(form.professorHighlights), professorQuotes: clean(form.professorQuotes) });
    if (!res.ok) {
      setError(res.error ?? "Couldn't save — please try again.");
      return;
    }
    // Saved content is now the source of truth → allow resync again, and the full
    // object overwrites the previous one in state + the DB (site_content row id=1).
    setDirty(false);
    setSaved(true);
    setTimeout(() => setSaved(false), 2500);
  }

  return (
    <form onSubmit={submit}>
      <Card padded className="space-y-5">
        <div>
          <h2 className="font-heading text-lg font-bold text-heading">Hero</h2>
          <p className="text-sm text-muted">The headline area at the top of the home page.</p>
        </div>

        <Field label="Eyebrow (animated line after L·E·A·P)">
          <Input value={form.heroEyebrow} onChange={(e) => set({ heroEyebrow: e.target.value })} />
        </Field>

        <Field label="Headline">
          <Input value={form.heroTitle} onChange={(e) => set({ heroTitle: e.target.value })} />
        </Field>

        <Field label="Highlighted phrases" hint="Comma-separated phrases inside the headline to show in gold.">
          <Input
            value={form.heroHighlights.join(", ")}
            onChange={(e) => set({ heroHighlights: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) })}
            placeholder="Human Wisdom, High Performance Stars"
          />
        </Field>

        <Field label="Sub-headline">
          <Textarea value={form.heroSubtitle} onChange={(e) => set({ heroSubtitle: e.target.value })} />
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Professor name (hero card)">
            <Input value={form.professorName} onChange={(e) => set({ professorName: e.target.value })} />
          </Field>
          <Field label="Professor title (hero card)">
            <Input value={form.professorTitle} onChange={(e) => set({ professorTitle: e.target.value })} />
          </Field>
        </div>

        <Field label="Hero quote" hint="Shown under the hero video">
          <Textarea value={form.heroQuote} onChange={(e) => set({ heroQuote: e.target.value })} className="min-h-[64px]" />
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Main button">
            <Input value={form.heroPrimaryCta} onChange={(e) => set({ heroPrimaryCta: e.target.value })} />
          </Field>
          <Field label="Second button">
            <Input value={form.heroSecondaryCta} onChange={(e) => set({ heroSecondaryCta: e.target.value })} />
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          {[0, 1].map((i) => (
            <div key={i} className="space-y-3 rounded-2xl border border-hair p-4">
              <p className="text-sm font-semibold text-heading">Small card {i + 1} beside the video</p>
              <Field label="Title">
                <Input value={form.heroBadges[i]?.title ?? ""} onChange={(e) => setAt("heroBadges", i, { title: e.target.value })} />
              </Field>
              <Field label="Line under it">
                <Input value={form.heroBadges[i]?.text ?? ""} onChange={(e) => setAt("heroBadges", i, { text: e.target.value })} />
              </Field>
            </div>
          ))}
        </div>

        <StatsEditor
          title="Numbers under the hero"
          hint="The professor's figures shown below the headline."
          stats={form.heroStats}
          onChange={(heroStats) => set({ heroStats })}
        />
        <StatsEditor title="Stats bar" hint="The counters further down the page." stats={form.stats} onChange={(stats) => set({ stats })} />

        <Group title="How it works" hint="The three scenes that play while visitors scroll. Each keeps its own picture.">
          {[0, 1, 2].map((i) => (
            <div key={i} className="space-y-3 rounded-2xl border border-hair p-4">
              <p className="text-sm font-semibold text-heading">Scene {i + 1}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Tag">
                  <Input value={form.storySteps[i]?.tag ?? ""} onChange={(e) => setAt("storySteps", i, { tag: e.target.value })} />
                </Field>
                <Field label="Title">
                  <Input value={form.storySteps[i]?.title ?? ""} onChange={(e) => setAt("storySteps", i, { title: e.target.value })} />
                </Field>
              </div>
              <Field label="Text">
                <Textarea value={form.storySteps[i]?.text ?? ""} onChange={(e) => setAt("storySteps", i, { text: e.target.value })} className="min-h-[64px]" />
              </Field>
            </div>
          ))}
        </Group>

        <Group title="What you get" hint="The section with four cards.">
          <SectionFields form={form} set={set} tag="featuresTag" title="featuresTitle" text="featuresText" />
          {["Video lessons card", "AI tutor card", "Assessments card", "Tracks card"].map((name, i) => (
            <div key={i} className="space-y-3 rounded-2xl border border-hair p-4">
              <p className="text-sm font-semibold text-heading">{name}</p>
              <Field label="Title">
                <Input value={form.features[i]?.title ?? ""} onChange={(e) => setAt("features", i, { title: e.target.value })} />
              </Field>
              <Field label="Text">
                <Textarea value={form.features[i]?.text ?? ""} onChange={(e) => setAt("features", i, { text: e.target.value })} className="min-h-[64px]" />
              </Field>
            </div>
          ))}
        </Group>

        <Group
          title="Featured programs"
          hint="Choose which topics appear in Content Studio: open a topic and tick Feature on the home page. Visitors who press the link below see only topics set to Show to visitors."
        >
          <SectionFields form={form} set={set} tag="featuredTag" title="featuredTitle" />
          <Field label="Link to the catalog">
            <Input value={form.featuredCta} onChange={(e) => set({ featuredCta: e.target.value })} />
          </Field>
        </Group>

        <Group title="Meet your mentor" hint="Prof. Vishal Gupta's section.">
          <SectionFields form={form} set={set} tag="professorTag" title="professorHeading" />
          <Field label="Role">
            <Input value={form.professorRole} onChange={(e) => set({ professorRole: e.target.value })} />
          </Field>
          <Field label="Bio">
            <Textarea value={form.professorBio} onChange={(e) => set({ professorBio: e.target.value })} className="min-h-[140px]" />
          </Field>
          <Field label="Highlights" hint="One per line, shown with a tick.">
            <Textarea
              value={form.professorHighlights.join("\n")}
              onChange={(e) => set({ professorHighlights: e.target.value.split("\n") })}
              className="min-h-[110px]"
            />
          </Field>
          <Field label="Quotes" hint="One quote per line. Visitors see one at a time and can step through them.">
            <Textarea
              value={form.professorQuotes.join("\n")}
              onChange={(e) => set({ professorQuotes: e.target.value.split("\n") })}
              className="min-h-[110px]"
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-3">
            {(["linkedin", "youtube", "instagram"] as const).map((k) => (
              <Field key={k} label={{ linkedin: "LinkedIn link", youtube: "YouTube link", instagram: "Instagram link" }[k]} hint="Leave empty to hide">
                <Input
                  value={form.professorLinks[k]}
                  onChange={(e) => set({ professorLinks: { ...form.professorLinks, [k]: e.target.value } })}
                  placeholder="https://"
                />
              </Field>
            ))}
          </div>
          <StatsEditor
            title="Achievement figures"
            hint="The grid under the bio."
            stats={form.professorStats}
            onChange={(professorStats) => set({ professorStats })}
          />
        </Group>

        <Group title="Other sections" hint="Small label above each heading, then the heading.">
          <SectionFields form={form} set={set} tag="mentorsTag" title="mentorsHeading" text="mentorsSubheading" label="Team strip" />
          <SectionFields form={form} set={set} tag="testimonialsTag" title="testimonialsTitle" label="Reviews strip (shows featured reviews from Admin → Reviews)" />
          <SectionFields form={form} set={set} tag="booksTag" title="booksHeading" text="booksSubheading" label="Books" />
          <SectionFields form={form} set={set} tag="pricingTag" title="pricingTitle" text="pricingText" label="Pricing" />
          <SectionFields form={form} set={set} tag="faqTag" title="faqTitle" label="Questions" />
        </Group>

        <Group title="Closing call to action" hint="The navy panel at the end of the page.">
          <Field label="Title">
            <Input value={form.ctaTitle} onChange={(e) => set({ ctaTitle: e.target.value })} />
          </Field>
          <Field label="Phrase in gold" hint="Must appear in the title exactly as typed.">
            <Input value={form.ctaHighlight} onChange={(e) => set({ ctaHighlight: e.target.value })} />
          </Field>
          <Field label="Text">
            <Textarea value={form.ctaText} onChange={(e) => set({ ctaText: e.target.value })} className="min-h-[64px]" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Main button">
              <Input value={form.ctaPrimary} onChange={(e) => set({ ctaPrimary: e.target.value })} />
            </Field>
            <Field label="Second button">
              <Input value={form.ctaSecondary} onChange={(e) => set({ ctaSecondary: e.target.value })} />
            </Field>
          </div>
        </Group>

        <div className="flex items-center justify-end gap-3 border-t border-hair pt-4">
          {error && <span className="mr-auto text-sm font-medium text-red-600">{error}</span>}
          {saved && (
            <span className="inline-flex items-center gap-1.5 text-sm font-medium text-green-700">
              <Check className="h-4 w-4" /> Saved
            </span>
          )}
          <Button type="submit">
            <Save className="h-4 w-4" /> Save homepage
          </Button>
        </div>
      </Card>
    </form>
  );
}

/* ───────────────────────── form pieces ───────────────────────── */

function Group({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-4 border-t border-hair pt-5">
      <div>
        <h3 className="font-heading font-semibold text-heading">{title}</h3>
        {hint && <p className="text-sm text-muted">{hint}</p>}
      </div>
      {children}
    </div>
  );
}

type TextKey = { [K in keyof SiteContent]: SiteContent[K] extends string ? K : never }[keyof SiteContent];

/** Tag, heading and (optionally) the line under it, for one section. */
function SectionFields({
  form,
  set,
  tag,
  title,
  text,
  label,
}: {
  form: SiteContent;
  set: (patch: Partial<SiteContent>) => void;
  tag: TextKey;
  title: TextKey;
  text?: TextKey;
  label?: string;
}) {
  return (
    <div className="space-y-3">
      {label && <p className="text-sm font-semibold text-heading">{label}</p>}
      <div className="grid gap-3 sm:grid-cols-[180px_minmax(0,1fr)]">
        <Field label="Label">
          <Input value={form[tag]} onChange={(e) => set({ [tag]: e.target.value })} />
        </Field>
        <Field label="Heading">
          <Input value={form[title]} onChange={(e) => set({ [title]: e.target.value })} />
        </Field>
      </div>
      {text && (
        <Field label="Line under the heading">
          <Input value={form[text]} onChange={(e) => set({ [text]: e.target.value })} />
        </Field>
      )}
    </div>
  );
}

/** A list of figures (value + label) with add and remove. */
function StatsEditor({
  title,
  hint,
  stats,
  onChange,
}: {
  title: string;
  hint: string;
  stats: SiteStat[];
  onChange: (stats: SiteStat[]) => void;
}) {
  const setStat = (i: number, patch: Partial<SiteStat>) => onChange(stats.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  return (
    <div className="border-t border-hair pt-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="font-heading font-semibold text-heading">{title}</h3>
          <p className="text-sm text-muted">{hint}</p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => onChange([...stats, { value: "", label: "" }])}>
          <Plus className="h-4 w-4" /> Add
        </Button>
      </div>
      <div className="mt-4 space-y-3">
        {stats.map((s, i) => (
          <div key={i} className="flex items-end gap-3">
            <Field label={i === 0 ? "Value" : undefined} className="w-28">
              <Input value={s.value} onChange={(e) => setStat(i, { value: e.target.value })} placeholder="40+" />
            </Field>
            <Field label={i === 0 ? "Label" : undefined} className="flex-1">
              <Input value={s.label} onChange={(e) => setStat(i, { label: e.target.value })} placeholder="Coaching topics" />
            </Field>
            <button
              type="button"
              onClick={() => onChange(stats.filter((_, j) => j !== i))}
              className="mb-1 grid h-9 w-9 shrink-0 place-items-center rounded-lg text-faint hover:bg-red-50 hover:text-red-600"
              aria-label="Remove"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ───────────────────────────── books ───────────────────────────── */

const blankBook = (order: number): Book => ({
  id: `bk_${Date.now()}`,
  title: "",
  author: "",
  coverUrl: "",
  blurb: "",
  link: "",
  order,
  active: true,
});

function BooksSection() {
  const { books, saveBook, deleteBook } = useApp();
  const [editing, setEditing] = React.useState<Book | null>(null);
  const sorted = [...books].sort((a, b) => a.order - b.order);

  return (
    <Card padded className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-heading text-lg font-bold text-heading">Book showcase</h2>
          <p className="text-sm text-muted">Books shown on the landing page and About page.</p>
        </div>
        <Button onClick={() => setEditing(blankBook(books.length))}>
          <Plus className="h-4 w-4" /> Add book
        </Button>
      </div>

      {sorted.length === 0 && <p className="text-sm text-muted">No books yet.</p>}

      <div className="space-y-3">
        {sorted.map((b) => (
          <div key={b.id} className="flex items-center gap-4 rounded-xl border border-hair bg-surface p-3">
            <div className="grid h-16 w-12 shrink-0 place-items-center overflow-hidden rounded-md bg-gradient-to-br from-navy-700 to-navy-900">
              {b.coverUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={b.coverUrl} alt={b.title} className="h-full w-full object-cover" />
              ) : (
                <BookOpen className="h-5 w-5 text-gold-400" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-heading font-semibold text-heading">{b.title || "Untitled"}</p>
                {!b.active && <Badge variant="neutral"><EyeOff className="h-3 w-3" /> Hidden</Badge>}
              </div>
              <p className="text-sm text-muted">{b.author}</p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button onClick={() => setEditing(b)} title="Edit" className="grid h-8 w-8 place-items-center rounded-lg text-faint hover:bg-surface-2 hover:text-heading">
                <Pencil className="h-4 w-4" />
              </button>
              <button
                onClick={() => {
                  if (confirm(`Delete "${b.title}"?`)) deleteBook(b.id);
                }}
                title="Delete"
                className="grid h-8 w-8 place-items-center rounded-lg text-faint hover:bg-red-50 hover:text-red-600"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          </div>
        ))}
      </div>

      <Modal
        open={!!editing}
        onClose={() => setEditing(null)}
        title={editing && books.some((b) => b.id === editing.id) ? "Edit book" : "Add book"}
      >
        {editing && (
          <BookForm
            book={editing}
            onSave={(b) => {
              saveBook(b);
              setEditing(null);
            }}
            onCancel={() => setEditing(null)}
          />
        )}
      </Modal>
    </Card>
  );
}

function BookForm({ book, onSave, onCancel }: { book: Book; onSave: (b: Book) => void; onCancel: () => void }) {
  const [form, setForm] = React.useState<Book>(book);
  const set = (patch: Partial<Book>) => setForm((f) => ({ ...f, ...patch }));
  const fileRef = React.useRef<HTMLInputElement>(null);

  function onPickFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    void uploadMedia(file, "book-covers").then((r) => set({ coverUrl: r.url }));
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSave(form);
      }}
      className="space-y-4 p-6"
    >
      <Field label="Title" required>
        <Input value={form.title} onChange={(e) => set({ title: e.target.value })} required />
      </Field>
      <Field label="Author">
        <Input value={form.author} onChange={(e) => set({ author: e.target.value })} placeholder="Prof. Vishal Gupta" />
      </Field>
      <Field label="Cover image URL" hint="Paste a URL, or upload below.">
        <Input value={form.coverUrl ?? ""} onChange={(e) => set({ coverUrl: e.target.value })} placeholder="https://…" />
      </Field>
      <div>
        <input ref={fileRef} type="file" accept="image/*" onChange={onPickFile} className="hidden" />
        <Button type="button" variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
          <Upload className="h-4 w-4" /> Upload cover
        </Button>
      </div>
      <Field label="Blurb">
        <Textarea value={form.blurb} onChange={(e) => set({ blurb: e.target.value })} className="min-h-[80px]" />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Link">
          <Input value={form.link ?? ""} onChange={(e) => set({ link: e.target.value })} placeholder="https://…" />
        </Field>
        <Field label="Display order">
          <Input type="number" value={form.order} onChange={(e) => set({ order: Number(e.target.value) })} />
        </Field>
      </div>
      <label className="flex items-center gap-2 text-sm font-medium text-heading">
        <input type="checkbox" checked={form.active} onChange={(e) => set({ active: e.target.checked })} className="h-4 w-4 accent-gold-500" />
        Show on the public site
      </label>
      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button type="submit">Save book</Button>
      </div>
    </form>
  );
}
