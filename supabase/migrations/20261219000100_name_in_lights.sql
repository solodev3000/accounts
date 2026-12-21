-- Name in lights: a player's page (accounts.monteworks.com/u/<username>) becomes their own marquee.
--
-- 1. Any game can take the spotlight on a page. What a game shows there is data, not code: a row in
--    game_spotlights (its colour, art and scene), its numbers in game_stats, and the rungs of its
--    career in game_ranks. The numbers are read from the player's record in that game
--    (game_characters.data), which only the game's official servers write. A new game joins by
--    adding its rows; no game and no website code changes.
-- 2. Players design their page from premade choices (profile_styles), the way they pick a premade
--    picture: no free text and no uploads, so there is nothing new to moderate. The choice is kept
--    in profiles.design and set with profile_set_design(), which takes nothing it doesn't know.
-- 3. One post can be pinned to the top of the page.
--
-- What a player leaves off their page (their numbers, the bad nights, their games, badges or
-- leaderboard places) is left out here, so nobody else is ever sent it. The owner is sent all of
-- it, for the designer; the website leaves it out of what it draws.

-- ---------------------------------------------------------------------------
-- 1. Games in the spotlight
-- ---------------------------------------------------------------------------
create table public.game_spotlights (
  product_id text primary key references public.products (id) on delete cascade,
  tagline    text not null default '' check (char_length(tagline) <= 80),
  -- The game's own light, "#rrggbb".
  colour     text not null check (colour ~ '^#[0-9a-f]{6}$'),
  -- Its picture: /games/<art>.webp on this site. Null: a plain poster in its colour.
  art        text check (art ~ '^[a-z0-9-]{1,40}$'),
  -- The backdrop (profile_styles, kind 'backdrop') of a page that follows the spotlight.
  scene      text check (scene ~ '^[a-z0-9-]{1,40}$'),
  -- The game's own page.
  link       text check (link ~ '^https://[^\s]{1,200}$'),
  -- What its numbers are called: "The act", "The tower".
  heading    text not null default 'The record' check (char_length(heading) between 1 and 40)
);

create table public.game_stats (
  product_id text not null references public.game_spotlights (product_id) on delete cascade,
  id         text not null check (id ~ '^[a-z0-9-]{1,40}$'),
  label      text not null check (char_length(label) between 1 and 40),
  -- Where the number is in the player's record ("stage.sets"); several are added up.
  sources    text[] not null check (cardinality(sources) between 1 and 5),
  format     text not null default 'number' check (format in ('number', 'percent', 'money')),
  -- 'bad': one of the bad nights, which a player can leave off their page.
  tone       text not null default 'good' check (tone in ('good', 'bad')),
  sort       integer not null,
  active     boolean not null default true,
  primary key (product_id, id)
);

-- The rungs of a game's career, lowest (0) first, without gaps. needs: what a rung asks for, as
-- [{"label": "Sets played", "sources": ["stage.sets"], "need": 3}]. A player is on the highest rung
-- whose needs are met, and every rung's below it.
create table public.game_ranks (
  product_id text not null references public.game_spotlights (product_id) on delete cascade,
  step       integer not null check (step between 0 and 50),
  name       text not null check (char_length(name) between 1 and 40),
  needs      jsonb not null default '[]'::jsonb check (jsonb_typeof(needs) = 'array'),
  primary key (product_id, step)
);

alter table public.game_spotlights enable row level security;
alter table public.game_stats enable row level security;
alter table public.game_ranks enable row level security;
create policy "game spotlights are readable by everyone"
  on public.game_spotlights for select to anon, authenticated using (true);
create policy "game stats are readable by everyone"
  on public.game_stats for select to anon, authenticated using (true);
create policy "game ranks are readable by everyone"
  on public.game_ranks for select to anon, authenticated using (true);
revoke insert, update, delete, truncate on public.game_spotlights from anon, authenticated;
revoke insert, update, delete, truncate on public.game_stats from anon, authenticated;
revoke insert, update, delete, truncate on public.game_ranks from anon, authenticated;

