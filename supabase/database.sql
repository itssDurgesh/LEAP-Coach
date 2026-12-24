-- ═════════════════════════════════════════════════════════════════════════════
-- LEAP Coach — THE database schema (single source of truth)
-- ─────────────────────────────────────────────────────────────────────────────
-- Run this ONE file in the Supabase SQL editor. It is:
--   • COMPLETE   — every table, index, policy, trigger and function the app,
--                  the payment server and the Telegram bot need. There are no
--                  other required SQL files.
--   • IDEMPOTENT — safe to re-run any number of times (create if not exists /
--                  add column if not exists / drop-then-create policies). Re-run
--                  it after every schema-touching app update.
--   • SEED-FREE  — it creates NO demo content. The only rows it inserts are two
--                  structural singletons the app expects (pricing_tiers id=1,
--                  site_pages id=1); both use ON CONFLICT DO NOTHING so your
--                  edited values are never overwritten. All real content
--                  (topics, team, articles, FAQs, announcements, coupons…) is
--                  created in the app: Admin → Content Studio.
--
-- Auth model: Clerk (not Supabase Auth). The Clerk user id (text) is the
-- profiles primary key; Supabase validates Clerk session tokens via Third-Party
-- Auth, so `auth.jwt() ->> 'sub'` inside policies is the Clerk user id.
--
-- Performance notes baked in below:
--   • RLS predicates wrap auth.jwt()/is_admin() in scalar sub-selects —
--     `(select …)` — so Postgres evaluates them ONCE PER QUERY instead of once
--     per row (the standard Supabase RLS optimization).
--   • Every foreign key used by a join or per-user query has an index
--     (Postgres does not auto-index FKs).
-- ═════════════════════════════════════════════════════════════════════════════


-- ─────────────────────────────────────────────────────────────────────────────
-- 1. EXTENSIONS & HELPERS
-- ─────────────────────────────────────────────────────────────────────────────
create extension if not exists "pgcrypto";


-- ─────────────────────────────────────────────────────────────────────────────
-- 2. IDENTITY
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.profiles (
  id                        text primary key,              -- Clerk user id (e.g. user_2ab…)
  name                      text,
  email                     text unique,
  username                  text,                          -- unique @handle (discussion board)
  role                      text check (role in ('student','professional','entrepreneur')),
  avatar_url                text,
  headline                  text,                          -- short profile tagline
  bio                       text,                          -- "about me"
  age                       int,
  gender                    text check (gender in ('male','female','non_binary','prefer_not')),
  phone                     text,
  phone_verified            boolean default false,
  company                   text,
  nationality               text,
  region                    text,
  learning_credits          int default 0,
  topic_credits             jsonb default '{}',            -- courseId -> best credit earned (0–100)
  subscription_plan         text default 'none' check (subscription_plan in ('none','all_access','per_course')),
  subscription_valid_until  timestamptz,
  banned                    boolean default false,
  email_opt_out             boolean default false,         -- excluded from broadcast emails (unsubscribe link)
  is_admin                  boolean default false,
  permissions               jsonb,                         -- null = full owner; array = sub-admin scope
  created_at                timestamptz default now(),
  last_active_at            timestamptz default now()
);

-- Case-insensitive unique @handles (multiple NULLs allowed).
create unique index if not exists profiles_username_key on public.profiles (lower(username));

-- RLS helper: is the current user an admin? Declared STABLE so the planner can
-- cache it within a statement; policies below additionally wrap calls in
-- (select …) so it runs once per query. It is defined here, after the table it
-- reads, because a SQL function's body is checked when it is created: declared
-- before `profiles` existed, it made this file fail on a brand-new database.
create or replace function public.is_admin()
returns boolean language sql security definer set search_path = public stable as $$
  select coalesce((select is_admin from public.profiles where id = (auth.jwt() ->> 'sub')), false);
$$;

-- Authentication is handled by Clerk — there is no auth.users trigger. The app
-- provisions a profile row (db.ensureProfile) on first sign-in, permitted by the
-- "profiles insert self" policy below. Drop any stale Supabase-auth remnants.
drop trigger if exists on_auth_user_created on auth.users;
drop function if exists public.handle_new_user();


-- ─────────────────────────────────────────────────────────────────────────────
-- 3. CONTENT
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.leadership_tracks (
  id    text primary key,
  label text not null
);

create table if not exists public.courses (
  id                   text primary key,
  slug                 text unique not null,
  title                text not null,
  description          text,
  category             text check (category in ('student','professional','entrepreneur')),
  categories           text[] default '{}',     -- multi-category support
  instructor_name      text,
  instructor_title     text,
  instructor_bio       text,
  instructor_initials  text,
  hashtags             text[] default '{}',
  tracks               text[] default '{}',
  level                text,
  rating               numeric default 0,
  rating_count         int default 0,
  enrolled_count       int default 0,
  purchase_count       int default 0,
  price                int default 0,
  trending             boolean default false,
  published            boolean default false,
  accent               int default 0,
  thumbnail_url        text,                    -- uploaded cover image
  workbook_name        text,                    -- final workbook (PDF/DOCX)
  workbook_url         text,
  pending_approval     boolean default false,   -- sub-admin submission awaiting owner
  submitted_by         text,                    -- Clerk user id of the submitting sub-admin
  access_duration_days int,                     -- optional à-la-carte override (null/0 = 1 year)
  created_at           timestamptz default now()
);

create table if not exists public.videos (
  id               text primary key,
  course_id        text references public.courses (id) on delete cascade,
  title            text,
  order_index      int,
  duration_seconds int,
  mux_playback_id  text,
  transcript       text,
  summary          text,
  notes_pdf_url    text,
  notes_file_url   text,                        -- uploaded class-notes file
  audio_url        text,                        -- set when the session is an audio recording, not a video
  audio_name       text,                        -- the uploaded audio file's name
  resources        jsonb default '[]'           -- per-session files / links: [{id,title,type,url}]
);

create table if not exists public.assignments (
  id                text primary key,
  course_id         text references public.courses (id) on delete cascade,
  after_video_order int,
  title             text
);

create table if not exists public.questions (
  id             text primary key,
  assignment_id  text references public.assignments (id) on delete cascade,
  type           text check (type in ('mcq','fill_blank')),
  prompt         text,
  options        jsonb default '[]',
  correct_answer text,
  explanation    text
);

create table if not exists public.daily_tips (
  id          text primary key,
  text        text not null,
  author      text,
  target_role text default 'all',
  active      boolean default true
);

create table if not exists public.recommended_resources (
  id          text primary key,
  title       text,
  type        text,
  author      text,
  blurb       text,
  target_role text default 'all',
  accent      int default 0
);

create table if not exists public.live_sessions (
  id                text primary key,
  title             text,
  course_title      text,
  instructor_name   text,
  starts_at         timestamptz,
  duration_mins     int,
  meet_link         text,
  description       text,
  target_role       text default 'all',
  capacity          int default 100,
  notified_at       timestamptz,                -- when first emailed to its audience
  notified_user_ids jsonb default '[]',         -- profile ids already emailed (retry targets the rest)
  created_at        timestamptz default now()
);


