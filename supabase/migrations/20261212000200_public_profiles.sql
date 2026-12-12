-- Public profile pages: accounts.monteworks.com/u/<username>.
--
-- A profile is private until its owner switches it on (profiles.is_public). A public one shows,
-- to anyone with the link, signed in or not: the player's names, when they joined, the games they
-- have played, their place on each leaderboard, and whether they are online and in which game.
-- Nothing else leaves the account: no email, no wallet, no friends, no last-seen time.
-- Guests never get a page, and neither does a player with no username (the page's address).

alter table public.profiles add column is_public boolean not null default false;

-- Signed-in players may read the switch, and change their own (the row policy limits it to that).
grant select (is_public), update (is_public) on public.profiles to authenticated;

-- The page's contents, or null when there is no such public profile. A private profile and a
-- username nobody has look the same from outside.
--   games: products that aren't websites where the player has a character, a save or a score.
--   ranks: one entry per leaderboard the player has a score on, with their place on it.
create function public.public_profile(p_username text)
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
        and (exists (select 1 from public.game_characters gc where gc.product_id = g.id and gc.user_id = p.id)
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
      where s.user_id = p.id), '[]'::jsonb))
  from public.profiles p
  join auth.users u on u.id = p.id
  where p.username operator(extensions.=) p_username::extensions.citext
    and p.is_public
    and not coalesce(u.is_anonymous, false);
$$;

revoke execute on function public.public_profile(text) from public;
grant execute on function public.public_profile(text) to anon, authenticated;
