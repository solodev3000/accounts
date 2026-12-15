-- Social profiles: accounts.monteworks.com/u/<username> becomes a player's own page.
--
-- 1. Who can see a page: private, friends only, or anyone with the link (profiles.visibility). The
--    old on/off switch (is_public) stays and follows it, so games built before this keep working:
--    switching it on means "anyone with the link", off means private. A page is never shown to a
--    player either side of a block. Its owner can always see it.
-- 2. A picture and a short bio. The picture is a file in the public 'avatars' bucket that the
--    player uploads themself (the website makes it a 256 x 256 JPEG first); it shows at once, and
--    wherever the player's name does, like the name. avatar_url can no longer be set by players to
--    any address: only profile_set_picture() sets it, to a file in that bucket.
-- 3. Badges: the items a player got from unlock rules. All shown unless the player hides one.
-- 4. Posts: the owner posts short text updates on their page and their friends comment on them.
-- 5. Reports: anyone signed in can report a picture, a bio, a name, a post or a comment. Reports go
--    to the admin page, which can take the thing down or dismiss the report. Built like
--    arcade_reports.
-- 6. A profile ban stops a player posting, commenting and changing their picture, bio or names.
--    It is an ordinary ban (game_characters) from the 'monteworks' website, so it has the same
--    rules as every other ban (3 days unless said otherwise, 45 days at most) and is appealed the
--    same way.
--
-- Limits, in one place: bio 200 characters · post 500 characters, 20 a day · comment 300
-- characters, 100 a day, 200 on one post · reports 20 a day from one player.
--
-- The storage parts only run where Supabase Storage exists (not in the schema tests' stand-in database).

-- ---------------------------------------------------------------------------
-- 0. Helpers
-- ---------------------------------------------------------------------------

-- The website whose ban is a profile ban.
create function public.profile_ban_product()
returns text
language sql
immutable
set search_path = ''
as $$ select 'monteworks'::text $$;

-- True while p_user has a profile ban.
create function public.profile_banned(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.game_characters c
    where c.product_id = public.profile_ban_product() and c.user_id = p_user
      and c.banned and c.banned_until > now());
$$;

-- Text a player wrote, made safe to keep: Windows line ends become plain ones, control characters
-- and the invisible characters that flip text direction are dropped, no more than one empty line
-- in a row, and no space or empty lines at either end.
create function public.profile_clean_text(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$
  select btrim(
    regexp_replace(
      regexp_replace(
        regexp_replace(coalesce(p_text, ''), '\r\n?', E'\n', 'g'),
        '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F‎‏‪-‮⁦-⁩]', '', 'g'),
      '\n[ \t]*\n([ \t]*\n)+', E'\n\n', 'g'),
    E' \t\n');
$$;

-- The caller's id, or an error unless they are signed in with a real (not guest) account and have
-- no profile ban. Used by everything that puts something on a page.
create function public.profile_writer_check()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'sign_in_needed' using errcode = '42501';
  end if;
  if public.profile_banned(auth.uid()) then
    raise exception 'profile_banned' using errcode = 'P0001';
  end if;
  return auth.uid();
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. Who can see a page
-- ---------------------------------------------------------------------------
alter table public.profiles
  add column visibility    text not null default 'private' check (visibility in ('private', 'friends', 'link')),
  add column bio           text not null default '' check (char_length(bio) <= 200),
  add column hidden_badges text[] not null default '{}' check (cardinality(hidden_badges) <= 200),
  add column avatar_set_at timestamptz;

update public.profiles set visibility = 'link' where is_public;

-- Keeps is_public and visibility in step, whichever one was changed (visibility wins when both
-- were), and stops a player with a profile ban from changing their names.
create function public.profiles_keep_visibility()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.visibility is not distinct from old.visibility
     and new.is_public is distinct from old.is_public then
    new.visibility := case when new.is_public then 'link' else 'private' end;
  end if;
  new.is_public := new.visibility <> 'private';

  if tg_op = 'UPDATE' and auth.uid() = new.id
     and (new.username is distinct from old.username or new.display_name is distinct from old.display_name)
     and public.profile_banned(new.id) then
    raise exception 'profile_banned' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger profiles_keep_visibility
  before insert or update on public.profiles
  for each row execute function public.profiles_keep_visibility();

grant select (visibility), update (visibility) on public.profiles to authenticated;

-- May p_viewer (null: signed out) see p_owner's page? Guests and players with no username (the
-- page's address) have no page at all.
create function public.profile_visible(p_owner uuid, p_viewer uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select case
      when p_viewer = p.id then true
      when p.visibility = 'private' then false
      when p_viewer is not null and exists (
             select 1 from public.blocks b
             where (b.blocker = p.id and b.blocked = p_viewer) or (b.blocker = p_viewer and b.blocked = p.id)) then false
      when p.visibility = 'link' then true
      else p_viewer is not null and exists (
             select 1 from public.friendships f
             where f.status = 'accepted'
               and f.user_low = least(p.id, p_viewer) and f.user_high = greatest(p.id, p_viewer))
    end
    from public.profiles p
    join auth.users u on u.id = p.id
    where p.id = p_owner and p.username is not null and not coalesce(u.is_anonymous, false)), false);
$$;

-- ---------------------------------------------------------------------------
-- 2. Picture and bio
-- ---------------------------------------------------------------------------

-- Where pictures are served from, with the slash at the end. A file's address is this plus its name.
create function public.avatar_base()
returns text
language sql
immutable
set search_path = ''
as $$ select 'https://ydxidjricnnztqxbtdjl.supabase.co/storage/v1/object/public/avatars/'::text $$;

-- Players set their picture through profile_set_picture() only. Nothing set avatar_url before
-- this, so any address already there was typed in by hand and goes.
revoke update (avatar_url) on public.profiles from authenticated;
update public.profiles set avatar_url = null where avatar_url is not null;

-- A picture file's name: "<account id>/<a number>.jpg", in the owner's own folder.
create function public.avatar_name_ok(p_user uuid, p_name text)
returns boolean
language sql
immutable
set search_path = ''
as $$ select p_user is not null and coalesce(p_name, '') ~ ('^' || p_user::text || '/[0-9]{10,16}\.jpg$') $$;

-- May the caller put a file with this name in the bucket? Their own folder, a real account with no
-- profile ban, and no more than 3 files there at once (the new one goes up before the old is
-- removed). Used by the bucket's insert policy.
create function public.avatar_upload_room(p_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)
     or not public.avatar_name_ok(auth.uid(), p_name)
     or public.profile_banned(auth.uid()) then
    return false;
  end if;
  return (select count(*) from storage.objects o
          where o.bucket_id = 'avatars' and o.name like auth.uid()::text || '/%') < 3;
end;
$$;

-- Makes a file the caller has uploaded their picture. Returns its address.
create function public.profile_set_picture(p_name text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := public.profile_writer_check();
  v_url  text;
begin
  if not public.avatar_name_ok(v_user, p_name)
     or not exists (select 1 from storage.objects o where o.bucket_id = 'avatars' and o.name = p_name) then
    raise exception 'bad_picture' using errcode = '22023';
  end if;
  v_url := public.avatar_base() || p_name;
  update public.profiles set avatar_url = v_url, avatar_set_at = now() where id = v_user;
  return v_url;
end;
$$;

-- Takes the caller's picture off (the website then removes the file). Allowed during a ban.
create function public.profile_clear_picture()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;
  update public.profiles set avatar_url = null, avatar_set_at = null where id = auth.uid();
end;
$$;

-- Sets the caller's bio (empty clears it) and returns it as kept.
create function public.profile_set_bio(p_bio text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := public.profile_writer_check();
  v_bio  text := public.profile_clean_text(p_bio);
begin
  if char_length(v_bio) > 200 then
    raise exception 'bad_bio' using errcode = '22023';
  end if;
  update public.profiles set bio = v_bio where id = v_user;
  return v_bio;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Badges
-- ---------------------------------------------------------------------------

-- Hides one of the caller's badges from their page, or shows it again.
create function public.profile_hide_badge(p_sku text, p_hidden boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;
  if p_hidden is null or not exists (select 1 from public.skus s where s.id = p_sku) then
    raise exception 'unknown_sku' using errcode = '22023';
  end if;
  update public.profiles
  set hidden_badges = case when p_hidden then array_append(array_remove(hidden_badges, p_sku), p_sku)
                           else array_remove(hidden_badges, p_sku) end
  where id = auth.uid();
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Posts and comments
-- ---------------------------------------------------------------------------
create table public.profile_posts (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  body       text not null check (char_length(body) between 1 and 500),
  created_at timestamptz not null default now()
);

create index profile_posts_by_user on public.profile_posts (user_id, id desc);

alter table public.profile_posts enable row level security;
revoke all on public.profile_posts from anon, authenticated;

create table public.profile_comments (
  id         bigint generated always as identity primary key,
  post_id    bigint not null references public.profile_posts (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  body       text not null check (char_length(body) between 1 and 300),
  created_at timestamptz not null default now()
);

create index profile_comments_by_post on public.profile_comments (post_id, id);
create index profile_comments_by_user on public.profile_comments (user_id, created_at desc);

alter table public.profile_comments enable row level security;
revoke all on public.profile_comments from anon, authenticated;

-- Posts on the caller's own page. Returns the post's id.
create function public.profile_post(p_body text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := public.profile_writer_check();
  v_body text := public.profile_clean_text(p_body);
  v_id   bigint;
begin
  if char_length(v_body) < 1 or char_length(v_body) > 500 then
    raise exception 'bad_post' using errcode = '22023';
  end if;
  if (select p.username from public.profiles p where p.id = v_user) is null then
    raise exception 'username_needed' using errcode = 'P0001';
  end if;
  if (select count(*) from public.profile_posts t
      where t.user_id = v_user and t.created_at > now() - interval '1 day') >= 20 then
    raise exception 'too_many_posts' using errcode = 'P0001';
  end if;

  insert into public.profile_posts (user_id, body) values (v_user, v_body) returning id into v_id;
  return v_id;
end;
$$;

-- The owner takes one of their posts down, with its comments.
create function public.profile_post_delete(p_post bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.profile_posts where id = p_post and user_id = auth.uid();
  if not found then
    raise exception 'no_post' using errcode = 'P0001';
  end if;
end;
$$;

-- Comments on a post. The page's owner and their friends may, while they can see the page.
-- Returns the comment's id.
create function public.profile_comment(p_post bigint, p_body text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user  uuid := public.profile_writer_check();
  v_body  text := public.profile_clean_text(p_body);
  v_owner uuid;
  v_id    bigint;
begin
  select t.user_id into v_owner from public.profile_posts t where t.id = p_post;
  if v_owner is null or not public.profile_visible(v_owner, v_user) then
    raise exception 'no_post' using errcode = 'P0001';
  end if;
  if v_owner <> v_user and not exists (
      select 1 from public.friendships f
      where f.status = 'accepted'
        and f.user_low = least(v_owner, v_user) and f.user_high = greatest(v_owner, v_user)) then
    raise exception 'friends_only' using errcode = 'P0001';
  end if;
  if char_length(v_body) < 1 or char_length(v_body) > 300 then
    raise exception 'bad_comment' using errcode = '22023';
  end if;
  if (select count(*) from public.profile_comments c
      where c.user_id = v_user and c.created_at > now() - interval '1 day') >= 100 then
    raise exception 'too_many_comments' using errcode = 'P0001';
  end if;
  if (select count(*) from public.profile_comments c where c.post_id = p_post) >= 200 then
    raise exception 'post_full' using errcode = 'P0001';
  end if;

  insert into public.profile_comments (post_id, user_id, body) values (p_post, v_user, v_body) returning id into v_id;
  return v_id;
end;
$$;

-- Takes a comment down: its writer may, and so may the owner of the page it is on.
create function public.profile_comment_delete(p_comment bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.profile_comments c
  using public.profile_posts t
  where c.id = p_comment and t.id = c.post_id and auth.uid() in (c.user_id, t.user_id);
  if not found then
    raise exception 'no_comment' using errcode = 'P0001';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. What a page shows
-- ---------------------------------------------------------------------------

-- The page's contents, or null when the caller may not see it (a private page, a friends-only page
-- of someone who isn't their friend, a block either way, a guest, or no such player: all the same).
--   badges: unlocked items the owner hasn't hidden.
--   viewer: null when signed out; else how the caller stands with the owner ('self', 'friends',
--           'outgoing' request, 'incoming' request or 'none') and what they may do here.
create or replace function public.public_profile(p_username text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p.id,
    'username', p.username::text,
    'display_name', p.display_name,
    'avatar_url', p.avatar_url,
    'bio', p.bio,
    'visibility', p.visibility,
    'member_since', p.created_at,
    'online', coalesce(p.last_seen_at > now() - interval '2 minutes', false),
    'current_product', (
      select jsonb_build_object('id', c.id, 'name', c.name)
      from public.products c
      where c.id = p.current_product and p.last_seen_at > now() - interval '2 minutes'),
    'games', coalesce((
      select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name) order by g.name)
      from public.products g
      where not g.is_website
        and (exists (select 1 from public.product_plays pp where pp.product_id = g.id and pp.user_id = p.id)
          or exists (select 1 from public.game_characters gc where gc.product_id = g.id and gc.user_id = p.id)
          or exists (select 1 from public.saves sv where sv.product_id = g.id and sv.user_id = p.id)
          or exists (select 1 from public.leaderboard_scores ls
                     join public.leaderboards lb on lb.id = ls.leaderboard_id
                     where lb.product_id = g.id and ls.user_id = p.id))), '[]'::jsonb),
    'ranks', coalesce((
      select jsonb_agg(jsonb_build_object(
        'leaderboard', b.id,
        'name', b.name,
        'product', pr.name,
        'score', s.score,
        'rank', 1 + (
          select count(*) from public.leaderboard_scores o
          where o.leaderboard_id = s.leaderboard_id
            and case when b.sort = 'desc' then o.score > s.score else o.score < s.score end))
        order by pr.name, b.name)
      from public.leaderboard_scores s
      join public.leaderboards b on b.id = s.leaderboard_id
      join public.products pr on pr.id = b.product_id
      where s.user_id = p.id), '[]'::jsonb),
    'badges', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', k.id, 'name', k.name, 'game', g.name, 'unlocked_at', e.granted_at) order by e.granted_at desc, k.id)
      from public.entitlements e
      join public.skus k on k.id = e.sku_id
      left join public.products g on g.id = k.product_id
      where e.user_id = p.id and e.source = 'unlock' and not (k.id = any (p.hidden_badges))), '[]'::jsonb),
    'viewer', case when auth.uid() is not null then (
      select jsonb_build_object(
        'relation', r.relation,
        'can_post', r.relation = 'self' and r.writer,
        'can_comment', r.relation in ('self', 'friends') and r.writer,
        'can_report', r.relation <> 'self')
      from (
        select
          case when auth.uid() = p.id then 'self'
               else coalesce((
                 select case when f.status = 'accepted' then 'friends'
                             when f.requested_by = auth.uid() then 'outgoing' else 'incoming' end
                 from public.friendships f
                 where f.user_low = least(p.id, auth.uid()) and f.user_high = greatest(p.id, auth.uid())), 'none')
          end as relation,
          not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)
            and not public.profile_banned(auth.uid()) as writer) r) end)
  from public.profiles p
  where p.username operator(extensions.=) p_username::extensions.citext
    and public.profile_visible(p.id, auth.uid());
$$;

-- A page's posts, newest first, 10 at a time (p_before: the id of the last post already shown),
-- each with its comments oldest first. Comments by a player the page's owner or the caller has
-- blocked are left out. Null when the caller may not see the page.
create function public.profile_posts(p_username text, p_before bigint default null)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select jsonb_agg(x.post order by x.id desc)
    from (
      select t.id, jsonb_build_object(
        'id', t.id,
        'body', t.body,
        'created_at', t.created_at,
        'comments', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', c.id, 'user_id', c.user_id, 'username', a.username::text, 'display_name', a.display_name,
            'avatar_url', a.avatar_url, 'body', c.body, 'created_at', c.created_at,
            'has_page', public.profile_visible(c.user_id, auth.uid())) order by c.id)
          from public.profile_comments c
          join public.profiles a on a.id = c.user_id
          where c.post_id = t.id
            and not exists (
              select 1 from public.blocks b
              where (b.blocker = p.id and b.blocked = c.user_id)
                 or (b.blocker = auth.uid() and b.blocked = c.user_id))), '[]'::jsonb)) as post
      from public.profile_posts t
      where t.user_id = p.id and (p_before is null or t.id < p_before)
      order by t.id desc
      limit 10) x), '[]'::jsonb)
  from public.profiles p
  where p.username operator(extensions.=) p_username::extensions.citext
    and public.profile_visible(p.id, auth.uid());
