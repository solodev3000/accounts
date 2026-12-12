-- 1. Players can delete their own account.
-- 2. Only friends can see when a player was last online and in which game.

-- ---------------------------------------------------------------------------
-- 1. Deleting an account
-- ---------------------------------------------------------------------------

-- Deletes the caller's account and everything that belongs to it, at once and for good: every
-- table here points at auth.users with "on delete cascade" (profile, wallet, ledger, items,
-- saves, characters and their bans, friends, blocks, scores, platform links).
--
-- An account with a sign-in must have signed in within the last 15 minutes, so a computer left
-- signed in (or a stolen session) is not enough. A guest has no way to sign in again, so a
-- guest account can be deleted from the device it lives on.
create function public.account_delete()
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

  if not v_guest and not exists (
      select 1 from auth.sessions s
      where s.id = nullif(auth.jwt() ->> 'session_id', '')::uuid
        and s.user_id = v_user
        and s.created_at > now() - interval '15 minutes') then
    raise exception 'sign_in_again' using errcode = 'P0001';
  end if;

  delete from auth.users where id = v_user;
end;
$$;

revoke execute on function public.account_delete() from public, anon;
grant execute on function public.account_delete() to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Presence is for friends
-- ---------------------------------------------------------------------------

-- Signed-in players may read each other's names, not last_seen_at or current_product. updated_at
-- is left out too: every heartbeat changes it, so it says the same thing. Friends still get
-- presence from friends_list().
revoke select on public.profiles from anon, authenticated;
grant select (id, username, display_name, avatar_url, created_at) on public.profiles to authenticated;
