-- Phase 7: friends, blocks, presence, leaderboards.

create table public.friendships (
  user_low     uuid not null references auth.users (id) on delete cascade,
  user_high    uuid not null references auth.users (id) on delete cascade,
  status       text not null check (status in ('pending', 'accepted')),
  requested_by uuid not null,
  created_at   timestamptz not null default now(),
  responded_at timestamptz,
  primary key (user_low, user_high),
  check (user_low < user_high),
  check (requested_by in (user_low, user_high))
);

create index friendships_high on public.friendships (user_high);

alter table public.friendships enable row level security;
create policy "users read friendships they are part of"
  on public.friendships for select to authenticated
  using ((select auth.uid()) in (user_low, user_high));
revoke insert, update, delete on public.friendships from anon, authenticated;

create table public.blocks (
  blocker    uuid not null references auth.users (id) on delete cascade,
  blocked    uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker, blocked),
  check (blocker <> blocked)
);

alter table public.blocks enable row level security;
create policy "users read their own blocks"
  on public.blocks for select to authenticated using ((select auth.uid()) = blocker);
revoke insert, update, delete on public.blocks from anon, authenticated;

-- Send a request. If the other player already asked, this accepts theirs.
create function public.friend_request(p_target uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_low  uuid := least(v_user, p_target);
  v_high uuid := greatest(v_user, p_target);
  v_row  public.friendships;
begin
  if v_user is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;
  if p_target = v_user or not exists (select 1 from public.profiles where id = p_target) then
    raise exception 'bad_target' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.blocks
             where (blocker = v_user and blocked = p_target)
                or (blocker = p_target and blocked = v_user)) then
    raise exception 'not_allowed' using errcode = 'P0001';
  end if;

  select * into v_row from public.friendships where user_low = v_low and user_high = v_high for update;

  if found then
    if v_row.status = 'pending' and v_row.requested_by = p_target then
      update public.friendships set status = 'accepted', responded_at = now()
      where user_low = v_low and user_high = v_high;
      return 'accepted';
    end if;
    return v_row.status;
  end if;

  if (select count(*) from public.friendships
      where requested_by = v_user and status = 'pending') >= 100 then
    raise exception 'too_many_requests' using errcode = 'P0001';
  end if;

  insert into public.friendships (user_low, user_high, status, requested_by)
  values (v_low, v_high, 'pending', v_user)
  on conflict do nothing;

  return 'pending';
end;
$$;

create function public.friend_respond(p_other uuid, p_accept boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_low  uuid := least(v_user, p_other);
  v_high uuid := greatest(v_user, p_other);
begin
  if v_user is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;

  if p_accept then
    update public.friendships set status = 'accepted', responded_at = now()
    where user_low = v_low and user_high = v_high and status = 'pending' and requested_by = p_other;
  else
    delete from public.friendships
    where user_low = v_low and user_high = v_high and status = 'pending' and requested_by = p_other;
  end if;

  if not found then
    raise exception 'no_pending_request' using errcode = 'P0001';
  end if;
end;
$$;

-- Removes a friend, or cancels a request in either direction.
create function public.friend_remove(p_other uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.friendships
  where user_low = least(auth.uid(), p_other) and user_high = greatest(auth.uid(), p_other);
$$;

create function public.block_user(p_other uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;
  insert into public.blocks (blocker, blocked) values (auth.uid(), p_other) on conflict do nothing;
  delete from public.friendships
  where user_low = least(auth.uid(), p_other) and user_high = greatest(auth.uid(), p_other);
end;
$$;

create function public.unblock_user(p_other uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.blocks where blocker = auth.uid() and blocked = p_other;
$$;

-- Friends and pending requests with presence. A player counts as online for two
-- minutes after their last heartbeat().
create function public.friends_list()
returns table (
  user_id uuid, username text, display_name text, avatar_url text,
  status text, online boolean, current_product text)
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
         then p.current_product end
  from public.friendships f
  join public.profiles p
    on p.id = case when f.user_low = auth.uid() then f.user_high else f.user_low end
  where auth.uid() in (f.user_low, f.user_high);
$$;

-- ---------------------------------------------------------------------------
-- Leaderboards. Scores come from the game client, so the bounds below are a
-- sanity check, not cheat protection.
-- ---------------------------------------------------------------------------
create table public.leaderboards (
  id         text primary key check (id ~ '^[a-z0-9][a-z0-9_:.-]{1,79}$'),
  product_id text not null references public.products (id) on delete cascade,
  name       text not null,
  sort       text not null default 'desc' check (sort in ('desc', 'asc')),
  min_score  bigint,
  max_score  bigint
);

alter table public.leaderboards enable row level security;
create policy "leaderboards are readable by everyone"
  on public.leaderboards for select to anon, authenticated using (true);

create table public.leaderboard_scores (
  leaderboard_id text not null references public.leaderboards (id) on delete cascade,
  user_id        uuid not null references auth.users (id) on delete cascade,
  score          bigint not null,
  updated_at     timestamptz not null default now(),
  primary key (leaderboard_id, user_id)
);

create index leaderboard_scores_rank on public.leaderboard_scores (leaderboard_id, score);

alter table public.leaderboard_scores enable row level security;
create policy "scores are readable by signed-in users"
  on public.leaderboard_scores for select to authenticated using (true);
revoke insert, update, delete on public.leaderboard_scores from anon, authenticated;

-- Keeps the player's best score and returns it.
create function public.submit_score(p_leaderboard text, p_score bigint)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user  uuid := auth.uid();
  v_board public.leaderboards;
  v_best  bigint;
begin
  if v_user is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;

  select * into v_board from public.leaderboards where id = p_leaderboard;
  if not found then
    raise exception 'unknown_leaderboard' using errcode = 'P0001';
  end if;
  if p_score is null
     or (v_board.min_score is not null and p_score < v_board.min_score)
     or (v_board.max_score is not null and p_score > v_board.max_score) then
    raise exception 'score_out_of_range' using errcode = 'P0001';
  end if;

  insert into public.leaderboard_scores as s (leaderboard_id, user_id, score)
  values (p_leaderboard, v_user, p_score)
  on conflict (leaderboard_id, user_id) do update
    set score = excluded.score, updated_at = now()
    where (v_board.sort = 'desc' and excluded.score > s.score)
       or (v_board.sort = 'asc' and excluded.score < s.score);

  select score into v_best from public.leaderboard_scores
  where leaderboard_id = p_leaderboard and user_id = v_user;
  return v_best;
end;
$$;

create function public.leaderboard_top(
  p_leaderboard text, p_limit integer default 50, p_friends_only boolean default false)
returns table (
  rank bigint, user_id uuid, username text, display_name text, avatar_url text, score bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select
    rank() over (order by case when b.sort = 'desc' then -s.score else s.score end),
    s.user_id, p.username::text, p.display_name, p.avatar_url, s.score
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

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.friend_request(uuid)', 'public.friend_respond(uuid, boolean)',
    'public.friend_remove(uuid)', 'public.block_user(uuid)', 'public.unblock_user(uuid)',
    'public.friends_list()', 'public.submit_score(text, bigint)',
    'public.leaderboard_top(text, integer, boolean)']
  loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end;
$$;