-- The sum of the numbers at p_sources in a player's record; what isn't there, or isn't a number, is 0.
create function public.game_number(p_data jsonb, p_sources text[])
returns numeric
language sql
immutable
set search_path = ''
as $$
  select coalesce(sum(case when jsonb_typeof(v.value) = 'number' then (v.value #>> '{}')::numeric else 0 end), 0)
  from unnest(p_sources) as s (path)
  cross join lateral (select p_data #> string_to_array(s.path, '.') as value) v;
$$;

-- Where a record stands on its game's career: the rung, all of them by name, and how far the next
-- one is (each need counting the same). Null for a game without rungs.
create function public.game_career(p_product text, p_data jsonb)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with needs as (
    select r.step, n.ord, n.item ->> 'label' as label, greatest((n.item ->> 'need')::numeric, 1) as need,
           public.game_number(p_data, array(select jsonb_array_elements_text(n.item -> 'sources'))) as have
    from public.game_ranks r
    cross join lateral jsonb_array_elements(r.needs) with ordinality as n (item, ord)
    where r.product_id = p_product),
  next_up as (
    select min(step) as step from needs where have < need),
  standing as (
    select max(r.step) as step from public.game_ranks r
    where r.product_id = p_product and r.step < coalesce((select step from next_up), 1000))
  select case when s.step is null then null else jsonb_build_object(
    'name', (select r.name from public.game_ranks r where r.product_id = p_product and r.step = s.step),
    'step', s.step,
    'steps', (select jsonb_agg(r.name order by r.step) from public.game_ranks r where r.product_id = p_product),
    'progress', (select floor(100 * avg(least(n.have / n.need, 1)))::int from needs n where n.step = (select step from next_up)),
    'needs', coalesce((
      select jsonb_agg(jsonb_build_object('label', n.label, 'have', least(n.have, n.need), 'need', n.need) order by n.ord)
      from needs n where n.step = (select step from next_up)), '[]'::jsonb)) end
  from standing s;
$$;

-- One game as a player's page shows it. Without a record in it (or with p_numbers off): no career
-- and no stats. p_bad: the bad nights too.
create function public.game_card(p_user uuid, p_product text, p_numbers boolean, p_bad boolean)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', g.id,
    'name', g.name,
    'tagline', coalesce(s.tagline, ''),
    'colour', s.colour,
    'art', s.art,
    'scene', s.scene,
    'link', s.link,
    'heading', coalesce(s.heading, 'The record'),
    'career', case when p_numbers and c.data is not null then public.game_career(g.id, c.data) end,
    'stats', case when p_numbers and c.data is not null then coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id, 'label', t.label, 'value', public.game_number(c.data, t.sources),
        'format', t.format, 'tone', t.tone) order by t.sort, t.id)
      from public.game_stats t
      where t.product_id = g.id and t.active and (p_bad or t.tone = 'good')), '[]'::jsonb)
      else '[]'::jsonb end)
  from public.products g
  left join public.game_spotlights s on s.product_id = g.id
  left join public.game_characters c on c.product_id = g.id and c.user_id = p_user and c.version > 0
  where g.id = p_product;
$$;

