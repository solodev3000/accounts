-- Joining a friend: a friends list says which server an online friend is playing on.
--
-- Presence said which game a friend is in ("In Kill Comedy") and nothing more, so a game could not offer
-- "Join". Now a game's heartbeat() may also name the server its player is on, and friends_list() hands that
-- name to accepted friends while the friend is online, beside current_product.
--
-- What the name is belongs to the game: Kill Comedy sends the id of the server on its own join list (the
-- list every player already reads). No address is stored here, and nobody but an accepted friend is told:
-- profiles' columns are granted one by one (20261208000300), so the new column is readable through
-- friends_list() only. public_profile() does not return it.
--
-- A website's heartbeat names no server; when a website takes presence over from a game that has stopped
-- reporting, the server goes with the game. While a game is still reporting, a website's heartbeat changes
-- nothing (20261211000300), so the server stays.
--
-- heartbeat() gains a parameter and friends_list() a column, so both are dropped and made again; their
-- grants are put back below. A caller that sends only p_product (the websites, an older game build) gets
-- the new function with no server.

alter table public.profiles
  add column current_server text
  check (current_server is null or char_length(current_server) between 1 and 64);

drop function public.heartbeat(text);

create function public.heartbeat(p_product text default null, p_server text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  -- Only a game has servers; whatever a website sends is dropped
  v_server text := (
    select nullif(left(btrim(p_server), 64), '')
    from public.products g
    where g.id = p_product and not g.is_website);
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
      current_product = (select id from public.products where id = p_product),
      current_server = v_server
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

revoke execute on function public.heartbeat(text, text) from public, anon;
grant execute on function public.heartbeat(text, text) to authenticated;

drop function public.friends_list();

create function public.friends_list()
returns table (
  user_id uuid, username text, display_name text, avatar_url text,
  status text, online boolean, current_product text, last_seen_at timestamptz, current_server text)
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
         then p.current_server end
  from public.friendships f
  join public.profiles p
    on p.id = case when f.user_low = auth.uid() then f.user_high else f.user_low end
  where auth.uid() in (f.user_low, f.user_high);
$$;

revoke execute on function public.friends_list() from public, anon;
grant execute on function public.friends_list() to authenticated;
