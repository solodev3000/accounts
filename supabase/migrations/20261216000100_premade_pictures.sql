-- Profile pictures are premade: a player picks one of the Monteworks pictures, and nobody uploads anything.
--
-- The user's choice (2026-12-16): no uploads at all, which also leaves nothing to moderate. The pictures are drawn
-- in the Kill Comedy icon style (W:\Kill Comedy\Docs\Icons\profile_pictures.js, exported by
-- Docs/Icons/ProfilePictures/build.py) and served by the accounts website at /avatars/<id>.png, so every game and
-- site can show them.
--
-- 1. public.profile_pictures lists them: anyone may read it, to show the choice.
-- 2. profile_set_picture(p_picture) sets the caller's picture to one of them (profiles.picture, and avatar_url as
--    its address, which is what games read). The upload version, its storage rules and its checks go.
-- 3. A picture can no longer be reported (there's nothing to report), and the admin page has no pictures to skim.

-- ---------------------------------------------------------------------------
-- 1. The pictures
-- ---------------------------------------------------------------------------
create table public.profile_pictures (
  id     text primary key check (id ~ '^[A-Za-z0-9]{2,40}$'),
  name   text not null check (char_length(name) between 1 and 40),
  grp    text not null check (grp in ('People', 'Animals')),
  sort   integer not null,
  active boolean not null default true
);

alter table public.profile_pictures enable row level security;
create policy "profile pictures are readable by everyone"
  on public.profile_pictures for select to anon, authenticated using (true);
revoke insert, update, delete, truncate on public.profile_pictures from anon, authenticated;

insert into public.profile_pictures (id, name, grp, sort) values
  ('EasySmile', 'Easy Smile', 'People', 1),
  ('CurlyGrin', 'Curly Grin', 'People', 2),
  ('Sunny', 'Sunny', 'People', 3),
  ('BigBeard', 'Big Beard', 'People', 4),
  ('Firecracker', 'Firecracker', 'People', 5),
  ('TopKnot', 'Top Knot', 'People', 6),
  ('Bookworm', 'Bookworm', 'People', 7),
  ('Afro', 'Afro', 'People', 8),
  ('SilverFox', 'Silver Fox', 'People', 9),
  ('Punk', 'Punk', 'People', 10),
  ('FlowerBob', 'Flower Bob', 'People', 11),
  ('Shiny', 'Shiny', 'People', 12),
  ('Beanie', 'Beanie', 'People', 13),
  ('CapTip', 'Cap Tip', 'People', 14),
  ('Headphones', 'Headphones', 'People', 15),
  ('Dapper', 'Dapper', 'People', 16),
  ('Shades', 'Shades', 'People', 17),
  ('Ponytail', 'Ponytail', 'People', 18),
  ('Moustache', 'Moustache', 'People', 19),
  ('PinkBob', 'Pink Bob', 'People', 20),
  ('BlueSpikes', 'Blue Spikes', 'People', 21),
  ('Waves', 'Waves', 'People', 22),
  ('Grandpa', 'Grandpa', 'People', 23),
  ('Violet', 'Violet', 'People', 24),
  ('Buzzcut', 'Buzzcut', 'People', 25),
  ('Headband', 'Headband', 'People', 26),
  ('Freckles', 'Freckles', 'People', 27),
  ('Goatee', 'Goatee', 'People', 28),
  ('BlueBeanie', 'Blue Beanie', 'People', 29),
  ('GreenCap', 'Green Cap', 'People', 30),
  ('DJ', 'DJ', 'People', 31),
  ('Gran', 'Gran', 'People', 32),
  ('Cat', 'Cat', 'Animals', 33),
  ('Dog', 'Dog', 'Animals', 34),
  ('Fox', 'Fox', 'Animals', 35),
  ('Bear', 'Bear', 'Animals', 36),
  ('Raccoon', 'Raccoon', 'Animals', 37),
  ('Panda', 'Panda', 'Animals', 38),
  ('Penguin', 'Penguin', 'Animals', 39),
  ('Owl', 'Owl', 'Animals', 40),
  ('Frog', 'Frog', 'Animals', 41),
  ('Pigeon', 'Pigeon', 'Animals', 42),
  ('Koala', 'Koala', 'Animals', 43),
  ('Tiger', 'Tiger', 'Animals', 44),
  ('Monkey', 'Monkey', 'Animals', 45),
  ('Sloth', 'Sloth', 'Animals', 46),
  ('Lion', 'Lion', 'Animals', 47),
  ('RubberChicken', 'Rubber Chicken', 'Animals', 48);

-- Where the pictures are served from, with the slash at the end. A picture's address is this plus "<id>.png".
create function public.picture_base()
returns text
language sql
immutable
set search_path = ''
as $$ select 'https://accounts.monteworks.com/avatars/'::text $$;

-- ---------------------------------------------------------------------------
-- 2. Choosing one
-- ---------------------------------------------------------------------------
alter table public.profiles
  add column picture text references public.profile_pictures (id) on delete set null;

-- Nothing but premade pictures from now on (none were ever uploaded on the live site).
update public.profiles set avatar_url = null, avatar_set_at = null where avatar_url is not null;

-- The upload rules go first: they use the functions below.
do $storage$
begin
  if to_regclass('storage.objects') is null then
    return;
  end if;
  execute 'drop policy if exists "players add pictures to their own folder" on storage.objects';
  execute 'drop policy if exists "players list their own pictures, admins any" on storage.objects';
  execute 'drop policy if exists "players remove their own pictures, admins any" on storage.objects';
end;
$storage$;

drop function public.profile_set_picture(text);
drop function public.avatar_upload_room(text);
drop function public.avatar_name_ok(uuid, text);
drop function public.avatar_base();

-- Sets the caller's picture to one of the premade ones and returns its address. Not during a profile ban.
create function public.profile_set_picture(p_picture text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := public.profile_writer_check();
  v_id   text;
begin
  select pp.id into v_id from public.profile_pictures pp where pp.id = p_picture and pp.active;
  if v_id is null then
    raise exception 'bad_picture' using errcode = '22023';
  end if;
  update public.profiles
  set picture = v_id, avatar_url = public.picture_base() || v_id || '.png', avatar_set_at = now()
  where id = v_user;
  return public.picture_base() || v_id || '.png';
end;
$$;

-- Back to no picture (initials). Allowed during a ban.
create or replace function public.profile_clear_picture()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;
  update public.profiles set picture = null, avatar_url = null, avatar_set_at = null where id = auth.uid();
end;
$$;

-- The caller's own page settings, now with which picture they chose.
create or replace function public.my_profile()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'username', p.username::text,
    'display_name', p.display_name,
    'picture', p.picture,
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

-- ---------------------------------------------------------------------------
-- 3. Reports: a premade picture is nothing to report
-- ---------------------------------------------------------------------------
create or replace function public.profile_report(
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
     or p_kind is null or p_kind not in ('bio', 'name', 'post', 'comment')
     or p_reason is null or p_reason not in ('offensive', 'harassment', 'spam', 'impersonation', 'other')
     or (p_kind in ('post', 'comment')) <> (p_item is not null) then
    raise exception 'bad_report' using errcode = '22023';
  end if;

  v_content := case p_kind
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

-- Open reports, oldest first, each with what the thing is now (null: gone) and whether its owner has a profile ban.
create or replace function public.admin_profile_reports()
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
        limit 100) x), '[]'::jsonb));
end;
$$;

-- An admin taking a picture down now also clears which one it was.
create or replace function public.admin_profile_remove(p_user uuid, p_kind text, p_item bigint default null)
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
    update public.profiles set picture = null, avatar_url = null, avatar_set_at = null where id = p_user;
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
  update public.profile_reports r set open = false
  where r.open and r.kind = 'comment' and not exists (select 1 from public.profile_comments c where c.id = r.item);

  insert into public.admin_log (admin_id, action, target_user, detail)
  values (v_admin, 'profile_remove', p_user,
          jsonb_build_object('kind', p_kind, 'item', p_item, 'content', left(coalesce(v_content, ''), 600)));
end;
$$;

-- ---------------------------------------------------------------------------
-- Who may call what
-- ---------------------------------------------------------------------------
revoke execute on function public.profile_set_picture(text) from public, anon;
grant execute on function public.profile_set_picture(text) to authenticated;
revoke execute on function public.picture_base() from public;
grant execute on function public.picture_base() to anon, authenticated;