revoke execute on function public.game_number(jsonb, text[]) from public, anon, authenticated;
revoke execute on function public.game_career(text, jsonb) from public, anon, authenticated;
revoke execute on function public.game_card(uuid, text, boolean, boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. The design of a page
-- ---------------------------------------------------------------------------

-- The premade choices. The website draws each id; switching one off here (active) puts pages that
-- use it back to the first of its kind.
create table public.profile_styles (
  kind   text not null check (kind in ('backdrop', 'dim', 'font', 'size', 'sign', 'light', 'frame', 'motion',
                                       'opener', 'picture', 'panel', 'text')),
  id     text not null check (id ~ '^[a-z0-9-]{1,40}$'),
  name   text not null check (char_length(name) between 1 and 40),
  sort   integer not null,
  active boolean not null default true,
  primary key (kind, id)
);

alter table public.profile_styles enable row level security;
create policy "profile styles are readable by everyone"
  on public.profile_styles for select to anon, authenticated using (true);
revoke insert, update, delete, truncate on public.profile_styles from anon, authenticated;

insert into public.profile_styles (kind, id, name, sort) values
  ('backdrop', 'auto', 'Follow the spotlight', 1),
  ('backdrop', 'curtain', 'Velvet Curtain', 2),
  ('backdrop', 'bricks', 'Brick Wall', 3),
  ('backdrop', 'stars', 'Night Sky', 4),
  ('backdrop', 'grid', 'Neon Grid', 5),
  ('backdrop', 'plain', 'Lights Out', 6),
  ('backdrop', 'strip', 'The Strip', 7),
  ('backdrop', 'marquee', 'Under the Marquee', 8),
  ('backdrop', 'fireworks', 'Opening Night', 9),
  ('backdrop', 'stage', 'Centre Stage', 10),
  ('backdrop', 'tunnel', 'The Long Walk', 11),
  ('backdrop', 'backstage', 'Stage Door', 12),
  ('backdrop', 'lobby', 'Box Office', 13),
  ('backdrop', 'casino', 'High Rollers', 14),
  ('backdrop', 'vip', 'VIP Booth', 15),
  ('backdrop', 'upstairs', 'Upstairs', 16),
  ('dim', 'medium', 'Medium', 1),
  ('dim', 'light', 'Bright', 2),
  ('dim', 'heavy', 'Dark', 3),
  ('font', 'poster', 'Poster', 1),
  ('font', 'tubes', 'Neon Tubes', 2),
  ('font', 'deco', 'Art Deco', 3),
  ('font', 'script', 'Sign Writer', 4),
  ('font', 'slab', 'Big Slab', 5),
  ('font', 'comic', 'Comic Book', 6),
  ('font', 'typewriter', 'Typewriter', 7),
  ('font', 'pixel', '8-Bit', 8),
  ('font', 'grand', 'Grand Hall', 9),
  ('font', 'spooky', 'Midnight Movie', 10),
  ('font', 'block', 'Street Sign', 11),
  ('font', 'clean', 'Clean', 12),
  ('size', 'large', 'Large', 1),
  ('size', 'small', 'Small', 2),
  ('size', 'medium', 'Medium', 3),
  ('size', 'huge', 'Huge', 4),
  ('sign', 'neon', 'Neon', 1),
  ('sign', 'bulbs', 'Bulb Letters', 2),
  ('sign', 'gold', 'Gold Leaf', 3),
  ('sign', 'board', 'Letter Board', 4),
  ('sign', 'outline', 'Outline', 5),
  ('sign', 'painted', 'Painted', 6),
  ('light', 'auto', 'Follow the spotlight', 1),
  ('light', 'red', 'Red', 2),
  ('light', 'amber', 'Amber', 3),
  ('light', 'pink', 'Pink', 4),
  ('light', 'violet', 'Violet', 5),
  ('light', 'blue', 'Blue', 6),
  ('light', 'cyan', 'Ice', 7),
  ('light', 'green', 'Green', 8),
  ('light', 'white', 'White', 9),
  ('frame', 'bulbs', 'Bulbs', 1),
  ('frame', 'tube', 'Neon Tube', 2),
  ('frame', 'ticket', 'Ticket', 3),
  ('frame', 'none', 'No frame', 4),
  ('motion', 'chase', 'Chasing', 1),
  ('motion', 'flicker', 'Faulty', 2),
  ('motion', 'breathe', 'Breathing', 3),
  ('motion', 'still', 'Still', 4),
  ('opener', 'tonight', 'Tonight', 1),
  ('opener', 'now-playing', 'Now Playing', 2),
  ('opener', 'one-night', 'One Night Only', 3),
  ('opener', 'demand', 'Back by Popular Demand', 4),
  ('opener', 'sold-out', 'Sold Out', 5),
  ('opener', 'held-over', 'Held Over', 6),
  ('opener', 'and-introducing', 'And Introducing', 7),
  ('opener', 'the-one-and-only', 'The One and Only', 8),
  ('opener', 'none', 'Nothing', 9),
  ('picture', 'round', 'Round', 1),
  ('picture', 'square', 'Framed', 2),
  ('picture', 'star', 'Star', 3),
  ('picture', 'none', 'No picture', 4),
  ('panel', 'glass', 'Glass', 1),
  ('panel', 'solid', 'Solid', 2),
  ('panel', 'lit', 'Lit Edges', 3),
  ('panel', 'bare', 'Bare', 4),
  ('text', 'clean', 'Clean', 1),
  ('text', 'typewriter', 'Typewriter', 2),
  ('text', 'book', 'Book', 3);

alter table public.profiles
  add column design      jsonb not null default '{}'::jsonb
    check (jsonb_typeof(design) = 'object' and octet_length(design::text) <= 2000),
  add column pinned_post bigint references public.profile_posts (id) on delete set null;

-- Is p_key on? Everything is, until the player switches it off.
create function public.profile_design_on(p_design jsonb, p_key text)
returns boolean
language sql
immutable
set search_path = ''
as $$ select coalesce(p_design ->> p_key, 'true') <> 'false' $$;

-- A design without the choices that have been switched off since it was made.
create function public.profile_design_now(p_design jsonb)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
  from jsonb_each(p_design) e
  where not exists (
    select 1 from public.profile_styles s
    where s.kind = e.key and s.id = e.value #>> '{}' and not s.active);
$$;

revoke execute on function public.profile_design_on(jsonb, text) from public, anon, authenticated;
revoke execute on function public.profile_design_now(jsonb) from public, anon, authenticated;

-- Sets the design of the caller's page and returns it as kept. Only known choices are taken:
--   one of profile_styles for each kind,
--   spotlight: a game's id, 'auto' (the game they're in or played last) or 'none',
--   order: the page's parts, each once ('spotlight', 'posts', 'games', 'pins', 'boards'),
--   caps, tilt, centred: how the name is set,
--   numbers, bad_nights, games, pins, boards: false leaves it off the page.
-- Anything not given is back to its default. All premade, so a profile ban doesn't stop it.
create function public.profile_set_design(p_design jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user  uuid := auth.uid();
  v_clean jsonb := '{}'::jsonb;
  v_key   text;
  v_value jsonb;
begin
  if v_user is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;
  if coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'sign_in_needed' using errcode = '28000';
  end if;
  if p_design is null or jsonb_typeof(p_design) <> 'object' or octet_length(p_design::text) > 4000 then
    raise exception 'bad_design' using errcode = '22023';
  end if;

  for v_key, v_value in select e.key, e.value from jsonb_each(p_design) e loop
    if v_key in ('caps', 'tilt', 'centred', 'numbers', 'bad_nights', 'games', 'pins', 'boards') then
      if jsonb_typeof(v_value) <> 'boolean' then
        raise exception 'bad_design' using errcode = '22023';
      end if;
    elsif v_key = 'order' then
      if jsonb_typeof(v_value) <> 'array'
         or (select coalesce(array_agg(x order by x), '{}') from jsonb_array_elements_text(v_value) x)
            <> array['boards', 'games', 'pins', 'posts', 'spotlight'] then
        raise exception 'bad_design' using errcode = '22023';
      end if;
    elsif v_key = 'spotlight' then
      if jsonb_typeof(v_value) <> 'string' or not (
           v_value #>> '{}' in ('auto', 'none')
           or exists (select 1 from public.products g where g.id = v_value #>> '{}' and not g.is_website)) then
        raise exception 'bad_design' using errcode = '22023';
      end if;
    elsif jsonb_typeof(v_value) <> 'string' or not exists (
            select 1 from public.profile_styles s where s.kind = v_key and s.id = v_value #>> '{}' and s.active) then
      raise exception 'bad_design' using errcode = '22023';
    end if;
    v_clean := v_clean || jsonb_build_object(v_key, v_value);
  end loop;

  update public.profiles set design = v_clean where id = v_user;
  return v_clean;
end;
$$;

revoke execute on function public.profile_set_design(jsonb) from public, anon;
grant execute on function public.profile_set_design(jsonb) to authenticated;

-- Pins one of the caller's posts to the top of their page, in place of any other; null unpins.
create function public.profile_pin_post(p_post bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;
  if p_post is not null
     and not exists (select 1 from public.profile_posts t where t.id = p_post and t.user_id = auth.uid()) then
    raise exception 'no_post' using errcode = 'P0001';
  end if;
  update public.profiles set pinned_post = p_post where id = auth.uid();
end;
$$;

revoke execute on function public.profile_pin_post(bigint) from public, anon;
grant execute on function public.profile_pin_post(bigint) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. What a page is made of
-- ---------------------------------------------------------------------------

-- One post with its comments, oldest first, as the caller sees them: without those by a player the
-- post's owner or the caller has blocked.
create function public.profile_post_view(p_post public.profile_posts)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_post.id,
    'body', p_post.body,
    'created_at', p_post.created_at,
    'comments', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'user_id', c.user_id, 'username', a.username::text, 'display_name', a.display_name,
        'avatar_url', a.avatar_url, 'body', c.body, 'created_at', c.created_at,
        'has_page', public.profile_visible(c.user_id, auth.uid())) order by c.id)
      from public.profile_comments c
      join public.profiles a on a.id = c.user_id
      where c.post_id = p_post.id
        and not exists (
          select 1 from public.blocks b
          where (b.blocker = p_post.user_id and b.blocked = c.user_id)
             or (b.blocker = auth.uid() and b.blocked = c.user_id))), '[]'::jsonb));
$$;

revoke execute on function public.profile_post_view(public.profile_posts) from public, anon, authenticated;

-- As before (newest first, 10 at a time, null when the caller may not see the page).
create or replace function public.profile_posts(p_username text, p_before bigint default null)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select jsonb_agg(public.profile_post_view(x.post) order by x.id desc)
    from (
      select t.id, t as post
      from public.profile_posts t
      where t.user_id = p.id and (p_before is null or t.id < p_before)
      order by t.id desc
      limit 10) x), '[]'::jsonb)
  from public.profiles p
  where p.username operator(extensions.=) p_username::extensions.citext
    and public.profile_visible(p.id, auth.uid());