-- ─────────────────────────────────────────────────────────────────────────────
-- 4. COMMERCE
-- ─────────────────────────────────────────────────────────────────────────────
-- Admin-editable plan prices (single row, id = 1). The insert below is a
-- STRUCTURAL BOOTSTRAP (not demo data): the app's pricing editor updates row 1
-- in place, and ON CONFLICT DO NOTHING guarantees your prices are never reset.
create table if not exists public.pricing_tiers (
  id                int primary key default 1,
  cat1              int not null,               -- single-category pass
  cat2              int not null,               -- any two categories
  cat3              int not null,               -- all three (all-access)
  per_topic_from    int default 999,            -- "from ₹X / topic" on the pricing page
  show_upgrade_info boolean default true,       -- show learners the "why this price?" explainer
  free_mode         boolean not null default false, -- beta switch: every topic free, prices hidden on the site
  constraint pricing_tiers_singleton check (id = 1)
);
insert into public.pricing_tiers (id, cat1, cat2, cat3)
  values (1, 6000, 10000, 17000)
  on conflict (id) do nothing;

-- Discount coupons (validated/redeemed server-side via the service role).
create table if not exists public.coupons (
  code             text primary key,            -- stored uppercase
  discount_percent int  not null check (discount_percent between 1 and 100),
  category         text not null,               -- 'all' | 'student' | 'professional' | 'entrepreneur'
  active           boolean not null default true,
  max_redemptions  int,                         -- null = unlimited
  redemptions      int  not null default 0,
  expires_at       timestamptz,                 -- null = no expiry
  created_at       timestamptz not null default now()
);

-- Atomic redemption counter: a single UPDATE … = redemptions + 1 is row-locked,
-- so simultaneous redemptions can't lose updates (read-then-write would). Called
-- by the server (service role) after a verified payment.
create or replace function public.increment_coupon_redemption(p_code text)
returns void language sql security definer set search_path = public as $$
  update public.coupons set redemptions = redemptions + 1 where code = p_code;
$$;

-- Per-topic purchases (granted server-side after a verified payment). Each
-- purchase opens a 1-year window from purchased_at (see lib/access.ts).
create table if not exists public.course_purchases (
  id           uuid primary key default gen_random_uuid(),
  user_id      text references public.profiles (id) on delete cascade,
  course_id    text references public.courses (id) on delete cascade,
  purchased_at timestamptz default now(),
  unique (user_id, course_id)
);

-- Category passes: unlock every topic in a category for 1 year (server-granted).
create table if not exists public.category_passes (
  user_id    text not null references public.profiles (id) on delete cascade,
  category   text not null,                     -- 'student' | 'professional' | 'entrepreneur'
  granted_at timestamptz not null default now(),
  primary key (user_id, category)
);

-- Payment receipts (written ONLY by the server: /verify, the Razorpay webhook and
-- the reconcile sweep). One row per Razorpay payment — razorpay_payment_id is the
-- unique idempotency key. grant_status flags captured-but-not-granted payments for
-- admin follow-up; the refund columns are the audit trail kept in sync by the
-- refund route + refund.* webhook events (see docs/PAYMENTS.md).
create table if not exists public.payments (
  id                  text primary key,         -- our receipt id, e.g. rcpt_…
  user_id             text references public.profiles (id) on delete set null,
  razorpay_order_id   text,
  razorpay_payment_id text unique,              -- idempotency key
  plan                text,                     -- 'course' | 'bundle' | 'all'
  course_id           text,
  categories          text[] default '{}',
  coupon_code         text,
  amount_inr          int,                      -- amount actually paid (rupees)
  currency            text default 'INR',
  status              text default 'captured' check (status in ('captured','refunded','failed')),
  grant_status        text default 'pending'  check (grant_status in ('granted','grant_failed','pending')),
  source              text default 'verify'   check (source in ('verify','webhook')),
  notes               jsonb default '{}',
  created_at          timestamptz default now(),
  refunded_at         timestamptz,
  razorpay_refund_id  text,                     -- audit trail (webhook refund.* events)
  refund_amount_inr   int                       -- rupees actually refunded
);


-- ─────────────────────────────────────────────────────────────────────────────
-- 5. LEARNER STATE
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.enrollments (
  id           uuid primary key default gen_random_uuid(),
  user_id      text references public.profiles (id) on delete cascade,
  course_id    text references public.courses (id) on delete cascade,
  enrolled_at  timestamptz default now(),
  completed_at timestamptz,
  unique (user_id, course_id)
);

create table if not exists public.video_progress (
  id            uuid primary key default gen_random_uuid(),
  user_id       text references public.profiles (id) on delete cascade,
  video_id      text references public.videos (id) on delete cascade,
  course_id     text references public.courses (id) on delete cascade,
  completed     boolean default false,
  watch_seconds int default 0,
  completed_at  timestamptz,
  unique (user_id, video_id)
);

create table if not exists public.submissions (
  id             text primary key,
  user_id        text references public.profiles (id) on delete cascade,
  assignment_id  text references public.assignments (id) on delete cascade,
  course_id      text references public.courses (id) on delete cascade,
  answers        jsonb default '{}',
  score          numeric default 0,
  passed         boolean default false,
  feedback       jsonb default '[]',
  attempt_number int default 1,
  submitted_at   timestamptz default now()
);

-- Server-graded checkpoints: one row per learner, question and checkpoint attempt
-- (tries, wrong answers, solved / answer shown). Written only by the server
-- (app/api/leap/checkpoint), which builds each submission from these rows.
create table if not exists public.checkpoint_progress (
  user_id        text not null references public.profiles (id) on delete cascade,
  question_id    text not null references public.questions (id) on delete cascade,
  assignment_id  text not null references public.assignments (id) on delete cascade,
  attempt_number int  not null,
  tries          int  not null default 0,
  wrong          jsonb not null default '[]',
  solved         boolean not null default false,
  revealed       boolean not null default false,
  updated_at     timestamptz not null default now(),
  primary key (user_id, question_id, attempt_number)
);
create index if not exists idx_checkpoint_progress_attempt
  on public.checkpoint_progress (user_id, assignment_id, attempt_number);

create table if not exists public.user_notes (
  id         text primary key,
  user_id    text references public.profiles (id) on delete cascade,
  video_id   text references public.videos (id) on delete cascade,
  text       text,
  created_at timestamptz default now()
);

create table if not exists public.session_attendees (
  session_id text references public.live_sessions (id) on delete cascade,
  user_id    text references public.profiles (id) on delete cascade,
  primary key (session_id, user_id)
);


-- ─────────────────────────────────────────────────────────────────────────────
-- 6. COMMUNITY
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.community_posts (
  id         text primary key,
  user_id    text references public.profiles (id) on delete cascade,
  user_name  text,
  user_role  text,
  text       text,
  created_at timestamptz default now(),
  edited_at  timestamptz
);

