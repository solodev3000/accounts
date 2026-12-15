-- Inviting a friend: "come to my server".
--
-- Joining goes one way: a friends list shows which server an online friend is on (20261214000400) and the
-- game offers Join. This is the other way round. A player on a server asks an accepted friend to come,
-- and the friend's game shows it with a Join button.
--
-- An invite names nothing itself. friend_invite() reads the server from the caller's own presence (what
-- their game's heartbeat last reported), so a player can only invite to the server they are on, and only
-- while online. It is kept two minutes. The friend's game collects it with friend_invites_take(), which
-- hands each invite over once.
--
-- A newer invite to the same friend replaces the older one, and a player may send one every 20 seconds to
-- the same friend, so the table holds at most one row per pair and direction. Nobody reads the table
-- directly: row level security is on with no policy, and both functions are security definer.

create table public.game_invites (
  from_user  uuid not null references auth.users (id) on delete cascade,
  to_user    uuid not null references auth.users (id) on delete cascade,
  product    text not null references public.products (id) on delete cascade,
  server     text not null check (char_length(server) between 1 and 64),
  created_at timestamptz not null default now(),
  taken_at   timestamptz,
  primary key (from_user, to_user),
  check (from_user <> to_user)
);

create index game_invites_to on public.game_invites (to_user);

alter table public.game_invites enable row level security;
revoke all on public.game_invites from anon, authenticated;

-- Ask an accepted friend to come to the server the caller is on now. Returns 'sent'.
-- Throws bad_target (not an accepted friend), not_allowed (one blocked the other), not_on_a_server (the
-- caller's game has reported no server in the last two minutes) or too_many_requests (asked this friend
-- less than 20 seconds ago).
create function public.friend_invite(p_target uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user    uuid := auth.uid();
  v_product text;
  v_server  text;
begin
  if v_user is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;
  if p_target is null or p_target = v_user or not exists (
      select 1 from public.friendships f
      where f.user_low = least(v_user, p_target) and f.user_high = greatest(v_user, p_target)
        and f.status = 'accepted') then
    raise exception 'bad_target' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.blocks
             where (blocker = v_user and blocked = p_target)
                or (blocker = p_target and blocked = v_user)) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;

  select p.current_product, p.current_server into v_product, v_server
  from public.profiles p
  where p.id = v_user and p.last_seen_at > now() - interval '2 minutes';
  if v_product is null or v_server is null then
    raise exception 'not_on_a_server' using errcode = 'P0001';
  end if;

  if exists (select 1 from public.game_invites i
             where i.from_user = v_user and i.to_user = p_target
               and i.created_at > now() - interval '20 seconds') then
    raise exception 'too_many_requests' using errcode = 'P0001';
  end if;

  insert into public.game_invites (from_user, to_user, product, server)
  values (v_user, p_target, v_product, v_server)
  on conflict (from_user, to_user) do update
    set product = excluded.product, server = excluded.server, created_at = now(), taken_at = null;

  return 'sent';
end;
$$;

revoke execute on function public.friend_invite(uuid) from public, anon;
grant execute on function public.friend_invite(uuid) to authenticated;

-- The invites waiting for the caller in p_product: each is handed over once. Only invites from the last
-- two minutes, from players who are still accepted friends and not blocked either way. Old rows addressed
-- to the caller are cleared on the way.
create function public.friend_invites_take(p_product text)
returns table (from_user uuid, username text, display_name text, server text, created_at timestamptz)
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

  delete from public.game_invites i
  where i.to_user = v_user and i.created_at <= now() - interval '2 minutes';

  return query
  with taken as (
    update public.game_invites i
    set taken_at = now()
    where i.to_user = v_user
      and i.product = p_product
      and i.taken_at is null
      and i.created_at > now() - interval '2 minutes'
      and exists (
        select 1 from public.friendships f
        where f.user_low = least(v_user, i.from_user) and f.user_high = greatest(v_user, i.from_user)
          and f.status = 'accepted')
      and not exists (
        select 1 from public.blocks b
        where (b.blocker = v_user and b.blocked = i.from_user)
           or (b.blocker = i.from_user and b.blocked = v_user))
    returning i.from_user, i.server, i.created_at
  )
  select t.from_user, p.username::text, p.display_name, t.server, t.created_at
  from taken t
  join public.profiles p on p.id = t.from_user
  order by t.created_at;
end;
$$;

revoke execute on function public.friend_invites_take(text) from public, anon;
grant execute on function public.friend_invites_take(text) to authenticated;