$$;

-- The page's contents, or null when the caller may not see it (a private page, a friends-only page
-- of someone who isn't their friend, a block either way, a guest, or no such player: all the same).
--   games: what they've played, each with its colours, art and, from its official servers, the
--          career and numbers. spotlight: which of them leads the page, or null.
--   design: the choices made in profile_set_design(); what's missing is at its default.
--   pinned: the post kept at the top, or null.
--   badges: unlocked items the owner hasn't hidden.
--   viewer: null when signed out; else how the caller stands with the owner ('self', 'friends',
--           'outgoing' request, 'incoming' request or 'none') and what they may do here.
-- Anything the owner left off the page is left out, except for the owner. Nobody else is told that
-- something was left off either: those choices aren't in the design they get.
create or replace function public.public_profile(p_username text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with page as (
    select p.*,
      coalesce(p.last_seen_at > now() - interval '2 minutes', false) as is_online,
      p.id is not distinct from auth.uid() as mine,
      (select array_agg(g.id)
       from public.products g
       where not g.is_website
         and (exists (select 1 from public.product_plays pp where pp.product_id = g.id and pp.user_id = p.id)
           or exists (select 1 from public.game_characters gc where gc.product_id = g.id and gc.user_id = p.id)
           or exists (select 1 from public.saves sv where sv.product_id = g.id and sv.user_id = p.id)
           or exists (select 1 from public.leaderboard_scores ls
                      join public.leaderboards lb on lb.id = ls.leaderboard_id
                      where lb.product_id = g.id and ls.user_id = p.id))) as played
    from public.profiles p
    where p.username operator(extensions.=) p_username::extensions.citext
      and public.profile_visible(p.id, auth.uid())),
  latest as (
    select p.id, coalesce(
      case when p.is_online and p.current_product = any (p.played) then p.current_product end,
      (select gc.product_id from public.game_characters gc
       where gc.user_id = p.id and gc.product_id = any (p.played) and gc.version > 0
       order by gc.updated_at desc limit 1),
      (select pp.product_id from public.product_plays pp
       where pp.user_id = p.id and pp.product_id = any (p.played)
       order by pp.first_played_at desc limit 1),
      p.played[1]) as game
    from page p),
  lead as (
    select p.id, t.game as latest, case coalesce(p.design ->> 'spotlight', 'auto')
      when 'none' then null
      when 'auto' then t.game
      else case when p.design ->> 'spotlight' = any (p.played) then p.design ->> 'spotlight' end end as game
    from page p
    join latest t on t.id = p.id)
  select jsonb_build_object(
    'id', p.id,
    'username', p.username::text,
    'display_name', p.display_name,
    'avatar_url', p.avatar_url,
    'bio', p.bio,
    'visibility', p.visibility,
    'design', case when p.mine then public.profile_design_now(p.design)
                   else public.profile_design_now(p.design)
                        - array['numbers', 'bad_nights', 'games', 'pins', 'boards', 'spotlight'] end,
    'member_since', p.created_at,
    'online', p.is_online,
    'current_product', (
      select jsonb_build_object('id', c.id, 'name', c.name)
      from public.products c
      where c.id = p.current_product and p.is_online),
    'spotlight', l.game,
    -- for the owner's designer: who 'auto' would give it to
    'auto_spotlight', case when p.mine then l.latest end,
    'games', coalesce((
      select jsonb_agg(public.game_card(p.id, g.id,
               p.mine or public.profile_design_on(p.design, 'numbers'),
               p.mine or public.profile_design_on(p.design, 'bad_nights')) order by g.name)
      from public.products g
      where g.id = any (p.played)
        -- The game in the spotlight stays there when the rest of the list is off the page.
        and (p.mine or public.profile_design_on(p.design, 'games') or g.id = l.game)), '[]'::jsonb),
    'ranks', case when p.mine or public.profile_design_on(p.design, 'boards') then coalesce((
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
      where s.user_id = p.id), '[]'::jsonb) else '[]'::jsonb end,
    'badges', case when p.mine or public.profile_design_on(p.design, 'pins') then coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', k.id, 'name', k.name, 'game', g.name, 'colour', gs.colour, 'unlocked_at', e.granted_at)
        order by e.granted_at desc, k.id)
      from public.entitlements e
      join public.skus k on k.id = e.sku_id
      left join public.products g on g.id = k.product_id
      left join public.game_spotlights gs on gs.product_id = k.product_id
      where e.user_id = p.id and e.source = 'unlock' and not (k.id = any (p.hidden_badges))), '[]'::jsonb)
      else '[]'::jsonb end,
    'pinned', (select public.profile_post_view(t) from public.profile_posts t
               where t.id = p.pinned_post and t.user_id = p.id),
    'viewer', case when auth.uid() is not null then (
      select jsonb_build_object(
        'relation', r.relation,
        'can_post', r.relation = 'self' and r.writer,
        'can_comment', r.relation in ('self', 'friends') and r.writer,
        'can_report', r.relation <> 'self')
      from (
        select
          case when p.mine then 'self'
               else coalesce((
                 select case when f.status = 'accepted' then 'friends'
                             when f.requested_by = auth.uid() then 'outgoing' else 'incoming' end
                 from public.friendships f
                 where f.user_low = least(p.id, auth.uid()) and f.user_high = greatest(p.id, auth.uid())), 'none')
          end as relation,
          not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)
            and not public.profile_banned(auth.uid()) as writer) r) end)
  from page p
  join lead l on l.id = p.id;