create table if not exists public.post_likes (
  post_id text references public.community_posts (id) on delete cascade,
  user_id text references public.profiles (id) on delete cascade,
  primary key (post_id, user_id)
);

-- Threaded comments (one reply level, LinkedIn-style).
create table if not exists public.post_comments (
  id         text primary key,
  post_id    text references public.community_posts (id) on delete cascade,
  parent_id  text references public.post_comments (id) on delete cascade,
  user_id    text references public.profiles (id) on delete cascade,
  user_name  text,
  user_role  text,
  text       text,
  mentions   jsonb default '[]',
  created_at timestamptz default now(),
  edited_at  timestamptz
);

create table if not exists public.comment_likes (
  comment_id text references public.post_comments (id) on delete cascade,
  user_id    text references public.profiles (id) on delete cascade,
  primary key (comment_id, user_id)
);

-- Per-video discussion: YouTube-style comments under each topic video, threaded
-- one reply level, with @mentions + notifications.
create table if not exists public.video_comments (
  id         text primary key,
  video_id   text references public.videos (id) on delete cascade,
  course_id  text references public.courses (id) on delete cascade,
  parent_id  text references public.video_comments (id) on delete cascade,
  user_id    text references public.profiles (id) on delete cascade,
  user_name  text,
  user_role  text,
  text       text,
  mentions   jsonb default '[]',
  created_at timestamptz default now(),
  edited_at  timestamptz
);

create table if not exists public.video_comment_likes (
  comment_id text references public.video_comments (id) on delete cascade,
  user_id    text references public.profiles (id) on delete cascade,
  primary key (comment_id, user_id)
);

-- In-app notifications (reply / @mention on a video discussion).
create table if not exists public.notifications (
  id         text primary key,
  user_id    text references public.profiles (id) on delete cascade,   -- recipient
  type       text check (type in ('reply','mention')),
  actor_id   text references public.profiles (id) on delete cascade,
  actor_name text,
  video_id   text,   -- per-video discussion context (current)
  course_id  text,   -- so the bell can resolve the player URL
  post_id    text,   -- legacy (removed global board); kept for old rows
  comment_id text,
  preview    text,
  read       boolean default false,
  created_at timestamptz default now()
);


-- ─────────────────────────────────────────────────────────────────────────────
-- 7. SITE CMS (admin-editable public site)
-- ─────────────────────────────────────────────────────────────────────────────
-- Homepage content (hero text, stats, headings…) as one JSON document.
create table if not exists public.site_content (
  id         int primary key default 1,
  content    jsonb not null default '{}',
  updated_at timestamptz default now(),
  constraint site_content_singleton check (id = 1)
);

-- Team page (founder, mentors, research associates, interns…).
create table if not exists public.team_members (
  id           text primary key,
  name         text not null,
  title        text,
  member_group text default 'mentor',
  photo_url    text,
  bio          text,
  vision       text,
  links        jsonb default '{}',
  featured     boolean default false,
  order_index  int default 0,
  active       boolean default true,
  created_at   timestamptz default now()
);

-- Book showcase on the landing page.
create table if not exists public.books (
  id          text primary key,
  title       text not null,
  author      text,
  cover_url   text,
  blurb       text,
  link        text,
  order_index int default 0,
  active      boolean default true
);

-- Announcements (admin broadcast → learners read on /announcements).
create table if not exists public.announcements (
  id                text primary key,
  title             text not null,
  body              text,
  target_role       text default 'all',         -- 'all' | 'student' | 'professional' | 'entrepreneur'
  pinned            boolean default false,
  published         boolean default true,
  author_id         text,
  author_name       text,
  notified_at       timestamptz,                -- when first emailed to its audience
  notified_user_ids jsonb default '[]',         -- profile ids already emailed (retry targets the rest)
  created_at        timestamptz default now(),
  updated_at        timestamptz default now()
);

-- Articles written by the admin, shown to learners.
create table if not exists public.articles (
  id          text primary key,
  title       text not null,
  excerpt     text default '',
  content     text default '',
  cover_url   text,
  images      jsonb default '[]',               -- inline body images ({id,url,alt})
  author_id   text references public.profiles (id) on delete set null,
  author_name text,
  published   boolean default false,
  archived    boolean default false,            -- hidden from learners/catalog, kept for admin
  created_at  timestamptz default now(),
  updated_at  timestamptz default now()
);

-- FAQ entries shown on the public /faq page (admin-managed in the app).
create table if not exists public.faqs (
  id          text primary key,
  question    text not null,
  answer      text not null,
  order_index int  not null default 0,
  published   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- Single editable legal/site pages row (privacy policy for now). The insert is a
-- STRUCTURAL BOOTSTRAP for the singleton (content stays null until the admin
-- writes the policy in the app).
create table if not exists public.site_pages (
  id             int primary key default 1,
  privacy_policy text,
  updated_at     timestamptz not null default now(),
  constraint site_pages_singleton check (id = 1)
);
insert into public.site_pages (id, privacy_policy) values (1, null) on conflict (id) do nothing;

-- Idea of the day. Admins (and sub-admins with the "content" permission) write
-- several at once; the dashboard shows one a day: an idea pinned to today's date
-- (India time) if there is one, otherwise the next idea of the rotation.
create table if not exists public.daily_ideas (
  id          text primary key,
  title       text not null default '',
  body        text not null default '',
  track_id    text,                                  -- leadership level, shown as a chip
  question    text not null default '',
  options     jsonb not null default '[]',           -- [{ "text", "good", "feedback" }]
  target_role text not null default 'all'
              check (target_role in ('all', 'student', 'professional', 'entrepreneur')),
  show_on     date,                                  -- pinned to this day; null = in the rotation
  order_index int not null default 0,                -- position in the rotation
  active      boolean not null default true,
  created_at  timestamptz default now(),
  updated_at  timestamptz default now()
);


-- ─────────────────────────────────────────────────────────────────────────────
-- 8. INTEGRATIONS — Telegram bot linking + realtime
--    Bridges the website and the standalone Telegram bot (separate repo:
--    github.com/itssDurgesh/leap-coach-telegram-bot). Both sides use the
--    SERVICE-ROLE key, so RLS is
--    enabled with NO policies → anon/authenticated get nothing.
-- ─────────────────────────────────────────────────────────────────────────────
-- Short-lived one-time tokens minted by the website; redeemed by the bot via the
-- /start <token> deep link to prove which LEAP account owns the chat.
create table if not exists public.telegram_link_tokens (
  token      text primary key,
  user_id    text not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at    timestamptz
);

-- Permanent binding: exactly one Telegram chat per LEAP user and vice-versa.
create table if not exists public.telegram_links (
  user_id           text primary key references public.profiles (id) on delete cascade,
  chat_id           bigint not null unique,
  telegram_username text,
  linked_at         timestamptz not null default now(),
  last_seen_at      timestamptz
);

-- Realtime: the bot listens for live announcement / course / notification inserts.
-- Idempotent; safe when the supabase_realtime publication isn't present.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='announcements') then
      alter publication supabase_realtime add table public.announcements;
    end if;
    if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='courses') then
      alter publication supabase_realtime add table public.courses;
    end if;
    if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='notifications') then
      alter publication supabase_realtime add table public.notifications;
    end if;
  end if;
