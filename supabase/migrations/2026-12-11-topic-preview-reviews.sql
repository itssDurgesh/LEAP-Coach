-- ─────────────────────────────────────────────────────────────────────────────
-- Topic preview, review moderation, hand-added reviews and unread announcements.
--
-- HOW TO RUN: paste this whole file into the Supabase SQL editor and execute.
-- It is idempotent: safe to run more than once. Run it after
-- 2026-08-19-course-ratings.sql, which creates course_ratings.
--
-- Until this has run the site keeps working:
--   • The topic preview shows the description and contents, but no "What you'll
--     learn" list and no reviews. Every published topic is listed for visitors,
--     and the home carousel picks topics by itself.
--   • Saving a topic whose preview settings were changed in the editor is refused
--     with a message naming this update, so nothing is dropped silently.
--   • Admin → Reviews says this update is needed before reviews can be managed.
--   • The unread count on Announcements is kept in the browser only.
--   • The dashboard leaderboard is worked out in the browser (section 7).
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. Topic preview settings ────────────────────────────────────────────────
alter table public.courses add column if not exists learn_points     jsonb   not null default '[]';
alter table public.courses add column if not exists show_to_visitors boolean not null default true;
alter table public.courses add column if not exists featured_on_home boolean not null default false;
alter table public.courses add column if not exists reviews_mode     text    not null default 'all';
alter table public.courses drop constraint if exists courses_reviews_mode_check;
alter table public.courses add constraint courses_reviews_mode_check
  check (reviews_mode in ('all', 'featured', 'hidden'));

-- ── 2. Learner reviews: admin can hide or feature them ───────────────────────
alter table public.course_ratings add column if not exists hidden   boolean not null default false;
alter table public.course_ratings add column if not exists featured boolean not null default false;

-- A learner may edit their own rating ("course_ratings update own"), but only an
-- admin may change whether it is hidden or featured.
create or replace function public.protect_review_flags()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.role() = 'service_role' or public.is_admin() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.hidden := false;
    new.featured := false;
  else
    new.hidden := old.hidden;
    new.featured := old.featured;
  end if;
  return new;
end $$;
drop trigger if exists course_ratings_protect_flags on public.course_ratings;
create trigger course_ratings_protect_flags
  before insert or update on public.course_ratings
  for each row execute function public.protect_review_flags();

-- ── 3. Reviews the admin adds by hand (feedback collected offline) ───────────
-- course_id null = a general review, shown on the home page when featured.
create table if not exists public.manual_reviews (
  id           text primary key,
  course_id    text references public.courses (id) on delete cascade,
  author_name  text not null default '',
  author_title text not null default '',
  stars        int  not null default 5 check (stars between 1 and 5),
  review       text not null default '',
  featured     boolean not null default false,
  hidden       boolean not null default false,
  created_at   timestamptz not null default now()
);
create index if not exists manual_reviews_course_idx on public.manual_reviews (course_id);
alter table public.manual_reviews enable row level security;
-- Visitors read them through topic_reviews() below; the table itself is admin-only.
drop policy if exists "manual_reviews admin" on public.manual_reviews;
create policy "manual_reviews admin" on public.manual_reviews
  for all using ((select public.is_admin())) with check ((select public.is_admin()));

-- ── 4. What the topic preview and the home page show ─────────────────────────
-- p_course_id = one topic's reviews, as its "reviews" setting allows; null = the
-- featured reviews of every topic plus featured general ones, for the home page.
-- Learners appear by first name and last initial with their path; only reviews
-- with words in them are listed (the star average covers the rest).
create or replace function public.topic_reviews(p_course_id text default null)
returns table (
  id text, source text, course_id text, name text, title text,
  stars int, review text, featured boolean, created_at timestamptz
)
language sql stable security definer set search_path = public as $$
  select * from (
    select r.id, 'learner'::text, r.course_id,
           coalesce(nullif(split_part(trim(coalesce(p.name, '')), ' ', 1), ''), 'A learner')
             || case when strpos(trim(coalesce(p.name, '')), ' ') > 0
                     then ' ' || upper(left(regexp_replace(trim(p.name), '^.*\s', ''), 1)) || '.'
                     else '' end,
           case p.role when 'student' then 'Student'
                       when 'professional' then 'Professional'
                       when 'entrepreneur' then 'Entrepreneur / CXO'
                       else '' end,
           r.stars, trim(r.review), r.featured, r.created_at
      from public.course_ratings r
      join public.courses c on c.id = r.course_id and c.published
      left join public.profiles p on p.id = r.user_id
     where not r.hidden
       and trim(coalesce(r.review, '')) <> ''
       and (
         (p_course_id is null and r.featured)
         or (r.course_id = p_course_id and c.reviews_mode <> 'hidden' and (c.reviews_mode = 'all' or r.featured))
       )
    union all
    select m.id, 'manual'::text, m.course_id, m.author_name, m.author_title,
           m.stars, m.review, m.featured, m.created_at
      from public.manual_reviews m
      left join public.courses c on c.id = m.course_id
     where not m.hidden
       and trim(m.review) <> ''
       and (
         (p_course_id is null and m.featured and (m.course_id is null or c.published))
         or (m.course_id = p_course_id and c.reviews_mode <> 'hidden' and (c.reviews_mode = 'all' or m.featured))
       )
  ) t (id, source, course_id, name, title, stars, review, featured, created_at)
  order by featured desc, created_at desc
  limit 60;
$$;
grant execute on function public.topic_reviews(text) to anon, authenticated, service_role;

-- ── 5. Unread announcements ──────────────────────────────────────────────────
-- When each learner last opened the Announcements page. Anything published after
-- that is unread, and counts on the menu badge.
create table if not exists public.announcement_seen (
  user_id text primary key references public.profiles (id) on delete cascade,
  seen_at timestamptz not null default now()
);
alter table public.announcement_seen enable row level security;
drop policy if exists "announcement_seen own" on public.announcement_seen;
create policy "announcement_seen own" on public.announcement_seen
  for all using ((select auth.jwt() ->> 'sub') = user_id)
  with check ((select auth.jwt() ->> 'sub') = user_id);

-- ── 6. Column grants ─────────────────────────────────────────────────────────
-- The 2026-11-05 lockdown grants columns one by one, so new columns of courses
-- stay unreadable until the grants are applied again.
do $$
begin
  if exists (select 1 from pg_proc where proname = 'apply_column_privileges') then
    perform public.apply_column_privileges();
  end if;
end $$;

-- ── 7. One leaderboard function ──────────────────────────────────────────────
-- The live database also had leaderboard(p_period, p_role, p_limit), added by
-- hand and used by nothing in the app. With two versions, the app's call
-- leaderboard(p_role, p_limit) was refused as ambiguous (PGRST203), and the
-- dashboard fell back to working the leaderboard out in the browser. The app's
-- version (2026-11-04 migration) stays.
drop function if exists public.leaderboard(text, text, int);