$$;

-- The caller's own page settings, now with the design.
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
    'design', public.profile_design_now(p.design),
    'badges', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', k.id, 'name', k.name, 'game', g.name, 'colour', gs.colour, 'unlocked_at', e.granted_at,
        'hidden', k.id = any (p.hidden_badges)) order by e.granted_at desc, k.id)
      from public.entitlements e
      join public.skus k on k.id = e.sku_id
      left join public.products g on g.id = k.product_id
      left join public.game_spotlights gs on gs.product_id = k.product_id
      where e.user_id = p.id and e.source = 'unlock'), '[]'::jsonb),
    'banned_until', (
      select c.banned_until from public.game_characters c
      where c.product_id = public.profile_ban_product() and c.user_id = p.id
        and c.banned and c.banned_until > now()))
  from public.profiles p
  where p.id = auth.uid();
$$;

-- ---------------------------------------------------------------------------
-- 4. The games so far
-- ---------------------------------------------------------------------------
-- Kill Comedy and Scary Night were added to products by hand, so each row only goes in where its
-- product exists. Kill Comedy's rungs are the game's own (CareerRules.cs, NeedsFor): change them together.
insert into public.game_spotlights (product_id, tagline, colour, art, scene, link, heading)
select v.product_id, v.tagline, v.colour, v.art, v.scene, v.link, v.heading
from (values
  ('kill-comedy', 'Stand-up on a 1970s downtown strip', '#ff4638', 'kill-comedy', 'marquee', 'https://monteworks.com/KillComedy', 'The act'),
  ('scary-night', 'Don''t turn the lights off', '#8fb4ff', null, 'stars', null, 'The night'),
  ('tomato-toss', 'Hank has the mic. You have the tomatoes', '#ff6b3d', 'tomato-toss', 'curtain', 'https://arcade.monteworks.com/', 'The throw')
) as v (product_id, tagline, colour, art, scene, link, heading)
where exists (select 1 from public.products p where p.id = v.product_id)
on conflict (product_id) do nothing;