end $$;


-- ─────────────────────────────────────────────────────────────────────────────
-- 9. UPGRADES FOR EXISTING DATABASES
--    No-ops on a fresh install; bring databases created from older versions of
--    this schema up to the final shape above.
--
--    ⚠️  MIGRATING FROM THE OLD SUPABASE-AUTH SCHEMA (uuid ids → Clerk text ids):
--    `create table if not exists` will NOT change an existing profiles.id from
--    uuid to text, so a uuid-keyed database cannot be upgraded in place (the PK
--    type and every user_id FK differ). Rebuild it:
--        drop schema public cascade;
--        create schema public;
--        grant usage on schema public to anon, authenticated, service_role;
--        grant all on all tables    in schema public to anon, authenticated, service_role;
--        grant all on all sequences in schema public to anon, authenticated, service_role;
--        grant all on all functions in schema public to anon, authenticated, service_role;
--    then run this file and sign in once via Clerk (see section 13).
-- ─────────────────────────────────────────────────────────────────────────────
alter table public.profiles      add column if not exists username text;
alter table public.profiles      add column if not exists headline text;
alter table public.profiles      add column if not exists bio text;
alter table public.profiles      add column if not exists permissions jsonb;
alter table public.profiles      add column if not exists topic_credits jsonb default '{}';
alter table public.profiles      add column if not exists email_opt_out boolean default false;
alter table public.pricing_tiers add column if not exists per_topic_from int default 999;
alter table public.pricing_tiers add column if not exists show_upgrade_info boolean default true;
alter table public.pricing_tiers add column if not exists free_mode boolean not null default false;
alter table public.courses       add column if not exists categories text[] default '{}';
alter table public.courses       add column if not exists thumbnail_url text;
alter table public.courses       add column if not exists workbook_name text;
alter table public.courses       add column if not exists workbook_url text;
alter table public.courses       add column if not exists pending_approval boolean default false;
alter table public.courses       add column if not exists submitted_by text;
alter table public.courses       add column if not exists access_duration_days int;
alter table public.videos        add column if not exists notes_file_url text;
alter table public.videos        add column if not exists audio_url text;
alter table public.videos        add column if not exists audio_name text;
alter table public.articles      add column if not exists images jsonb default '[]';
alter table public.articles      add column if not exists archived boolean default false;
alter table public.notifications add column if not exists video_id text;
alter table public.notifications add column if not exists course_id text;
-- Notify-all-users: per-item delivery tracking (+ per-recipient retry).
alter table public.announcements add column if not exists notified_at timestamptz;
alter table public.live_sessions add column if not exists notified_at timestamptz;
alter table public.announcements add column if not exists notified_user_ids jsonb default '[]';
alter table public.live_sessions add column if not exists notified_user_ids jsonb default '[]';
-- Refund audit trail (kept in sync by the refund route + refund.* webhook events).
alter table public.payments      add column if not exists razorpay_refund_id text;
alter table public.payments      add column if not exists refund_amount_inr int;
-- Resume on any device: where the learner left each video, and when (the
-- dashboard offers the most recently watched one). watch_seconds is unchanged.
alter table public.video_progress add column if not exists position_seconds int;
alter table public.video_progress add column if not exists last_watched_at timestamptz;
-- One thumbnail for every video of a topic (the topic editor's Sessions step).
alter table public.courses       add column if not exists video_thumbnail_url text;

-- Backfill @usernames for profiles that don't have one yet (tagging on the
-- discussion board resolves people by handle). Idempotent: only fills NULLs.
update public.profiles p
set username = sub.handle
from (
  select id,
         case when rn = 1 and clash = 0 then base else base || '_' || rn::text end as handle
  from (
    select id, base,
           row_number() over (partition by base order by created_at, id) as rn,
           (select count(*) from public.profiles q where lower(q.username) = b.base) as clash
    from (
      select id, created_at,
             coalesce(
               nullif(left(trim(both '_' from regexp_replace(
                 lower(coalesce(nullif(trim(name), ''), split_part(email, '@', 1))),
                 '[^a-z0-9_]+', '_', 'g')), 20), ''),
               'user') as base
      from public.profiles
      where username is null
    ) b
  ) c
) sub
where p.id = sub.id;


-- ═════════════════════════════════════════════════════════════════════════════
-- 10. ROW-LEVEL SECURITY (final state)
--     Every predicate wraps auth.jwt()/is_admin() in `(select …)` so it is
--     evaluated once per query, not once per row.
-- ═════════════════════════════════════════════════════════════════════════════
do $$ declare t text; begin
  foreach t in array array[
    'profiles','leadership_tracks','courses','videos','assignments','questions',
    'daily_tips','recommended_resources','live_sessions','pricing_tiers','coupons',
    'course_purchases','category_passes','payments','enrollments','video_progress',
    'submissions','user_notes','session_attendees','community_posts','post_likes',
    'post_comments','comment_likes','video_comments','video_comment_likes',
    'notifications','site_content','team_members','books','articles','announcements',
    'faqs','site_pages','telegram_link_tokens','telegram_links','daily_ideas','checkpoint_progress'
  ] loop
    execute format('alter table public.%I enable row level security;', t);
  end loop;
end $$;

-- Who may open a topic (used by the policies below and by catalog(), section 14).
-- Same rule as lib/access.ts (hasAccess): every purchase lasts one year from its
-- own date (a topic's access_duration_days overrides that for an à-la-carte
-- purchase), and the topic stays open while any one of them has time left.
-- Undated entitlements never lapse. Banned accounts open nothing. While the beta
-- switch (pricing_tiers.free_mode) is on, every topic counts as free.
create or replace function public.user_has_course_access(p_user_id text, p_course_id text)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(p_user_id, '') <> ''
    and not exists (select 1 from public.profiles b where b.id = p_user_id and coalesce(b.banned, false))
    and exists (
      select 1 from public.courses c
      where c.id = p_course_id
        and (
          coalesce(c.price, 0) = 0
          or exists (select 1 from public.pricing_tiers t where t.id = 1 and t.free_mode)
          or exists (
            select 1 from public.profiles p
            where p.id = p_user_id
              and (
                coalesce(p.is_admin, false)
                or (p.subscription_plan = 'all_access'
                    and (p.subscription_valid_until is null or p.subscription_valid_until > now()))
              )
          )
          or exists (
            select 1 from public.category_passes cp
            where cp.user_id = p_user_id
              and cp.category = any (
                case when coalesce(cardinality(c.categories), 0) > 0 then c.categories else array[c.category] end
              )
              and (cp.granted_at is null or cp.granted_at + interval '365 days' > now())
          )
          or exists (
            select 1 from public.course_purchases pu
            where pu.user_id = p_user_id and pu.course_id = c.id
              and (pu.purchased_at is null
                   or pu.purchased_at + make_interval(days => case when coalesce(c.access_duration_days, 0) > 0
                                                                   then c.access_duration_days else 365 end) > now())
          )
        )
    );
