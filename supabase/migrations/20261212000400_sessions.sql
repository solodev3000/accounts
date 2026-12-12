-- Signed-in devices: a player can see where their account is signed in, and sign those places out.
--
-- Supabase Auth keeps one row per sign-in (auth.sessions) that players can't read. These functions
-- show a player their own rows and let them end them. Ending one takes its refresh token with it,
-- so that device can't renew; the access token it already holds keeps working until it runs out
-- (up to an hour).
--
-- A session handed to a product by the browser hand-off may not look at or end the others (the
-- same rule as deleting the account): it is a pass given to a product, not a sign-in by the player.

-- The caller's sessions, newest activity first.
--   signed_in_at:   for a hand-off session, when it was handed over (its own start is set back
--                   two days on purpose, see handoff_session_mark).
--   user_agent, ip: what the device said when it last signed in or renewed. Sessions made or
--                   renewed by our own servers (the website, Steam sign-in, the hand-off) carry
--                   the server's address, not the player's, so their ip is left out.
--   product_id:     set for hand-off sessions: the product the session was handed to.
create function public.sessions_list()
returns table (
  id uuid, signed_in_at timestamptz, last_active_at timestamptz,
  user_agent text, ip text, product_id text, is_current boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user    uuid := auth.uid();
  v_current uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
begin
  if v_user is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;
  if exists (select 1 from public.handoff_sessions h where h.session_id = v_current) then
    raise exception 'sign_in_again' using errcode = '42501';
  end if;

  return query
  select
    s.id,
    coalesce(h.created_at, s.created_at),
    greatest(coalesce(h.created_at, s.created_at), s.refreshed_at at time zone 'utc'),
    s.user_agent,
    case when s.user_agent is null or s.user_agent ~ '^(Deno/|node)' then null else host(s.ip) end,
    h.product_id,
    s.id is not distinct from v_current
  from auth.sessions s
  left join public.handoff_sessions h on h.session_id = s.id
  where s.user_id = v_user
    and (s.not_after is null or s.not_after > now())
  order by 3 desc;
end;
$$;

-- Ends one of the caller's other sessions. False when there is no such session. The session the
-- caller is using is ended by signing out, not here.
create function public.session_end(p_session uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user    uuid := auth.uid();
  v_current uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
begin
  if v_user is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;
  if exists (select 1 from public.handoff_sessions h where h.session_id = v_current) then
    raise exception 'sign_in_again' using errcode = '42501';
  end if;
  if p_session is not distinct from v_current then
    raise exception 'current_session' using errcode = 'P0001';
  end if;

  delete from auth.sessions where id = p_session and user_id = v_user;
  if not found then
    return false;
  end if;
  delete from public.handoff_sessions where session_id = p_session;
  return true;
end;
$$;

-- Ends every session of the caller's except the one they are using. Returns how many.
create function public.sessions_end_others()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user    uuid := auth.uid();
  v_current uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
  v_count   integer;
begin
  if v_user is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;
  -- Without a session of its own to keep, this would sign the caller out too.
  if v_current is null or not exists (select 1 from auth.sessions s where s.id = v_current and s.user_id = v_user) then
    raise exception 'sign_in_again' using errcode = '42501';
  end if;
  if exists (select 1 from public.handoff_sessions h where h.session_id = v_current) then
    raise exception 'sign_in_again' using errcode = '42501';
  end if;

  delete from auth.sessions where user_id = v_user and id <> v_current;
  get diagnostics v_count = row_count;
  delete from public.handoff_sessions where user_id = v_user and session_id <> v_current;
  return v_count;
end;
$$;

revoke execute on function public.sessions_list() from public, anon;
revoke execute on function public.session_end(uuid) from public, anon;
revoke execute on function public.sessions_end_others() from public, anon;
grant execute on function public.sessions_list() to authenticated;
grant execute on function public.session_end(uuid) to authenticated;
grant execute on function public.sessions_end_others() to authenticated;