insert into public.game_stats (product_id, id, label, sources, format, tone, sort)
select 'kill-comedy', v.id, v.label, v.sources, v.format, v.tone, v.sort
from (values
  ('sets', 'Sets played', array['stage.sets'], 'number', 'good', 1),
  ('kills', 'Sets that killed', array['stage.kills'], 'number', 'good', 2),
  ('best-heat', 'Hottest room', array['stage.bestHeat'], 'percent', 'good', 3),
  ('ovations', 'Standing ovations', array['career.ovations'], 'number', 'good', 4),
  ('heckles-won', 'Hecklers shut down', array['stage.hecklesWon'], 'number', 'good', 5),
  ('tips', 'Tips earned', array['stage.tipsEarned'], 'money', 'good', 6),
  ('bombs', 'Sets that bombed', array['stage.bombs'], 'number', 'bad', 7),
  ('tomatoes', 'Tomatoes to the face', array['stage.tomatoes'], 'number', 'bad', 8),
  ('heckles-lost', 'Beaten by hecklers', array['stage.hecklesLost'], 'number', 'bad', 9),
  ('toe-tags', 'Toe tags', array['stage.toeTags'], 'number', 'bad', 10)
) as v (id, label, sources, format, tone, sort)
where exists (select 1 from public.game_spotlights s where s.product_id = 'kill-comedy')
on conflict (product_id, id) do nothing;