$$;

-- The same question for whoever is calling (RLS policies and the functions below).
create or replace function public.has_course_access(p_course_id text)
returns boolean language sql stable security definer set search_path = public as $$
  select public.user_has_course_access(auth.jwt() ->> 'sub', p_course_id);
$$;

-- user_has_course_access answers for ANY user id: only the server may ask that.
revoke execute on function public.user_has_course_access(text, text) from public, anon, authenticated;
grant  execute on function public.user_has_course_access(text, text) to service_role;
grant  execute on function public.has_course_access(text) to anon, authenticated, service_role;

-- Profiles: signed-in members read (the private columns are hidden, section 14);
-- users create + edit their own row; admins manage all.
-- "insert self" is how the app provisions the row (db.ensureProfile) on first
-- Clerk sign-in. Privileged columns are pinned by the trigger in section 11.
drop policy if exists "profiles read"        on public.profiles;
drop policy if exists "profiles insert self" on public.profiles;
drop policy if exists "profiles update self" on public.profiles;
drop policy if exists "profiles admin all"   on public.profiles;
create policy "profiles read"        on public.profiles for select using ((select auth.jwt() ->> 'sub') is not null);
create policy "profiles insert self" on public.profiles for insert with check ((select auth.jwt() ->> 'sub') = id);
create policy "profiles update self" on public.profiles for update
  using ((select auth.jwt() ->> 'sub') = id or (select public.is_admin()))
  with check ((select auth.jwt() ->> 'sub') = id or (select public.is_admin()));
create policy "profiles admin all"   on public.profiles for all
  using ((select public.is_admin())) with check ((select public.is_admin()));

-- Public content: readable by everyone; writable only by admins.
do $$ declare t text; begin
  foreach t in array array[
    'leadership_tracks','courses','videos','assignments','questions',
    'daily_tips','recommended_resources','live_sessions',
    'site_content','team_members','books'
  ] loop
    execute format('drop policy if exists "%1$s read" on public.%1$I;', t);
    execute format('drop policy if exists "%1$s admin write" on public.%1$I;', t);
    execute format('create policy "%1$s read" on public.%1$I for select using (true);', t);
    execute format('create policy "%1$s admin write" on public.%1$I for all using ((select public.is_admin())) with check ((select public.is_admin()));', t);
  end loop;
end $$;

-- Checkpoint questions: only people who may open the topic (and admins); their
-- answers are hidden from everyone but admins (section 14).
drop policy if exists "questions read" on public.questions;
create policy "questions read" on public.questions for select using (
  (select public.is_admin())
  or public.has_course_access((select a.course_id from public.assignments a where a.id = questions.assignment_id))
);

-- Live sessions carry the join link: signed-in members only (as in the app).
drop policy if exists "live_sessions read" on public.live_sessions;
create policy "live_sessions read" on public.live_sessions
  for select using ((select auth.jwt() ->> 'sub') is not null);

-- Articles: learners read only PUBLISHED, non-archived ones; admins read + write all.
drop policy if exists "articles read"        on public.articles;
drop policy if exists "articles admin write" on public.articles;
create policy "articles read" on public.articles
  for select using ((published and not coalesce(archived, false)) or (select public.is_admin()));
create policy "articles admin write" on public.articles
  for all using ((select public.is_admin())) with check ((select public.is_admin()));

-- Announcements: learners read only PUBLISHED ones; admins read + write all.
drop policy if exists "announcements read"        on public.announcements;
drop policy if exists "announcements admin write" on public.announcements;
create policy "announcements read" on public.announcements
  for select using (published or (select public.is_admin()));
create policy "announcements admin write" on public.announcements
  for all using ((select public.is_admin())) with check ((select public.is_admin()));

-- FAQs: learners read published; admins read + write all.
drop policy if exists "faqs read"        on public.faqs;
drop policy if exists "faqs admin write" on public.faqs;
create policy "faqs read" on public.faqs
  for select using (published or (select public.is_admin()));
create policy "faqs admin write" on public.faqs
  for all using ((select public.is_admin())) with check ((select public.is_admin()));

-- Idea of the day: learners read the active ideas; admins read + write all.
drop policy if exists "daily_ideas read"        on public.daily_ideas;
drop policy if exists "daily_ideas admin write" on public.daily_ideas;
create policy "daily_ideas read" on public.daily_ideas
  for select using (active or (select public.is_admin()));
create policy "daily_ideas admin write" on public.daily_ideas
  for all using ((select public.is_admin())) with check ((select public.is_admin()));

-- Site pages (privacy policy): public read; admin write.
drop policy if exists "site_pages read"        on public.site_pages;
drop policy if exists "site_pages admin write" on public.site_pages;
create policy "site_pages read" on public.site_pages for select using (true);
create policy "site_pages admin write" on public.site_pages
  for all using ((select public.is_admin())) with check ((select public.is_admin()));

-- Pricing: public read; admin write.
drop policy if exists "pricing read"        on public.pricing_tiers;
drop policy if exists "pricing admin write" on public.pricing_tiers;
create policy "pricing read" on public.pricing_tiers for select using (true);
create policy "pricing admin write" on public.pricing_tiers
  for all using ((select public.is_admin())) with check ((select public.is_admin()));

-- Coupons: admin-only through normal sessions (payment routes use the service role).
drop policy if exists "coupons admin all" on public.coupons;
create policy "coupons admin all" on public.coupons
  for all using ((select public.is_admin())) with check ((select public.is_admin()));

-- Course purchases (HARDENED): owner/admin read; ONLY the server (service role,
-- after a verified Razorpay payment) writes.
drop policy if exists "course_purchases owner"      on public.course_purchases;  -- legacy
drop policy if exists "course_purchases admin read" on public.course_purchases;  -- legacy
drop policy if exists "course_purchases read own"   on public.course_purchases;
create policy "course_purchases read own" on public.course_purchases
  for select using ((select auth.jwt() ->> 'sub') = user_id or (select public.is_admin()));

-- Category passes (HARDENED): owner/admin read; server-only writes.
drop policy if exists "category_passes read own" on public.category_passes;
create policy "category_passes read own" on public.category_passes
  for select using ((select auth.jwt() ->> 'sub') = user_id or (select public.is_admin()));

-- Payments / receipts (HARDENED): a learner sees ONLY their own receipts; admins
-- see all. Writes/refunds happen ONLY server-side via the service role.
drop policy if exists "payments read own" on public.payments;
create policy "payments read own" on public.payments
  for select using ((select auth.jwt() ->> 'sub') = user_id or (select public.is_admin()));