$$;

-- The caller's own profile settings, for their account page: what the page shows plus the parts
-- only they see (hidden badges, a profile ban).
create function public.my_profile()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'username', p.username::text,
    'display_name', p.display_name,
    'avatar_url', p.avatar_url,
    'bio', p.bio,
    'visibility', p.visibility,
    'badges', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', k.id, 'name', k.name, 'game', g.name, 'unlocked_at', e.granted_at,
        'hidden', k.id = any (p.hidden_badges)) order by e.granted_at desc, k.id)
      from public.entitlements e
      join public.skus k on k.id = e.sku_id
      left join public.products g on g.id = k.product_id
      where e.user_id = p.id and e.source = 'unlock'), '[]'::jsonb),
    'banned_until', (
      select c.banned_until from public.game_characters c
      where c.product_id = public.profile_ban_product() and c.user_id = p.id
        and c.banned and c.banned_until > now()))
  from public.profiles p
  where p.id = auth.uid();
$$;

-- Friends now say whether the caller can open their page.
drop function public.friends_list();

create function public.friends_list()
returns table (
  user_id uuid, username text, display_name text, avatar_url text,
  status text, online boolean, current_product text, last_seen_at timestamptz, current_server text,
  has_page boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select
    p.id,
    p.username::text,
    p.display_name,
    p.avatar_url,
    case
      when f.status = 'accepted' then 'accepted'
      when f.requested_by = auth.uid() then 'outgoing'
      else 'incoming'
    end,
    f.status = 'accepted' and p.last_seen_at > now() - interval '2 minutes',
    case when f.status = 'accepted' and p.last_seen_at > now() - interval '2 minutes'
         then p.current_product end,
    case when f.status = 'accepted' then p.last_seen_at end,
    case when f.status = 'accepted' and p.last_seen_at > now() - interval '2 minutes'
         then p.current_server end,
    public.profile_visible(p.id, auth.uid())
  from public.friendships f
  join public.profiles p
    on p.id = case when f.user_low = auth.uid() then f.user_high else f.user_low end
  where auth.uid() in (f.user_low, f.user_high);
$$;

-- And so do the players on a leaderboard.
drop function public.leaderboard_top(text, integer, boolean);

create function public.leaderboard_top(
  p_leaderboard text, p_limit integer default 50, p_friends_only boolean default false)
returns table (
  rank bigint, user_id uuid, username text, display_name text, avatar_url text, score bigint, has_page boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select
    rank() over (order by case when b.sort = 'desc' then -s.score else s.score end),
    s.user_id, p.username::text, p.display_name, p.avatar_url, s.score,
    public.profile_visible(s.user_id, auth.uid())
  from public.leaderboard_scores s
  join public.leaderboards b on b.id = s.leaderboard_id
  join public.profiles p on p.id = s.user_id
  where s.leaderboard_id = p_leaderboard
    and auth.uid() is not null
    and (not p_friends_only
         or s.user_id = auth.uid()
         or exists (
              select 1 from public.friendships f
              where f.status = 'accepted'
                and f.user_low = least(auth.uid(), s.user_id)
                and f.user_high = greatest(auth.uid(), s.user_id)))
  order by 1, s.updated_at
  limit least(greatest(coalesce(p_limit, 50), 1), 200);
$$;

-- ---------------------------------------------------------------------------
-- 6. Reports
-- ---------------------------------------------------------------------------
create table public.profile_reports (
  id         bigint generated always as identity primary key,
  target     uuid not null references auth.users (id) on delete cascade,
  kind       text not null check (kind in ('picture', 'bio', 'name', 'post', 'comment')),
  -- the post or comment, for those
  item       bigint,
  -- what it was when reported (a picture: its address), so the admin sees it after a change
  content    text not null check (char_length(content) between 1 and 600),
  reason     text not null check (reason in ('offensive', 'harassment', 'spam', 'impersonation', 'other')),
  detail     text not null default '' check (char_length(detail) <= 500),
  reporter   uuid references auth.users (id) on delete set null,
  open       boolean not null default true,
  created_at timestamptz not null default now(),
  check ((kind in ('post', 'comment')) = (item is not null))
);

create index profile_reports_open on public.profile_reports (open, created_at);
create index profile_reports_by_reporter on public.profile_reports (reporter, created_at desc);
create index profile_reports_by_target on public.profile_reports (target, open);

alter table public.profile_reports enable row level security;
revoke all on public.profile_reports from anon, authenticated;

-- Reports p_user's picture, bio, name, or one of their posts or comments (p_item). A second report
-- of the same thing by the same player, and floods (20 a day from one player, 50 open about one
-- player, 500 a day in all), are quietly turned away.
create function public.profile_report(
  p_user uuid, p_kind text, p_reason text, p_detail text default '', p_item bigint default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me      uuid := auth.uid();
  v_content text;
begin
  if v_me is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;
  if p_user is null or p_user = v_me
     or p_kind is null or p_kind not in ('picture', 'bio', 'name', 'post', 'comment')
     or p_reason is null or p_reason not in ('offensive', 'harassment', 'spam', 'impersonation', 'other')
     or (p_kind in ('post', 'comment')) <> (p_item is not null) then
    raise exception 'bad_report' using errcode = '22023';
  end if;

  v_content := case p_kind
    when 'picture' then (select p.avatar_url from public.profiles p where p.id = p_user)
    when 'bio' then (select nullif(p.bio, '') from public.profiles p where p.id = p_user)
    when 'name' then (select nullif(concat_ws(' ', p.display_name, '@' || p.username::text), '')
                      from public.profiles p where p.id = p_user)
    when 'post' then (select t.body from public.profile_posts t where t.id = p_item and t.user_id = p_user)
    when 'comment' then (select c.body from public.profile_comments c where c.id = p_item and c.user_id = p_user)
  end;
  if v_content is null then
    raise exception 'nothing_to_report' using errcode = 'P0001';
  end if;

  if exists (select 1 from public.profile_reports r
             where r.open and r.reporter = v_me and r.target = p_user and r.kind = p_kind
               and r.item is not distinct from p_item)
     or (select count(*) from public.profile_reports r
         where r.reporter = v_me and r.created_at > now() - interval '1 day') >= 20
     or (select count(*) from public.profile_reports r where r.target = p_user and r.open) >= 50
     or (select count(*) from public.profile_reports r where r.created_at > now() - interval '1 day') >= 500 then
    return;
  end if;

  insert into public.profile_reports (target, kind, item, content, reason, detail, reporter)
  values (p_user, p_kind, p_item, left(v_content, 600), p_reason,
          left(public.profile_clean_text(p_detail), 500), v_me);
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. For admins (accounts.monteworks.com/admin)
-- ---------------------------------------------------------------------------

-- Open reports, oldest first, each with what the thing is now (null: gone) and whether its owner
-- has a profile ban; and the 30 newest pictures, to skim.
create function public.admin_profile_reports()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.admin_check();
  return jsonb_build_object(
    'reports', coalesce((
      select jsonb_agg(x.entry order by x.created_at, x.id)
      from (
        select r.id, r.created_at, jsonb_build_object(
          'id', r.id, 'target', r.target, 'username', p.username::text, 'display_name', p.display_name,
          'kind', r.kind, 'item', r.item, 'content', r.content,
          'current', case r.kind
            when 'picture' then p.avatar_url
            when 'bio' then nullif(p.bio, '')
            when 'name' then nullif(concat_ws(' ', p.display_name, '@' || p.username::text), '')
            when 'post' then (select t.body from public.profile_posts t where t.id = r.item)
            when 'comment' then (select c.body from public.profile_comments c where c.id = r.item)
          end,
          'reason', r.reason, 'detail', r.detail, 'reporter', rp.username::text, 'created_at', r.created_at,
          'banned_until', (
            select c.banned_until from public.game_characters c
            where c.product_id = public.profile_ban_product() and c.user_id = r.target
              and c.banned and c.banned_until > now())) as entry
        from public.profile_reports r
        join public.profiles p on p.id = r.target
        left join public.profiles rp on rp.id = r.reporter
        where r.open
        order by r.created_at, r.id
        limit 100) x), '[]'::jsonb),
    'pictures', coalesce((
      select jsonb_agg(jsonb_build_object(
        'user_id', x.id, 'username', x.username, 'display_name', x.display_name,
        'avatar_url', x.avatar_url, 'set_at', x.avatar_set_at) order by x.avatar_set_at desc nulls last)
      from (
        select p.id, p.username::text as username, p.display_name, p.avatar_url, p.avatar_set_at
        from public.profiles p
        where p.avatar_url is not null
        order by p.avatar_set_at desc nulls last
        limit 30) x), '[]'::jsonb));
end;
$$;

-- Takes something off a player's page: their picture, bio, names (username and display name),
-- or a post or comment (p_item). Closes the open reports about it and writes it to the log.
-- A removed picture's file is removed by the admin page.
create function public.admin_profile_remove(p_user uuid, p_kind text, p_item bigint default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin   uuid := public.admin_check();
  v_content text;
begin
  if p_kind is null or p_kind not in ('picture', 'bio', 'name', 'post', 'comment')
     or (p_kind in ('post', 'comment')) <> (p_item is not null)
     or not exists (select 1 from auth.users u where u.id = p_user) then
    raise exception 'bad_remove' using errcode = '22023';
  end if;

  if p_kind = 'picture' then
    select p.avatar_url into v_content from public.profiles p where p.id = p_user;
    update public.profiles set avatar_url = null, avatar_set_at = null where id = p_user;
  elsif p_kind = 'bio' then
    select p.bio into v_content from public.profiles p where p.id = p_user;
    update public.profiles set bio = '' where id = p_user;
  elsif p_kind = 'name' then
    select concat_ws(' ', p.display_name, '@' || p.username::text) into v_content
    from public.profiles p where p.id = p_user;
    update public.profiles set username = null, display_name = null where id = p_user;
  elsif p_kind = 'post' then
    delete from public.profile_posts t where t.id = p_item and t.user_id = p_user returning t.body into v_content;
  else
    delete from public.profile_comments c where c.id = p_item and c.user_id = p_user returning c.body into v_content;
  end if;

  update public.profile_reports r set open = false
  where r.open and r.target = p_user and r.kind = p_kind and r.item is not distinct from p_item;
  -- reports about comments that went with a removed post
  update public.profile_reports r set open = false
  where r.open and r.kind = 'comment' and not exists (select 1 from public.profile_comments c where c.id = r.item);

  insert into public.admin_log (admin_id, action, target_user, detail)
  values (v_admin, 'profile_remove', p_user,
          jsonb_build_object('kind', p_kind, 'item', p_item, 'content', left(coalesce(v_content, ''), 600)));
end;
$$;

-- A report needs nothing done.
create function public.admin_profile_report_close(p_report bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin  uuid := public.admin_check();
  v_target uuid;
begin
  update public.profile_reports set open = false where id = p_report and open returning target into v_target;
  if v_target is null then
    raise exception 'no_open_report' using errcode = 'P0001';
  end if;
  insert into public.admin_log (admin_id, action, target_user, detail)
  values (v_admin, 'profile_report_dismissed', v_target, jsonb_build_object('report', p_report));
end;
$$;

-- Bans as before, and now from the 'monteworks' website too: that is the profile ban.
create or replace function public.admin_set_ban(
  p_user uuid, p_product text, p_banned boolean,
  p_hours integer default null, p_reason text default null, p_note text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin uuid := public.admin_check();
begin
  if p_user is null or p_banned is null
     or not exists (select 1 from auth.users u where u.id = p_user)
     or not exists (select 1 from public.products g
                    where g.id = p_product and (not g.is_website or g.id = public.profile_ban_product())) then
    raise exception 'bad_ban' using errcode = '22023';
  end if;

  insert into public.game_characters (product_id, user_id)
  values (p_product, p_user)
  on conflict (product_id, user_id) do nothing;

  perform public.game_ban_apply(null, p_product, p_user, p_banned, p_hours, p_reason, p_note);

  insert into public.admin_log (admin_id, action, target_user, product_id, detail)
  values (v_admin, case when p_banned then 'ban' else 'unban' end, p_user, p_product,
          case when p_banned
               then jsonb_build_object('hours', coalesce(p_hours, 72), 'reason', nullif(btrim(coalesce(p_reason, '')), ''))
               else '{}'::jsonb end);
end;
$$;

-- The admin page's front and player view gain the social parts. The versions before this stay,
-- under new names, and the new ones add to what they return.
alter function public.admin_overview() rename to admin_overview_base;
revoke execute on function public.admin_overview_base() from public, anon, authenticated;

create function public.admin_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return public.admin_overview_base() || jsonb_build_object(
    'profile_reports', (select count(*) from public.profile_reports r where r.open));
end;
$$;

alter function public.admin_player(uuid) rename to admin_player_base;
revoke execute on function public.admin_player_base(uuid) from public, anon, authenticated;

create function public.admin_player(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_base jsonb := public.admin_player_base(p_user);
begin
  if v_base is null then
    return null;
  end if;
  return v_base || jsonb_build_object('social', (
    select jsonb_build_object(
      'visibility', p.visibility,
      'avatar_url', p.avatar_url,
      'bio', p.bio,
      'posts', (select count(*) from public.profile_posts t where t.user_id = p.id),
      'comments', (select count(*) from public.profile_comments c where c.user_id = p.id),
      'open_reports', (select count(*) from public.profile_reports r where r.target = p.id and r.open),
      'ban', (
        select jsonb_build_object('banned_at', c.banned_at, 'banned_until', c.banned_until,
                                  'reason', c.ban_reason, 'note', n.note)
        from public.game_characters c
        left join public.game_ban_notes n on n.product_id = c.product_id and n.user_id = c.user_id
        where c.product_id = public.profile_ban_product() and c.user_id = p.id
          and c.banned and c.banned_until > now()))
    from public.profiles p where p.id = p_user));
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Download my data: posts, comments and reports sent come along
-- ---------------------------------------------------------------------------
alter function public.account_export() rename to account_export_base;
revoke execute on function public.account_export_base() from public, anon, authenticated;

create function public.account_export()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_base jsonb := public.account_export_base();
  v_user uuid := auth.uid();
begin
  return v_base || jsonb_build_object(
    'posts', coalesce((
      select jsonb_agg(jsonb_build_object('id', t.id, 'body', t.body, 'created_at', t.created_at) order by t.id)
      from public.profile_posts t where t.user_id = v_user), '[]'::jsonb),
    'comments', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'post_id', c.post_id, 'post_owner', o.username::text, 'body', c.body, 'created_at', c.created_at)
        order by c.id)
      from public.profile_comments c
      join public.profile_posts t on t.id = c.post_id
      join public.profiles o on o.id = t.user_id
      where c.user_id = v_user), '[]'::jsonb),
    'reports_sent', coalesce((
      select jsonb_agg(jsonb_build_object(
        'kind', r.kind, 'reason', r.reason, 'detail', r.detail, 'created_at', r.created_at) order by r.id)
      from public.profile_reports r where r.reporter = v_user), '[]'::jsonb));
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. Who may call what
-- ---------------------------------------------------------------------------
do $$
declare
  f text;
begin
  -- inside only
  foreach f in array array[
    'public.profile_banned(uuid)', 'public.profile_clean_text(text)', 'public.profile_writer_check()',
    'public.profile_visible(uuid, uuid)', 'public.avatar_name_ok(uuid, text)', 'public.profiles_keep_visibility()']
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
  end loop;

  -- signed-in players
  foreach f in array array[
    'public.avatar_upload_room(text)', 'public.profile_set_picture(text)', 'public.profile_clear_picture()',
    'public.profile_set_bio(text)', 'public.profile_hide_badge(text, boolean)',
    'public.profile_post(text)', 'public.profile_post_delete(bigint)',
    'public.profile_comment(bigint, text)', 'public.profile_comment_delete(bigint)',
    'public.my_profile()', 'public.friends_list()', 'public.leaderboard_top(text, integer, boolean)',
    'public.profile_report(uuid, text, text, text, bigint)',
    'public.admin_profile_reports()', 'public.admin_profile_remove(uuid, text, bigint)',
    'public.admin_profile_report_close(bigint)', 'public.admin_overview()', 'public.admin_player(uuid)',
    'public.account_export()']
  loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;

  -- anyone, signed in or not: what a page shows
  foreach f in array array['public.profile_posts(text, bigint)', 'public.profile_ban_product()', 'public.avatar_base()']
  loop
    execute format('revoke execute on function %s from public', f);
    execute format('grant execute on function %s to anon, authenticated', f);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. The pictures (Supabase Storage)
-- ---------------------------------------------------------------------------
do $storage$
begin
  if to_regclass('storage.objects') is null then
    return;
  end if;

  -- public: a picture's address works for anyone, like a name. 512 KB a file, JPEG only.
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('avatars', 'avatars', true, 524288, array['image/jpeg'])
  on conflict (id) do nothing;

  execute $p$
    create policy "players add pictures to their own folder"
      on storage.objects for insert to authenticated
      with check (bucket_id = 'avatars' and public.avatar_upload_room(name))
  $p$;
  execute $p$
    create policy "players list their own pictures, admins any"
      on storage.objects for select to authenticated
      using (bucket_id = 'avatars' and (split_part(name, '/', 1) = (select auth.uid())::text or public.is_admin()))
  $p$;
  execute $p$
    create policy "players remove their own pictures, admins any"
      on storage.objects for delete to authenticated
      using (bucket_id = 'avatars' and (split_part(name, '/', 1) = (select auth.uid())::text or public.is_admin()))
  $p$;
end;
$storage$;
