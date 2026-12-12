-- Cross-game unlocks: playing one game, or owning an item, can unlock an item in another.
--
-- 1. product_plays records the first time each account is seen in each game. Games already call
--    heartbeat('<product>') once a minute; the first one for a product writes the row. Websites
--    don't count as games played.
-- 2. unlock_rules says what unlocks what: "played product X", "owns item A", or both together,
--    unlocks item (SKU) Y. There are no rules yet; add one with an insert once a game has an item
--    to give.
-- 3. An unlock is an ordinary entitlement (source 'unlock'), so it shows under Owned and games
--    read it like anything else the player owns. Unlocks are handed out the first time a player
--    is seen in a game, and whenever claim_unlocks() is called (the account page calls it; a game
--    can call it after a purchase).

-- ---------------------------------------------------------------------------
-- 1. Games played
-- ---------------------------------------------------------------------------
create table public.product_plays (
  user_id         uuid not null references auth.users (id) on delete cascade,
  product_id      text not null references public.products (id) on delete cascade,
  first_played_at timestamptz not null default now(),
  primary key (user_id, product_id)
);

alter table public.product_plays enable row level security;
create policy "users read their own plays"
  on public.product_plays for select to authenticated using ((select auth.uid()) = user_id);
revoke insert, update, delete on public.product_plays from anon, authenticated;

-- What is already known: a character, a save or a score means the game was played.
insert into public.product_plays (user_id, product_id, first_played_at)
select t.user_id, t.product_id, min(t.at)
from (
  select gc.user_id, gc.product_id, gc.created_at as at from public.game_characters gc
  union all
  select sv.user_id, sv.product_id, sv.updated_at from public.saves sv
  union all
  select ls.user_id, lb.product_id, ls.updated_at
  from public.leaderboard_scores ls join public.leaderboards lb on lb.id = ls.leaderboard_id
) t
join public.products g on g.id = t.product_id and not g.is_website
group by t.user_id, t.product_id
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- 2. Rules
-- ---------------------------------------------------------------------------
create table public.unlock_rules (
  id               bigint generated always as identity primary key,
  -- The item the rule gives. Not a currency pack: unlocks never hand out currency.
  sku_id           text not null references public.skus (id) on delete cascade,
  -- What the player needs. Both set means both are needed.
  requires_product text references public.products (id) on delete cascade,
  requires_sku     text references public.skus (id) on delete cascade,
  active           boolean not null default true,
  check (requires_product is not null or requires_sku is not null),
  check (requires_sku is distinct from sku_id)
);

alter table public.unlock_rules enable row level security;
create policy "unlock rules are readable by everyone"
  on public.unlock_rules for select to anon, authenticated using (true);
revoke insert, update, delete on public.unlock_rules from anon, authenticated;

alter table public.entitlements
  drop constraint entitlements_source_check,
  add constraint entitlements_source_check check (source in ('purchase', 'grant', 'store', 'unlock'));

-- ---------------------------------------------------------------------------
-- 3. Handing unlocks out
-- ---------------------------------------------------------------------------

-- Gives p_user every item whose rule they now meet and returns the new items' ids. Goes round
-- again while something new was given, so an unlocked item can unlock the next (five rounds at
-- most). Not callable by clients: see claim_unlocks().
create function public.unlocks_grant(p_user uuid)
returns text[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_new   text[];
  v_all   text[] := '{}';
  v_round integer := 0;
begin
  loop
    v_round := v_round + 1;
    with given as (
      insert into public.entitlements (user_id, sku_id, source)
      select distinct p_user, r.sku_id, 'unlock'
      from public.unlock_rules r
      join public.skus s on s.id = r.sku_id
      where r.active and s.active and s.kind <> 'currency_pack' and not s.repeatable
        and (r.requires_product is null or exists (
              select 1 from public.product_plays pp
              where pp.user_id = p_user and pp.product_id = r.requires_product))
        and (r.requires_sku is null or exists (
              select 1 from public.entitlements e
              where e.user_id = p_user and e.sku_id = r.requires_sku))
      on conflict do nothing
      returning sku_id)
    select coalesce(array_agg(sku_id), '{}') into v_new from given;

    v_all := v_all || v_new;
    exit when cardinality(v_new) = 0 or v_round >= 5;
  end loop;
  return v_all;
end;
$$;

revoke execute on function public.unlocks_grant(uuid) from public, anon, authenticated;

-- Gives the caller anything they have earned and returns the ids of what was new (usually none).
create function public.claim_unlocks()
returns text[]
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;
  return public.unlocks_grant(auth.uid());
end;
$$;

revoke execute on function public.claim_unlocks() from public, anon;
grant execute on function public.claim_unlocks() to authenticated;

-- heartbeat() as before (a website never takes over from a game that is still reporting), and
-- now the first report from a game writes the play down and hands out what it unlocks.
create or replace function public.heartbeat(p_product text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    return;
  end if;

  insert into public.product_plays (user_id, product_id)
  select v_user, g.id from public.products g where g.id = p_product and not g.is_website
  on conflict do nothing;
  if found then
    perform public.unlocks_grant(v_user);
  end if;

  update public.profiles p
  set last_seen_at = now(),
      current_product = (select id from public.products where id = p_product)
  where p.id = v_user
    and not (
      coalesce((select w.is_website from public.products w where w.id = p_product), false)
      and p.current_product is not null
      and p.current_product is distinct from p_product
      and not coalesce((select g.is_website from public.products g where g.id = p.current_product), false)
      and p.last_seen_at > now() - interval '90 seconds'
    );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. A public profile's games now include every game the player has been seen in
-- ---------------------------------------------------------------------------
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
      where s.user_id = p.id), '[]'::jsonb))
  from public.profiles p
  join auth.users u on u.id = p.id
  where p.username operator(extensions.=) p_username::extensions.citext
    and p.is_public
    and not coalesce(u.is_anonymous, false);
$$;