-- Enrollments (HARDENED): owner/admin read; self-enrol ONLY in topics the learner
-- may open (free, bought, or covered by a pass); buying is granted server-side.
drop policy if exists "enrollments owner"           on public.enrollments;       -- legacy
drop policy if exists "enrollments admin read"      on public.enrollments;       -- legacy
drop policy if exists "enrollments read own"        on public.enrollments;
drop policy if exists "enrollments free self-enrol" on public.enrollments;       -- legacy
drop policy if exists "enrollments self-enrol"      on public.enrollments;
drop policy if exists "enrollments delete own"      on public.enrollments;
create policy "enrollments read own" on public.enrollments
  for select using ((select auth.jwt() ->> 'sub') = user_id or (select public.is_admin()));
create policy "enrollments self-enrol" on public.enrollments
  for insert with check (
    (select auth.jwt() ->> 'sub') = user_id
    and public.has_course_access(course_id)
  );
create policy "enrollments delete own" on public.enrollments
  for delete using ((select auth.jwt() ->> 'sub') = user_id);

-- Private per-user tables: owner CRUD; admins read all.
do $$ declare t text; begin
  foreach t in array array['video_progress','user_notes'] loop
    execute format('drop policy if exists "%1$s owner" on public.%1$I;', t);
    execute format('drop policy if exists "%1$s admin read" on public.%1$I;', t);
    execute format('create policy "%1$s owner" on public.%1$I for all using ((select auth.jwt() ->> ''sub'') = user_id) with check ((select auth.jwt() ->> ''sub'') = user_id);', t);
    execute format('create policy "%1$s admin read" on public.%1$I for select using ((select public.is_admin()));', t);
  end loop;
end $$;

-- Submissions and checkpoint progress: learners read their own (admins all); only
-- the server writes them, after grading (app/api/leap/checkpoint).
drop policy if exists "submissions owner"      on public.submissions;
drop policy if exists "submissions read own"   on public.submissions;
drop policy if exists "submissions admin read" on public.submissions;
create policy "submissions read own" on public.submissions
  for select using ((select auth.jwt() ->> 'sub') = user_id);
create policy "submissions admin read" on public.submissions
  for select using ((select public.is_admin()));
drop policy if exists "checkpoint_progress read own" on public.checkpoint_progress;
create policy "checkpoint_progress read own" on public.checkpoint_progress
  for select using ((select auth.jwt() ->> 'sub') = user_id or (select public.is_admin()));

-- Likes & attendees: counts are public; only the owner writes their own row.
do $$ declare t text; begin
  foreach t in array array['session_attendees','post_likes','comment_likes','video_comment_likes'] loop
    execute format('drop policy if exists "%1$s read" on public.%1$I;', t);
    execute format('drop policy if exists "%1$s insert" on public.%1$I;', t);
    execute format('drop policy if exists "%1$s delete" on public.%1$I;', t);
    execute format('create policy "%1$s read" on public.%1$I for select using (true);', t);
    execute format('create policy "%1$s insert" on public.%1$I for insert with check ((select auth.jwt() ->> ''sub'') = user_id);', t);
    execute format('create policy "%1$s delete" on public.%1$I for delete using ((select auth.jwt() ->> ''sub'') = user_id);', t);
  end loop;
end $$;

-- Discussion posts + comments (board and per-video): everyone reads; the author
-- inserts; author or admin edits/deletes.
do $$ declare t text; begin
  foreach t in array array['community_posts','post_comments','video_comments'] loop
    execute format('drop policy if exists "%1$s read" on public.%1$I;', t);
    execute format('drop policy if exists "%1$s insert" on public.%1$I;', t);
    execute format('drop policy if exists "%1$s update" on public.%1$I;', t);
    execute format('drop policy if exists "%1$s delete" on public.%1$I;', t);
    -- Legacy short names from earlier schema versions.
    execute format('drop policy if exists "posts read" on public.%1$I;', t);
    execute format('drop policy if exists "posts insert" on public.%1$I;', t);
    execute format('drop policy if exists "posts update" on public.%1$I;', t);
    execute format('drop policy if exists "posts delete" on public.%1$I;', t);
    execute format('drop policy if exists "comments read" on public.%1$I;', t);
    execute format('drop policy if exists "comments insert" on public.%1$I;', t);
    execute format('drop policy if exists "comments update" on public.%1$I;', t);
    execute format('drop policy if exists "comments delete" on public.%1$I;', t);
    execute format('create policy "%1$s read" on public.%1$I for select using (true);', t);
    execute format('create policy "%1$s insert" on public.%1$I for insert with check ((select auth.jwt() ->> ''sub'') = user_id);', t);
    execute format('create policy "%1$s update" on public.%1$I for update using ((select auth.jwt() ->> ''sub'') = user_id or (select public.is_admin()));', t);
    execute format('create policy "%1$s delete" on public.%1$I for delete using ((select auth.jwt() ->> ''sub'') = user_id or (select public.is_admin()));', t);
  end loop;
end $$;

-- Notifications: recipient (or admin) reads; the actor creates; recipient marks read.
drop policy if exists "notifications read"   on public.notifications;
drop policy if exists "notifications insert" on public.notifications;
drop policy if exists "notifications update" on public.notifications;
drop policy if exists "notifications delete" on public.notifications;
create policy "notifications read"   on public.notifications for select using ((select auth.jwt() ->> 'sub') = user_id or (select public.is_admin()));
create policy "notifications insert" on public.notifications for insert with check ((select auth.jwt() ->> 'sub') = actor_id);
create policy "notifications update" on public.notifications for update using ((select auth.jwt() ->> 'sub') = user_id);
create policy "notifications delete" on public.notifications for delete using ((select auth.jwt() ->> 'sub') = user_id or (select public.is_admin()));

-- Telegram tables: RLS enabled with NO policies → only the service role (website
-- routes + bot) gets access; anon/authenticated are denied entirely.
drop policy if exists "telegram_link_tokens service" on public.telegram_link_tokens;  -- legacy
drop policy if exists "telegram_links service"       on public.telegram_links;        -- legacy


-- ─────────────────────────────────────────────────────────────────────────────
-- 11. PRIVILEGE HARDENING
--     A user may create/edit their OWN profile row (RLS above), but must never
--     grant themselves admin, sub-admin permissions, a paid subscription, or
--     un-ban themselves, or set their own learning credits (the server banks those
--     after grading). This trigger pins those columns for everyone except the
--     service role (payment/grant server) and existing admins — on INSERT *and*
--     UPDATE. INSERT matters because "profiles insert self" would otherwise let a
--     brand-new user insert is_admin=true or subscription_plan='all_access'.
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.protect_privileged_cols()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.role() = 'service_role' or public.is_admin() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.is_admin                 := false;
    new.permissions              := null;
    new.subscription_plan        := 'none';
    new.subscription_valid_until := null;
    new.banned                   := false;
    new.learning_credits         := 0;
    new.topic_credits            := '{}'::jsonb;
  else
    new.is_admin                 := old.is_admin;
    new.permissions              := old.permissions;
    new.subscription_plan        := old.subscription_plan;
    new.subscription_valid_until := old.subscription_valid_until;
    new.banned                   := old.banned;
    new.learning_credits         := old.learning_credits;
    new.topic_credits            := old.topic_credits;
  end if;
  return new;