insert into public.game_ranks (product_id, step, name, needs)
select 'kill-comedy', v.step, v.name, v.needs::jsonb
from (values
  (0, 'Open Micer', '[]'),
  (1, 'Opener', '[{"label": "Sets played", "sources": ["stage.sets"], "need": 3}]'),
  (2, 'Middle', '[{"label": "Sets played", "sources": ["stage.sets"], "need": 8},
                  {"label": "Sets that killed", "sources": ["stage.kills"], "need": 2}]'),
  (3, 'Feature', '[{"label": "Sets played", "sources": ["stage.sets"], "need": 18},
                   {"label": "Sets that killed", "sources": ["stage.kills"], "need": 6},
                   {"label": "A hot set in front of 20", "sources": ["career.hotRooms"], "need": 1}]'),
  (4, 'Headliner', '[{"label": "Sets played", "sources": ["stage.sets"], "need": 35},
                     {"label": "Sets that killed", "sources": ["stage.kills"], "need": 15},
                     {"label": "A hot set in front of 20", "sources": ["career.hotRooms"], "need": 1},
                     {"label": "A Golden Ticket or a standing ovation",
                      "sources": ["career.tickets", "career.ovations", "stage.goldenTickets"], "need": 1}]')
) as v (step, name, needs)
where exists (select 1 from public.game_spotlights s where s.product_id = 'kill-comedy')
on conflict (product_id, step) do nothing;
