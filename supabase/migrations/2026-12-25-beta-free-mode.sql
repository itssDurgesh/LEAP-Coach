-- ─────────────────────────────────────────────────────────────────────────────
-- Beta switch (hide pricing, every topic free) and wording fixes in saved text.
--
-- HOW TO RUN: paste this whole file into the Supabase SQL editor and execute.
-- It is one transaction (if a statement fails, nothing changes) and safe to run
-- twice. Run it after 2026-11-05-lock-paid-content.sql.
--
-- Until this has run the site keeps working with prices visible, and the switch
-- in Admin → Plans & Coupons answers with a message naming this file. Running it
-- does NOT turn the switch on.
-- ─────────────────────────────────────────────────────────────────────────────

begin;

-- ── 1. The switch ────────────────────────────────────────────────────────────
alter table public.pricing_tiers add column if not exists free_mode boolean not null default false;

-- ── 2. While it is on, everyone signed in may open every topic ───────────────
-- Same function as in 2026-11-05 with one added line (free_mode).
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

-- A learner may enrol in any topic they may open. Replaces the earlier rules, which
-- looked at the price themselves and so would not know about the switch.
drop policy if exists "enrollments free self-enrol" on public.enrollments;
drop policy if exists "enrollments self-enrol"      on public.enrollments;
create policy "enrollments self-enrol" on public.enrollments
  for insert with check (
    (select auth.jwt() ->> 'sub') = user_id
    and public.has_course_access(course_id)
  );

-- ── 3. Wording in text saved from the admin panel ────────────────────────────
-- Saved text wins over the defaults in the code, so it is corrected here:
-- "High-Performance Star(s)" everywhere, one spelling of "Organisational
-- Behaviour", and the new heading of the topics section on the home page.
update public.site_content
   set content = regexp_replace(
         regexp_replace(
           replace(content::text, 'Creating  High', 'Creating High'),
           'high[ -]performance star', 'High-Performance Star', 'gi'),
         'Organizational Behaviou?r', 'Organisational Behaviour', 'g')::jsonb;

update public.site_content set content = jsonb_set(content, '{featuredTag}', '"Coaching topics"')
 where content ->> 'featuredTag' = 'Featured programs';
update public.site_content set content = jsonb_set(content, '{featuredTitle}', '"Explore LEAP catalog"')
 where content ->> 'featuredTitle' = 'Learn from the best minds';

update public.team_members
   set title = regexp_replace(title, 'Organizational Behaviou?r', 'Organisational Behaviour', 'g'),
       bio   = regexp_replace(bio,   'Organizational Behaviou?r', 'Organisational Behaviour', 'g')
 where title ~ 'Organizational Behaviou?r' or bio ~ 'Organizational Behaviou?r';

update public.courses
   set instructor_title = regexp_replace(instructor_title, 'Organizational Behaviou?r', 'Organisational Behaviour', 'g'),
       instructor_bio   = regexp_replace(instructor_bio,   'Organizational Behaviou?r', 'Organisational Behaviour', 'g')
 where instructor_title ~ 'Organizational Behaviou?r' or instructor_bio ~ 'Organizational Behaviou?r';

commit;

notify pgrst, 'reload schema'; -- the site sees the new column at once