end;
$$;

-- Replace the old subscription-only (update-only) trigger.
drop trigger  if exists protect_subscription_cols on public.profiles;
drop function if exists public.protect_subscription_cols();
drop trigger  if exists protect_privileged_cols on public.profiles;
create trigger protect_privileged_cols
  before insert or update on public.profiles
  for each row execute function public.protect_privileged_cols();


-- ─────────────────────────────────────────────────────────────────────────────
-- 12. LEADERBOARD
--     The top learners of one track by banked credits, plus the caller's own
--     row with their rank. SECURITY DEFINER so it keeps working if profile reads
--     are tightened, and it returns only what a leaderboard shows: name, handle,
--     avatar, credits. `rank` is competition ranking (ties share a rank);
--     `total` is the number of learners in the track.
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.leaderboard(p_role text, p_limit int default 5)
returns table (user_id text, name text, username text, avatar_url text, credits int, rank bigint, total bigint)
language sql stable security definer set search_path = public as $$
  with board as (
    select p.id, p.name, p.username, p.avatar_url,
           coalesce(p.learning_credits, 0) as credits,
           rank()       over (order by coalesce(p.learning_credits, 0) desc) as rank,
           row_number() over (order by coalesce(p.learning_credits, 0) desc, p.created_at, p.id) as pos,
           count(*)     over () as total
      from public.profiles p
     where p.role = p_role
       and not coalesce(p.is_admin, false)
       and not coalesce(p.banned, false)
  )
  select b.id, b.name, b.username, b.avatar_url, b.credits, b.rank, b.total
    from board b
   where b.pos <= least(greatest(coalesce(p_limit, 5), 1), 20)
      or b.id = (select auth.jwt() ->> 'sub')
   order by b.pos;
$$;
revoke execute on function public.leaderboard(text, int) from public, anon;
grant  execute on function public.leaderboard(text, int) to authenticated;


-- ─────────────────────────────────────────────────────────────────────────────
-- 13. PERFORMANCE INDEXES
--     Postgres does NOT auto-index foreign keys. Every per-user RLS query and
--     join below scans without these. Pure speed-up — no behavior change.
-- ─────────────────────────────────────────────────────────────────────────────
-- Commerce
create index if not exists payments_user_idx           on public.payments (user_id, created_at desc);
create index if not exists idx_payments_order          on public.payments (razorpay_order_id);
create index if not exists idx_course_purchases_user   on public.course_purchases (user_id);
create index if not exists idx_course_purchases_course on public.course_purchases (course_id);
create index if not exists idx_category_passes_user    on public.category_passes (user_id);
-- Receipts needing follow-up (grant_failed + stuck-pending). Replaces the old
-- grant_failed-only partial index.
drop index if exists payments_flagged_idx;
create index if not exists payments_attention_idx on public.payments (grant_status, created_at)
  where grant_status <> 'granted';

-- Content & learner state
create index if not exists idx_videos_course           on public.videos (course_id);
create index if not exists idx_assignments_course      on public.assignments (course_id);
create index if not exists idx_questions_assignment    on public.questions (assignment_id);
create index if not exists idx_courses_published       on public.courses (published);
create index if not exists idx_enrollments_user        on public.enrollments (user_id);
create index if not exists idx_enrollments_course      on public.enrollments (course_id);
create index if not exists idx_video_progress_user     on public.video_progress (user_id);
create index if not exists idx_video_progress_course   on public.video_progress (course_id);
create index if not exists idx_video_progress_video    on public.video_progress (video_id);
create index if not exists idx_submissions_user        on public.submissions (user_id);
create index if not exists idx_submissions_assignment  on public.submissions (assignment_id);
create index if not exists idx_submissions_course      on public.submissions (course_id);
create index if not exists idx_user_notes_user         on public.user_notes (user_id);
create index if not exists idx_user_notes_video        on public.user_notes (video_id);
create index if not exists idx_session_attendees_user  on public.session_attendees (user_id);

-- Community
create index if not exists idx_community_posts_created on public.community_posts (created_at desc);
create index if not exists idx_post_comments_post      on public.post_comments (post_id);
create index if not exists idx_post_comments_parent    on public.post_comments (parent_id);
create index if not exists idx_post_likes_post         on public.post_likes (post_id);
create index if not exists idx_post_likes_user         on public.post_likes (user_id);
create index if not exists idx_comment_likes_comment   on public.comment_likes (comment_id);
create index if not exists idx_comment_likes_user      on public.comment_likes (user_id);
create index if not exists idx_video_comments_video    on public.video_comments (video_id, created_at);
create index if not exists idx_video_comments_parent   on public.video_comments (parent_id);
create index if not exists idx_video_comment_likes_comment on public.video_comment_likes (comment_id);
create index if not exists idx_video_comment_likes_user    on public.video_comment_likes (user_id);
create index if not exists notifications_user_idx      on public.notifications (user_id, read);
create index if not exists idx_notifications_actor     on public.notifications (actor_id);

-- CMS
create index if not exists idx_articles_published      on public.articles (published, created_at desc);
create index if not exists idx_announcements_published on public.announcements (published, pinned, created_at desc);
create index if not exists idx_faqs_published          on public.faqs (published, order_index);

-- Leaderboard (learners of a track by credits), the bell (newest first), the
-- profile page's comment count, and the dashboard's idea of the day.
create index if not exists idx_profiles_leaderboard
  on public.profiles (role, learning_credits desc)
  where not coalesce(is_admin, false) and not coalesce(banned, false);
create index if not exists idx_notifications_user_created on public.notifications (user_id, created_at desc);
create index if not exists idx_video_comments_user        on public.video_comments (user_id);
create index if not exists idx_daily_ideas_active         on public.daily_ideas (active, show_on);

-- Telegram
create index if not exists telegram_link_tokens_user_idx    on public.telegram_link_tokens (user_id);
create index if not exists telegram_link_tokens_expires_idx on public.telegram_link_tokens (expires_at);


