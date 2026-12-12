-- Security hardening.
--
-- 1. Hand-off sessions are marked, and a marked session cannot do account-level things.
-- 2. Guest accounts get smaller cloud saves, and unused ones are deleted after 90 days.
-- 3. A reward must have a cooldown or a daily limit.
-- 4. The owner can switch a game server's key off.

-- ---------------------------------------------------------------------------
-- 1. Hand-off sessions
-- ---------------------------------------------------------------------------

-- The browser hand-off gives a product a brand-new session for anyone who is signed in to the
-- login site. Being new, it used to count as "signed in just now": a stolen old session could be
-- swapped for a fresh one and then delete the account or set a new password. Sessions made by
-- the hand-off are now written down here and treated as what they are: a pass handed to a
-- product, not a sign-in by the player.
create table public.handoff_sessions (
  session_id uuid primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  product_id text not null references public.products (id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.handoff_sessions enable row level security;
revoke all on public.handoff_sessions from anon, authenticated;

-- True when the caller's session came from a hand-off.
create function public.is_handoff_session()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.handoff_sessions h
    where h.session_id = nullif(auth.jwt() ->> 'session_id', '')::uuid);
$$;

revoke execute on function public.is_handoff_session() from public, anon;
grant execute on function public.is_handoff_session() to authenticated;

-- Called by the handoff-exchange server function. Marks the code used and returns
-- { "user_id": uuid, "product_id": text }, or null when the verifier or address is wrong.
create function public.handoff_redeem(p_code text, p_code_verifier text, p_redirect_uri text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row       public.auth_handoffs;
  v_challenge text;
begin
  select * into v_row
  from public.auth_handoffs
  where code_hash = encode(extensions.digest(p_code, 'sha256'), 'hex')
  for update;

  if not found or v_row.used_at is not null or v_row.expires_at < now() then
    raise exception 'invalid_code' using errcode = '28000';
  end if;

  -- Burn the code on any attempt, right or wrong.
  update public.auth_handoffs set used_at = now() where code_hash = v_row.code_hash;

  v_challenge := translate(
    rtrim(encode(extensions.digest(p_code_verifier, 'sha256'), 'base64'), '='),
    '+/', '-_');

  if v_challenge <> v_row.code_challenge or v_row.redirect_uri <> p_redirect_uri then
    return null;
  end if;

  return jsonb_build_object('user_id', v_row.user_id, 'product_id', v_row.product_id);
end;
$$;

revoke execute on function public.handoff_redeem(text, text, text) from public, anon, authenticated;
grant execute on function public.handoff_redeem(text, text, text) to service_role;

-- Kept for a handoff-exchange function deployed before this migration.
create or replace function public.handoff_consume(p_code text, p_code_verifier text, p_redirect_uri text)
returns uuid
language sql
security definer
set search_path = ''
as $$
  select (public.handoff_redeem(p_code, p_code_verifier, p_redirect_uri) ->> 'user_id')::uuid;
$$;

-- Called by handoff-exchange right after it made the session, before the session is given out.
-- Besides writing the session down, it sets the session's start two days back: Supabase Auth
-- asks for an emailed code before changing the password of a session older than 24 hours, so a
-- hand-off session can never set a password on its own.
create function public.handoff_session_mark(p_session uuid, p_user uuid, p_product text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update auth.sessions
  set created_at = least(created_at, now() - interval '2 days')
  where id = p_session and user_id = p_user;

  if not found then
    raise exception 'unknown_session' using errcode = '28000';
  end if;

  insert into public.handoff_sessions (session_id, user_id, product_id)
  values (p_session, p_user, p_product)
  on conflict (session_id) do nothing;

  -- Marks of sessions that have ended.
  delete from public.handoff_sessions h
  where h.created_at < now() - interval '1 day'
    and not exists (select 1 from auth.sessions s where s.id = h.session_id);
end;
$$;

revoke execute on function public.handoff_session_mark(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.handoff_session_mark(uuid, uuid, text) to service_role;

-- A hand-off session cannot start another hand-off: only a session the player signed in to can.
create or replace function public.handoff_create(p_product text, p_redirect_uri text, p_code_challenge text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_code text;
begin
  if v_user is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;
  if coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'guest_accounts_cannot_hand_off' using errcode = '42501';
  end if;
  if public.is_handoff_session() then
    raise exception 'sign_in_again' using errcode = '42501';
  end if;
  if p_code_challenge is null or p_code_challenge !~ '^[A-Za-z0-9_-]{43}$' then
    raise exception 'bad_code_challenge' using errcode = '22023';
  end if;
  if not public.redirect_allowed(p_product, p_redirect_uri) then
    raise exception 'redirect_not_allowed' using errcode = '42501';
  end if;

  v_code := encode(extensions.gen_random_bytes(32), 'hex');

  delete from public.auth_handoffs where expires_at < now() - interval '1 hour';

  insert into public.auth_handoffs (code_hash, user_id, product_id, redirect_uri, code_challenge, expires_at)
  values (
    encode(extensions.digest(v_code, 'sha256'), 'hex'),
    v_user, p_product, p_redirect_uri, p_code_challenge,
    now() + interval '2 minutes'
  );

  return v_code;
end;
$$;

-- Deleting an account needs a sign-in by the player within the last 15 minutes; a hand-off
-- session is never one.
create or replace function public.account_delete()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user  uuid := auth.uid();
  v_guest boolean;
begin
  if v_user is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;

  select coalesce(u.is_anonymous, false) into v_guest from auth.users u where u.id = v_user;
  if not found then
    return; -- already deleted
  end if;

  if not v_guest and (
      public.is_handoff_session()
      or not exists (
        select 1 from auth.sessions s
        where s.id = nullif(auth.jwt() ->> 'session_id', '')::uuid
          and s.user_id = v_user
          and s.created_at > now() - interval '15 minutes')) then
    raise exception 'sign_in_again' using errcode = 'P0001';
  end if;

  delete from auth.users where id = v_user;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Guests
-- ---------------------------------------------------------------------------

-- A guest account costs nothing to make, so it gets less room: 3 save slots of 256 KB per
-- product instead of 10 of 1 MB. Attaching an email lifts the limit.
create or replace function public.save_put(
  p_product text, p_slot text, p_data jsonb,
  p_expected_version integer default null, p_device text default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user    uuid := auth.uid();
  v_guest   boolean := coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false);
  v_version integer;
begin
  if v_user is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;

  if v_guest and octet_length(p_data::text) > 262144 then
    raise exception 'save_too_large' using errcode = 'P0001';
  end if;

  if not exists (select 1 from public.saves
                 where user_id = v_user and product_id = p_product and slot = p_slot)
     and (select count(*) from public.saves
          where user_id = v_user and product_id = p_product)
         >= (case when v_guest then 3 else 10 end) then
    raise exception 'too_many_slots' using errcode = 'P0001';
  end if;

  insert into public.saves as s (user_id, product_id, slot, data, device)
  values (v_user, p_product, p_slot, p_data, p_device)
  on conflict (user_id, product_id, slot) do update
    set data = excluded.data,
        device = excluded.device,
        version = s.version + 1,
        updated_at = now()
    where p_expected_version is null or s.version = p_expected_version
  returning s.version into v_version;

  if v_version is null then
    raise exception 'save_conflict' using errcode = 'P0001';
  end if;

  return v_version;
end;
$$;

-- Deletes guest accounts nobody has used for p_days days, with everything that belongs to them
-- (the same cascade as account_delete). "Used" is the latest of: made, signed in, session
-- refreshed, heartbeat, character saved by a game server. At most 1000 a run. Returns how many.
create function public.guests_purge(p_days integer default 90)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_done integer;
begin
  if p_days is null or p_days < 7 then
    raise exception 'bad_days' using errcode = '22023';
  end if;

  delete from auth.users
  where id in (
    select u.id
    from auth.users u
    where u.is_anonymous
      and greatest(
            u.created_at,
            u.last_sign_in_at,
            (select p.last_seen_at from public.profiles p where p.id = u.id),
            (select max(greatest(s.created_at, s.updated_at)) from auth.sessions s where s.user_id = u.id),
            (select max(c.updated_at) from public.game_characters c where c.user_id = u.id)
          ) < now() - make_interval(days => p_days)
    limit 1000);

  get diagnostics v_done = row_count;
  return v_done;
end;
$$;

revoke execute on function public.guests_purge(integer) from public, anon, authenticated;
grant execute on function public.guests_purge(integer) to service_role;

-- Runs every night where pg_cron is there (Supabase has it; the test database does not).
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    execute 'create extension if not exists pg_cron';
    execute $cron$ select cron.schedule('guests-purge', '17 4 * * *', 'select public.guests_purge(90)') $cron$;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Rewards need a limit
-- ---------------------------------------------------------------------------

-- A reward with no cooldown and no daily limit could be claimed without end. New and changed
-- rewards must have one or the other; one already stored without either is refused when claimed.
alter table public.rewards
  add constraint rewards_limited check (cooldown > interval '0' or daily_limit is not null) not valid;

create or replace function public.claim_reward(p_reward text, p_key text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user    uuid := auth.uid();
  v_reward  public.rewards;
  v_balance bigint;
  v_last    timestamptz;
begin
  if v_user is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;

  select balance_after into v_balance
  from public.ledger where user_id = v_user and idempotency_key = p_key;
  if found then
    return v_balance;
  end if;

  select * into v_reward from public.rewards where id = p_reward and active;
  if not found then
    raise exception 'unknown_reward' using errcode = 'P0001';
  end if;
  if v_reward.cooldown <= interval '0' and v_reward.daily_limit is null then
    raise exception 'reward_has_no_limit' using errcode = 'P0001';
  end if;

  -- One claim at a time per player and reward.
  perform pg_advisory_xact_lock(hashtextextended(v_user::text || ':' || p_reward, 0));

  select max(claimed_at) into v_last
  from public.reward_claims where user_id = v_user and reward_id = p_reward;
  if v_last is not null and v_last + v_reward.cooldown > now() then
    raise exception 'reward_on_cooldown' using errcode = 'P0001';
  end if;

  if v_reward.daily_limit is not null and (
      select count(*) from public.reward_claims
      where user_id = v_user and reward_id = p_reward
        and claimed_at >= date_trunc('day', now())) >= v_reward.daily_limit then
    raise exception 'reward_limit_reached' using errcode = 'P0001';
  end if;

  insert into public.reward_claims (user_id, reward_id) values (v_user, p_reward);

  return public.wallet_apply(v_user, v_reward.currency_id, v_reward.amount, 'reward', p_key, p_reward);
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Switching a game server's key off
-- ---------------------------------------------------------------------------

-- For the owner only: switches a server's key off (a leaked or retired one) or back on.
-- Switched off, the key is refused everywhere and the characters it held are let go at once.
-- Returns how many servers of that name were changed (0 = no such server).
create function public.game_server_set_active(p_product text, p_name text, p_active boolean)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_done integer;
begin
  if p_active is null then
    raise exception 'bad_active' using errcode = '22023';
  end if;

  if not p_active then
    update public.game_characters c
    set held_by = null, held_until = null
    where c.product_id = p_product
      and c.held_by in (select s.id from public.game_servers s
                        where s.product_id = p_product and s.name = p_name);
  end if;

  update public.game_servers
  set active = p_active
  where product_id = p_product and name = p_name;

  get diagnostics v_done = row_count;
  return v_done;
end;
$$;

revoke execute on function public.game_server_set_active(text, text, boolean) from public, anon, authenticated;
grant execute on function public.game_server_set_active(text, text, boolean) to service_role;