-- ─────────────────────────────────────────────────────────────────────────────
-- 14. PAID CONTENT, ANSWERS AND PRIVATE FIELDS
--     The browser's key reads the topic tree through catalog(): session media,
--     workbooks and questions only for topics the caller may open, answers only
--     for admins. Transcripts, notes files and full profile rows come from small
--     functions with the same check. The tables themselves no longer hand those
--     columns to anon / authenticated (apply_column_privileges, below). After
--     adding a column to courses, videos, questions or profiles, re-run this file
--     or `select public.apply_column_privileges();`.
-- ─────────────────────────────────────────────────────────────────────────────
-- The topic tree, shaped like the embedded select it replaces
-- (courses + videos + assignments + questions), so the app maps it the same way.
-- Media, the workbook and the questions only for topics the caller may open;
-- answers and explanations only for admins. p_course_id = one topic, or all.
create or replace function public.catalog(p_course_id text default null)
returns jsonb language sql stable security definer set search_path = public as $$
  with me as (
    select auth.jwt() ->> 'sub' as uid, public.is_admin() as admin
  ),
  cs as (
    select c, public.user_has_course_access((select uid from me), c.id) as entitled
    from public.courses c
    where p_course_id is null or c.id = p_course_id
  )
  select coalesce(jsonb_agg(
    (to_jsonb(cs.c) - 'workbook_url')
    || jsonb_build_object(
      'workbook_url', case when cs.entitled then (cs.c).workbook_url end,
      'videos', (
        select coalesce(jsonb_agg(jsonb_build_object(
          'id', v.id, 'course_id', v.course_id, 'title', v.title, 'order_index', v.order_index,
          'duration_seconds', v.duration_seconds, 'summary', v.summary,
          'notes_pdf_url', v.notes_pdf_url, 'audio_name', v.audio_name,
          'mux_playback_id', case when cs.entitled then v.mux_playback_id end,
          'audio_url', case when cs.entitled then v.audio_url end,
          'resources', case when cs.entitled then coalesce(v.resources, '[]'::jsonb) else '[]'::jsonb end
        ) order by v.order_index), '[]'::jsonb)
        from public.videos v where v.course_id = (cs.c).id
      ),
      'assignments', (
        select coalesce(jsonb_agg(jsonb_build_object(
          'id', a.id, 'course_id', a.course_id, 'after_video_order', a.after_video_order, 'title', a.title,
          'questions', case when cs.entitled then (
            select coalesce(jsonb_agg(
              jsonb_build_object('id', q.id, 'assignment_id', q.assignment_id, 'type', q.type,
                                 'prompt', q.prompt, 'options', coalesce(q.options, '[]'::jsonb))
              || case when (select admin from me)
                   then jsonb_build_object('correct_answer', q.correct_answer, 'explanation', q.explanation)
                   else '{}'::jsonb end
              order by q.ctid), '[]'::jsonb)
            from public.questions q where q.assignment_id = a.id
          ) else '[]'::jsonb end
        ) order by a.after_video_order), '[]'::jsonb)
        from public.assignments a where a.course_id = (cs.c).id
      )
    )
  ), '[]'::jsonb)
  from cs;
$$;

-- One session's transcript (lesson page, class-notes PDF); null without access.
create or replace function public.lesson_transcript(p_video_id text)
returns text language sql stable security definer set search_path = public as $$
  select v.transcript from public.videos v
  where v.id = p_video_id and public.has_course_access(v.course_id);
$$;

-- Every transcript of one topic, for the topic editor.
create or replace function public.course_transcripts(p_course_id text)
returns table (id text, transcript text) language sql stable security definer set search_path = public as $$
  select v.id, v.transcript from public.videos v
  where v.course_id = p_course_id and public.has_course_access(p_course_id);
$$;

-- One session's uploaded class-notes file; null without access.
create or replace function public.lesson_notes_file(p_video_id text)
returns text language sql stable security definer set search_path = public as $$
  select v.notes_file_url from public.videos v
  where v.id = p_video_id and public.has_course_access(v.course_id);
$$;

-- The caller's own full profile row (email, phone, plan…), which the table no
-- longer shows to anon / authenticated.
create or replace function public.my_profile()
returns setof public.profiles language sql stable security definer set search_path = public as $$
  select * from public.profiles where id = (auth.jwt() ->> 'sub');
$$;

-- Every full profile row, for admins only (Users & Access, analytics, exports).
create or replace function public.admin_profiles()
returns setof public.profiles language sql stable security definer set search_path = public as $$
  select * from public.profiles where public.is_admin();
$$;

grant execute on function public.catalog(text)            to anon, authenticated, service_role;
grant execute on function public.lesson_transcript(text)  to anon, authenticated, service_role;
grant execute on function public.course_transcripts(text) to anon, authenticated, service_role;
grant execute on function public.lesson_notes_file(text)  to anon, authenticated, service_role;
-- Functions are executable by PUBLIC by default; these two are for signed-in callers.
revoke execute on function public.my_profile()            from public, anon;
revoke execute on function public.admin_profiles()        from public, anon;
grant  execute on function public.my_profile()            to authenticated, service_role;
grant  execute on function public.admin_profiles()        to authenticated, service_role;

-- Column privileges.
-- anon / authenticated may SELECT every column of these tables except the private
-- ones listed here. The service role (server routes, the Telegram bot) is not
-- affected. Re-run after adding a column to one of these tables.
create or replace function public.apply_column_privileges()
returns void language plpgsql security definer set search_path = public as $$
declare
  spec constant jsonb := jsonb_build_object(
    'videos',    jsonb_build_array('mux_playback_id', 'transcript', 'notes_file_url', 'audio_url', 'resources'),
    'questions', jsonb_build_array('correct_answer', 'explanation'),
    'courses',   jsonb_build_array('workbook_url'),
    'profiles',  jsonb_build_array('email', 'phone', 'phone_verified', 'age', 'gender', 'subscription_plan',
                                   'subscription_valid_until', 'email_opt_out', 'permissions', 'last_active_at')
  );
  t text;
  hidden text[];
  cols text;
begin
  for t in select jsonb_object_keys(spec) loop
    select array_agg(x) into hidden from jsonb_array_elements_text(spec -> t) as x;
    select string_agg(quote_ident(column_name::text), ', ' order by ordinal_position) into cols
      from information_schema.columns
     where table_schema = 'public' and table_name = t and column_name::text <> all (hidden);
    -- A table-level REVOKE also clears earlier column grants, so this re-applies cleanly.
    execute format('revoke select on public.%I from anon, authenticated', t);
    execute format('grant select (%s) on public.%I to anon, authenticated', cols, t);
  end loop;
end $$;
revoke execute on function public.apply_column_privileges() from public, anon, authenticated;
select public.apply_column_privileges();

notify pgrst, 'reload schema';


-- ─────────────────────────────────────────────────────────────────────────────
-- 15. AFTER SETUP (one-time bootstrap)
--     1) Sign up once with your admin email via Clerk — the app provisions your
--        profile row keyed by your Clerk user id.
--     2) Make that profile the owner. The protect_privileged_cols trigger pins
--        is_admin for everyone except the service role, so disable it for this
--        one-time bootstrap (a plain UPDATE is otherwise silently reverted):
--
--          alter table public.profiles disable trigger protect_privileged_cols;
--          update public.profiles set is_admin = true, role = null
--            where email = 'you@admin.com';
--          alter table public.profiles enable trigger protect_privileged_cols;
--
--     3) In the app: Admin → Content Studio — add your coaching topics, team,
--        books, articles, FAQs, announcements, pricing and coupons. The app
--        shows only real data; this file seeds none.
-- ─────────────────────────────────────────────────────────────────────────────
